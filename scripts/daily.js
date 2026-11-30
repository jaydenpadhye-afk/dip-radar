/* Dip Radar scan. Two modes:
   MODE=live  (every 15 min while the US market is open, .github/workflows/live-scan.yml)
     Gets the current price of every S&P 500 stock and runs the rules, so Mega Dip can buy during
     the day and Generational alerts go out within minutes. Saves only prices that matter:
       p = prices the rules use (open ladders, safe stocks down enough to buy, their industry peers, SPY)
       v = prices only for showing today's value of holdings and alerted stocks (dropped after the close)
   MODE=close (default, after the close, .github/workflows/daily-scan.yml, with backup runs later)
     Saves every closing price, refreshes safety numbers weekly, saves the dated safety verdict,
     checks the news of open ladders and holdings, and runs the rules once more. */
const fs = require('fs');
const path = require('path');
const E = require('../engine.js');

const ROOT = path.join(__dirname, '..');
const KEY = process.env.FINNHUB_KEY;
const MODE = process.env.MODE === 'live' ? 'live' : 'close';
const BASE = process.env.FINNHUB_BASE || 'https://finnhub.io/api/v1/';
const YAHOO = process.env.YAHOO_BASE || 'https://query1.finance.yahoo.com/v8/finance/chart/';
// Finnhub's free plan allows 60 calls a minute. One call every 1300 ms (including the call's own
// time) is about 46 a minute, leaving room so a slow minute never trips the limit.
const GAP = +(process.env.CALL_GAP_MS || 1300);
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8')); } catch (e) { return d; } };
const write = (f, v) => fs.writeFileSync(path.join(ROOT, f), JSON.stringify(v));
const wait = ms => new Promise(r => setTimeout(r, ms));
const nyDate = ms => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const nyTime = ms => new Date(ms).toLocaleTimeString('en-GB', { timeZone: 'America/New_York', hour12: false }).slice(0, 5);
const num = v => typeof v === 'number' && isFinite(v) ? v : null;
const r2 = v => v == null ? null : Math.round(v * 100) / 100;
const addDays = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);

// Headline phrases that suggest a company may be in real trouble. A match pauses automatic buys.
// Only headlines are checked, and law-firm "investor alert" releases are ignored, since they use the
// word "fraud" after almost every big drop.
const DANGER = /\b(bankrupt(?:cy|cies)?|files? for (?:chapter (?:7|11)|bankruptcy)|chapter (?:7|11)|insolven(?:t|cy)|going[- ]concern|(?:to be|will be|faces?|facing|gets?|receives?) (?:a )?delist(?:ed|ing)?|delisting notice|(?:charged with|accused of|alleged|probe into|investigat\w* for) (?:accounting |securities )?fraud|fraud (?:charges|probe|investigation|allegations)|accounting (?:fraud|irregularit(?:y|ies)|scandal)|(?:earnings|financial) restatement|restates? (?:earnings|results|financials)|sec (?:charges|sues)|default(?:ed|s)? on (?:its |a |the )?(?:debt|loans?|bonds?|notes|payments?)|liquidation|ponzi|indicted|receivership)\b/i;
const LAWFIRM = /class action|law firm|investors? who (?:lost|purchased|bought)|shareholder alert|investor alert|reminds (?:investors|shareholders)|on behalf of (?:investors|shareholders)|securities (?:fraud )?(?:lawsuit|litigation)|lead plaintiff|\bLLP\b|\bP\.?C\.?\b/i;
const isDanger = h => { h = String(h || ''); return DANGER.test(h) && !LAWFIRM.test(h); };

async function api(p) {
  for (let k = 0; k < 6; k++) {
    const t0 = Date.now();
    let res = null;
    try { res = await fetch(BASE + p + (p.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(KEY), { signal: AbortSignal.timeout(15000) }); }
    catch (e) { res = null; }
    await wait(Math.max(0, GAP - (Date.now() - t0)));
    if (res && res.ok) { try { return await res.json(); } catch (e) { /* bad body: retry */ } }
    else if (res && res.status === 429) { console.log('Rate limited, waiting 30s'); await wait(30000); continue; }
    else if (res && res.status < 500) throw new Error('HTTP ' + res.status + ' for ' + p.split('?')[0]);
    await wait(5000 * Math.pow(2, Math.min(k, 3))); // network error or server error: back off and retry
  }
  throw new Error('Gave up after several tries: ' + p.split('?')[0]);
}

async function marketOpen() {
  try { const m = await api('stock/market-status?exchange=US'); if (m && typeof m.isOpen === 'boolean') return m.isOpen; } catch (e) { console.log('market-status: ' + e.message); }
  // Fallback: weekday, 9:30 to 16:00 New York time.
  const now = Date.now(), wd = new Date(now).toLocaleDateString('en-US', { timeZone: 'America/New_York', weekday: 'short' }), tm = nyTime(now);
  return !['Sat', 'Sun'].includes(wd) && tm >= '09:30' && tm < '16:00';
}

// Confirm a suspected stock split with Yahoo's public split list. Returns true only if Yahoo lists a
// split in the past 10 days whose ratio matches.
async function splitConfirmed(t, ratio) {
  try {
    const res = await fetch(YAHOO + encodeURIComponent(t.replace(/\./g, '-')) + '?range=1mo&interval=1d&events=split', { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; dip-radar/1.0)' }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) return false;
    const j = await res.json();
    const sp = (((j.chart || {}).result || [])[0] || {}).events;
    const list = Object.values((sp && sp.splits) || {});
    return list.some(x => x && x.numerator > 0 && x.denominator > 0 && Date.now() - x.date * 1000 < 10 * 864e5 && Math.abs((x.denominator / x.numerator) / ratio - 1) < 0.03);
  } catch (e) { return false; }
}

async function main() {
  if (!KEY) throw new Error('FINNHUB_KEY secret is missing. Add it under Settings > Secrets and variables > Actions.');
  const cfg = read('config.json');
  const prices = read('data/prices.json', { dates: [], c: {} });
  const info = read('data/info.json', { updated: null, s: {} });
  const intraday = read('data/intraday.json', {});
  const news = read('data/news.json', {});
  const decided = read('data/events.json', { events: [], passed: {} });
  const alerted = read('data/alerted.json', {});
  const flags = read('data/flags.json', {});
  const status = read('data/status.json', {});
  const sp = fs.readFileSync(path.join(ROOT, 'sp500.txt'), 'utf8').split('\n').filter(l => l && !l.startsWith('#')).join(' ').trim().split(/\s+/);
  const evs = decided.events || [];
  const before = E.run(prices, info, cfg, evs, intraday, flags);
  const heldBefore = t => !!(before.P.mega.pos[t] || before.P.gen.pos[t]);

  let day, tm, filled = null;
  if (MODE === 'live') {
    const open = await marketOpen();
    // Tell the workflow whether the market is open, so it knows whether to queue the next check.
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, 'market=' + (open ? 'open' : 'closed') + '\n');
    if (!open) { console.log('Market is closed. Nothing to do.'); return; }
    day = nyDate(Date.now()); tm = nyTime(Date.now());
    if (!cfg.startDate) { console.log('Waiting for the first evening scan to set the start date.'); return; }
    const q = {};
    for (const t of ['SPY', ...sp]) {
      try { const r = await api('quote?symbol=' + encodeURIComponent(t)); if (r && r.c && r.t && nyDate(r.t * 1000) === day) q[t] = r2(r.c); }
      catch (e) { console.log(t + ': ' + e.message); }
    }
    console.log('Live prices at ' + day + ' ' + tm + ' New York time: ' + Object.keys(q).length + ' of ' + (sp.length + 1));
    const keep = new Set(), view = new Set(), di = prices.dates.filter(d => d < day).length;
    for (const t in q) {
      if (t === 'SPY') continue;
      const x = before.st[t];
      if (x && x.ph === 'active') keep.add(t);
      const d = E.dropFromHigh(prices.c[t], di, cfg.window, q[t]);
      if ((!x || x.ph === 'idle') && before.safeNow(t) && d != null && d <= -cfg.entryDrop + 1e-6) {
        keep.add(t);
        const ind = info.s[t] && info.s[t].ind;
        if (ind) for (const u in info.s) if (info.s[u].ind === ind && q[u] != null) keep.add(u);
      }
      if (heldBefore(t) || (x && x.ph === 'gen')) view.add(t);
    }
    if (keep.size && q.SPY != null) keep.add('SPY');
    for (const t of keep) view.delete(t);
    if (keep.size || view.size) {
      const p = {}, v = {};
      for (const t of keep) p[t] = q[t];
      for (const t of view) v[t] = q[t];
      (intraday[day] = intraday[day] || []).push(view.size ? { tm, p, v } : { tm, p });
      console.log('Saved a check: ' + Math.max(0, keep.size - 1) + ' stocks for the rules, ' + view.size + ' for display.');
    }
  } else {
    // The closing scan runs after the market closes; a run started by hand during the day would
    // save mid-day prices as the close.
    if (process.env.FORCE_CLOSE !== '1' && await marketOpen()) { console.log('The market is still open. The closing scan runs after 4 pm New York time.'); return; }
    const spy = await api('quote?symbol=SPY');
    if (!spy || !spy.t) throw new Error('No SPY quote returned');
    day = nyDate(spy.t * 1000); tm = 'close';
    if (status.mode === 'close' && status.day === day && status.filled >= 0.95) { console.log('Closing prices for ' + day + ' are already saved. Nothing to do.'); return; }
    let i = prices.dates.indexOf(day);
    if (i < 0) { prices.dates.push(day); prices.dates.sort(); i = prices.dates.indexOf(day); for (const t in prices.c) prices.c[t].splice(i, 0, null); }
    // Every current member, plus any former member that is still held or on an open ladder.
    const tickers = [...new Set(['SPY', ...sp, ...Object.keys(prices.c).filter(t => heldBefore(t) || (before.st[t] && before.st[t].ph === 'active'))])];
    let got = 0;
    for (const t of tickers) {
      try {
        const q = t === 'SPY' ? spy : await api('quote?symbol=' + encodeURIComponent(t));
        if (!q || !q.t || !q.c) continue;
        const arr = prices.c[t] || (prices.c[t] = prices.dates.map(() => null));
        if (nyDate(q.t * 1000) === day) { arr[i] = r2(q.c); got++; }
      } catch (e) { console.log(t + ': ' + e.message); }
    }
    filled = got / tickers.length;
    console.log('Closing prices for ' + day + ': ' + got + ' of ' + tickers.length);
    // Display-only prices are not needed once a day has its close.
    for (const d in intraday) if (d <= day) for (const pt of intraday[d]) delete pt.v;
    // Stock splits: when today's close is exactly 1/2, 1/3, 2/3 ... of the last one and Yahoo confirms
    // a split, record it. The engine then scales earlier prices so the rules see the true change.
    prices.splits = prices.splits || {};
    for (const t in prices.c) {
      const arr = prices.c[t], ratio = E.splitRatio(E.prevClose(arr, i), arr[i]);
      if (!ratio || (prices.splits[t] || []).some(x => x.day === day)) continue;
      if (await splitConfirmed(t, ratio)) { (prices.splits[t] = prices.splits[t] || []).push({ day, ratio }); console.log('Stock split recorded for ' + t + ': earlier prices x ' + ratio.toFixed(4)); }
      else console.log('Possible split for ' + t + ' not confirmed; the rules ignore today\'s price for it.');
    }
    if (!cfg.startDate) { cfg.startDate = day; fs.writeFileSync(path.join(ROOT, 'config.json'), JSON.stringify(cfg, null, 2) + '\n'); }

    // Weekly safety numbers (also fills in any company we have never looked up).
    const stale = !info.updated || (Date.now() - Date.parse(info.updated)) > 6 * 864e5;
    for (const t of sp.filter(t => stale || !info.s[t])) {
      try {
        const old = info.s[t] || {};
        let n = old.n, ind = old.ind;
        if (!n) { const pr = await api('stock/profile2?symbol=' + encodeURIComponent(t)); n = String(pr.name || t); ind = String(pr.finnhubIndustry || ''); }
        const m = (await api('stock/metric?symbol=' + encodeURIComponent(t) + '&metric=all')).metric || {};
        const cap = num(m.marketCapitalization);
        info.s[t] = { n, ind, cap: cap == null ? null : Math.round(cap / 100) / 10, de: r2(num(m['totalDebt/totalEquityAnnual'])), pm: r2(num(m.netProfitMarginTTM)), cov: r2(num(m.netInterestCoverageAnnual)) };
      } catch (e) { console.log(t + ' info: ' + e.message); }
    }
    if (stale) info.updated = new Date().toISOString();
    for (const t in info.s) if (!sp.includes(t)) info.s[t].gone = true; else delete info.s[t].gone;
    // Save today's safety verdict with its date, so later refreshes never change past decisions.
    const list = E.safeList(info, cfg), vs = info.verdicts = info.verdicts || [];
    if (!vs.length || vs[vs.length - 1].safe !== list) vs.push({ day, tm: 'close', safe: list });
  }

  // News check before buying. Danger words pause automatic buys for that stock.
  const from = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10), to = new Date().toISOString().slice(0, 10);
  const newFlags = [];
  const getNews = async t => {
    if (news[t] && news[t].day === day) return;
    try {
      const n = await api('company-news?symbol=' + encodeURIComponent(t) + '&from=' + from + '&to=' + to);
      const all = Array.isArray(n) ? n : [];
      news[t] = { day, items: all.slice(0, 6).map(a => ({ h: String(a.headline || ''), u: String(a.url || ''), s: String(a.source || ''), d: a.datetime ? nyDate(a.datetime * 1000) : '' })) };
      const bad = all.find(a => isDanger(a.headline));
      if (bad && !E.flagged(flags, t, day, tm)) {
        const word = String(bad.headline).match(DANGER)[0].toLowerCase();
        const list = Array.isArray(flags[t]) ? flags[t] : flags[t] ? [flags[t]] : [];
        list.push({ day, tm, until: addDays(day, cfg.flagDays || 30), word, h: String(bad.headline || ''), u: String(bad.url || '') });
        flags[t] = list; newFlags.push(t);
      }
    } catch (e) { console.log(t + ' news: ' + e.message); }
  };
  const pre = E.run(prices, info, cfg, evs, intraday, flags);
  const held = t => !!(pre.P.mega.pos[t] || pre.P.gen.pos[t]);
  // Live checks only look up news for stocks being bought right now (keeps each check short);
  // the evening scan also checks every open ladder and holding once a day.
  const watch = new Set(pre.P.mega.log.filter(l => l.day === day && l.tm === tm && l.type === 'buy').map(l => l.t));
  if (MODE === 'close') { for (const t in pre.st) if (pre.st[t].ph === 'active') watch.add(t); for (const p of ['mega', 'gen']) for (const t in pre.P[p].pos) watch.add(t); }
  for (const t of watch) await getNews(t);

  // Run the rules and act on anything new from this check.
  const res = E.run(prices, info, cfg, evs, intraday, flags);
  const newBuys = res.P.mega.log.filter(l => l.day === day && l.tm === tm && l.type === 'buy').map(l => l.t);
  const newGen = res.alerts.filter(a => a.day === day && !alerted[a.t + ':' + a.day]);
  for (const a of newGen) await getNews(a.t);
  if (newFlags.length) console.log('Paused by news: ' + newFlags.map(t => t + ' (' + flags[t][flags[t].length - 1].word + ')').join(', '));
  console.log('Mega Dip buys: ' + (newBuys.join(', ') || 'none') + '. Generational alerts: ' + (newGen.map(a => a.t).join(', ') || 'none'));

  const gh = process.env.GITHUB_TOKEN && process.env.GITHUB_REPOSITORY;
  const [owner, repo] = gh ? process.env.GITHUB_REPOSITORY.split('/') : [];
  const site = gh ? 'https://' + owner + '.github.io/' + repo + '/' : '';
  const when = (d, t) => {
    if (t === 'close') return 'at the close on ' + d;
    // The check time is New York time; also show it on the owner's clock (Mexico City).
    const [h, m] = String(t).split(':').map(Number);
    let at = null;
    for (const off of [4, 5]) { const c = Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10), h + off, m); if (nyTime(c) === t) { at = c; break; } }
    const fmt = tz => new Date(at).toLocaleTimeString('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' });
    return at == null ? 'at ' + t + ' New York time on ' + d : 'at ' + fmt('America/New_York') + ' New York time (' + fmt('America/Mexico_City') + ' Mexico City time) on ' + d;
  };
  const postIssue = async (title, body) => {
    const r = await fetch('https://api.github.com/repos/' + owner + '/' + repo + '/issues', {
      method: 'POST', headers: { Authorization: 'Bearer ' + process.env.GITHUB_TOKEN, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, body })
    });
    return r;
  };
  if (gh) {
    for (const a of newGen) {
      const name = (info.s[a.t] && info.s[a.t].n) || a.t;
      const heads = ((news[a.t] && news[a.t].items) || []).map(x => '- ' + x.h + (x.s ? ' (' + x.s + ')' : '')).join('\n') || '- No headlines in the past week.';
      const body = '@' + owner + ' **' + name + ' (' + a.t + ')** is down **' + (-a.drop).toFixed(1) + '%** from its recent high. Mega Dip has made all ' + cfg.maxSteps + ' extra buys and has stopped buying it.\n\n' +
        'Last price: **$' + a.price.toFixed(2) + '** ' + when(a.day, a.tm) + '.\n\n' +
        'This could be a bargain or a company in real trouble. Read the headlines below, then open Dip Radar and tap **Buy** or **Pass** on the Today screen: ' + site + '\n\n**Recent headlines**\n' + heads + '\n\n_Practice money only. No real shares are bought or sold._';
      const r = await postIssue('Decision needed: ' + name + ' (' + a.t + ') is down ' + (-a.drop).toFixed(1) + '%', body);
      console.log('Alert issue for ' + a.t + ': HTTP ' + r.status);
      if (r.ok) alerted[a.t + ':' + a.day] = true;
    }
    // Tell the owner if a stock they hold has danger words in its news.
    for (const t of newFlags.filter(held)) {
      const f = flags[t][flags[t].length - 1], name = (info.s[t] && info.s[t].n) || t;
      const where = ['mega', 'gen'].filter(p => pre.P[p].pos[t]).map(p => p === 'mega' ? 'Mega Dip' : 'Generational').join(' and ');
      const body = '@' + owner + ' A headline about **' + name + ' (' + t + ')** says **"' + f.word + '"**:\n\n> ' + f.h + (f.u ? '\n> ' + f.u : '') + '\n\n' +
        'You own this stock in your ' + where + ' portfolio. Automatic buys of it are paused until ' + f.until + '. This is a keyword match, so read the story first. If the company itself looks broken, you can sell it in Dip Radar: ' + site + '\n\n_Practice money only. No real shares are bought or sold._';
      const r = await postIssue('News warning: a headline about ' + name + ' (' + t + ') says "' + f.word + '"', body);
      console.log('News warning issue for ' + t + ': HTTP ' + r.status);
    }
  }
  write('data/flags.json', flags);
  if (MODE === 'close') { write('data/prices.json', prices); write('data/info.json', info); }
  write('data/intraday.json', intraday); write('data/news.json', news); write('data/alerted.json', alerted);
  write('data/status.json', Object.assign({ checked: new Date().toISOString(), mode: MODE, day, tm }, filled != null ? { filled: Math.round(filled * 1000) / 1000 } : {}));
}
main().catch(e => { console.error(e.message); process.exit(1); });
