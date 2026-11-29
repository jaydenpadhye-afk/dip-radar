/* Dip Radar scan. Two modes:
   MODE=live  (every 15 min while the US market is open, .github/workflows/live-scan.yml)
     Gets the current price of every S&P 500 stock, runs the rules so Mega Dip can buy
     during the day, and alerts on new Generational dips within minutes.
     Only saves prices that matter (open ladders, stocks down enough to buy, their industry
     peers, and SPY) so the data stays small.
   MODE=close (default, after the close, .github/workflows/daily-scan.yml)
     Saves every closing price, refreshes safety numbers weekly, runs the rules once more. */
const fs = require('fs');
const path = require('path');
const E = require('../engine.js');

const ROOT = path.join(__dirname, '..');
const KEY = process.env.FINNHUB_KEY;
const MODE = process.env.MODE === 'live' ? 'live' : 'close';
const BASE = process.env.FINNHUB_BASE || 'https://finnhub.io/api/v1/';
// Finnhub's free plan allows 60 calls a minute. 1300 ms between calls is ~46 a minute,
// leaving room so a slow minute never trips the limit.
const GAP = +(process.env.CALL_GAP_MS || 1300);
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8')); } catch (e) { return d; } };
const write = (f, v) => fs.writeFileSync(path.join(ROOT, f), JSON.stringify(v));
const wait = ms => new Promise(r => setTimeout(r, ms));
const nyDate = ms => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const nyTime = ms => new Date(ms).toLocaleTimeString('en-GB', { timeZone: 'America/New_York', hour12: false }).slice(0, 5);
const num = v => typeof v === 'number' && isFinite(v) ? v : null;
const r2 = v => v == null ? null : Math.round(v * 100) / 100;
// Headline words that suggest a company may be in real trouble. A match pauses automatic buys.
const DANGER = /\b(bankrupt\w*|chapter (?:7|11)|insolven\w*|going concern|delist\w*|fraud\w*|accounting irregularit\w*|restatement|sec charges|defaults? on|defaulted on|liquidat\w*|ponzi|indicted|receivership)\b/i;
const addDays = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);

async function api(p) {
  for (let k = 0; k < 4; k++) {
    const res = await fetch(BASE + p + (p.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(KEY));
    await wait(GAP);
    if (res.status === 429) { console.log('Rate limited, waiting 30s'); await wait(30000); continue; }
    if (!res.ok) throw new Error('HTTP ' + res.status + ' for ' + p.split('?')[0]);
    return res.json();
  }
  throw new Error('Rate limited too many times');
}

async function marketOpen() {
  try { const m = await api('stock/market-status?exchange=US'); if (m && typeof m.isOpen === 'boolean') return m.isOpen; } catch (e) { console.log('market-status: ' + e.message); }
  // Fallback: weekday, 9:30 to 16:00 New York time.
  const now = Date.now(), wd = new Date(now).toLocaleDateString('en-US', { timeZone: 'America/New_York', weekday: 'short' }), tm = nyTime(now);
  return !['Sat', 'Sun'].includes(wd) && tm >= '09:30' && tm < '16:00';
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
  const sp = fs.readFileSync(path.join(ROOT, 'sp500.txt'), 'utf8').split('\n').filter(l => l && !l.startsWith('#')).join(' ').trim().split(/\s+/);
  const evs = decided.events || [];

  let day, tm;
  if (MODE === 'live') {
    if (!(await marketOpen())) { console.log('Market is closed. Nothing to do.'); return; }
    day = nyDate(Date.now()); tm = nyTime(Date.now());
    if (!cfg.startDate) { console.log('Waiting for the first evening scan to set the start date.'); return; }
    const before = E.run(prices, info, cfg, evs, intraday);
    const q = {};
    for (const t of ['SPY', ...sp]) {
      try { const r = await api('quote?symbol=' + encodeURIComponent(t)); if (r && r.c && r.t && nyDate(r.t * 1000) === day) q[t] = r2(r.c); }
      catch (e) { console.log(t + ': ' + e.message); }
    }
    console.log('Live prices at ' + day + ' ' + tm + ': ' + Object.keys(q).length + ' of ' + (sp.length + 1));
    // Which prices can change anything: open ladders, safe stocks down enough to buy, and their industry peers.
    const keep = new Set(), di = prices.dates.filter(d => d < day).length;
    for (const t in q) {
      if (t === 'SPY') continue;
      const x = before.st[t];
      if (x && x.ph === 'active') keep.add(t);
      const d = E.dropFromHigh(prices.c[t], di, cfg.window, q[t]);
      if ((!x || x.ph === 'idle') && before.saf[t] && before.saf[t].status === 'safe' && d != null && d <= -cfg.entryDrop + 1e-6) {
        keep.add(t);
        const ind = info.s[t] && info.s[t].ind;
        if (ind) for (const u in info.s) if (info.s[u].ind === ind && q[u] != null) keep.add(u);
      }
    }
    if (keep.size && q.SPY != null) {
      keep.add('SPY');
      const p = {}; for (const t of keep) p[t] = q[t];
      (intraday[day] = intraday[day] || []).push({ tm, p });
      console.log('Saved a check of ' + (keep.size - 1) + ' stocks.');
    }
  } else {
    // Closing prices for everything.
    const tickers = [...new Set(['SPY', ...sp, ...Object.keys(prices.c)])];
    const spy = await api('quote?symbol=SPY');
    if (!spy || !spy.t) throw new Error('No SPY quote returned');
    day = nyDate(spy.t * 1000); tm = 'close';
    let i = prices.dates.indexOf(day);
    if (i < 0) { prices.dates.push(day); i = prices.dates.length - 1; for (const t in prices.c) prices.c[t].push(null); }
    let got = 0;
    for (const t of tickers) {
      try {
        const q = t === 'SPY' ? spy : await api('quote?symbol=' + encodeURIComponent(t));
        if (!q || !q.t || !q.c) continue;
        const arr = prices.c[t] || (prices.c[t] = prices.dates.map(() => null));
        if (nyDate(q.t * 1000) === day) { arr[i] = r2(q.c); got++; }
      } catch (e) { console.log(t + ': ' + e.message); }
    }
    console.log('Closing prices for ' + day + ': ' + got + ' of ' + tickers.length);
    // Stock splits: if today's close is exactly 1/2, 1/3, 2/3 ... of yesterday's, scale all earlier
    // prices the same way so the rules see the true change. Holdings replay with the new numbers too.
    for (const t in prices.c) {
      const arr = prices.c[t], ratio = E.splitRatio(E.prevClose(arr, i), arr[i]);
      if (!ratio) continue;
      for (let j = 0; j < i; j++) if (arr[j] != null) arr[j] = r2(arr[j] * ratio);
      for (const d in intraday) if (d < day) for (const pt of intraday[d]) if (pt.p && pt.p[t] != null) pt.p[t] = r2(pt.p[t] * ratio);
      console.log('Stock split adjusted for ' + t + ': earlier prices x ' + ratio.toFixed(4));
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
  }

  // Check the news before buying: every stock the rules would buy now, plus open ladders and
  // holdings (once a day each). Danger words pause automatic buys for that stock.
  const from = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10), to = new Date().toISOString().slice(0, 10);
  const getNews = async t => {
    if (news[t] && news[t].day === day) return;
    try {
      const n = await api('company-news?symbol=' + encodeURIComponent(t) + '&from=' + from + '&to=' + to);
      const all = Array.isArray(n) ? n : [];
      const bad = all.find(a => DANGER.test(String(a.headline || '') + ' ' + String(a.summary || '')));
      news[t] = { day, items: all.slice(0, 6).map(a => ({ h: String(a.headline || ''), u: String(a.url || ''), s: String(a.source || ''), d: a.datetime ? nyDate(a.datetime * 1000) : '' })) };
      if (bad && !E.flagged(flags, t, day, tm)) {
        const word = (String(bad.headline || '') + ' ' + String(bad.summary || '')).match(DANGER)[0].toLowerCase();
        flags[t] = { day, tm, until: addDays(day, cfg.flagDays || 30), word, h: String(bad.headline || ''), u: String(bad.url || ''), isNew: true };
      }
    } catch (e) { console.log(t + ' news: ' + e.message); }
  };
  const pre = E.run(prices, info, cfg, evs, intraday, flags);
  const held = t => pre.P.mega.pos[t] || pre.P.gen.pos[t];
  const watch = new Set(pre.P.mega.log.filter(l => l.day === day && l.tm === tm && l.type === 'buy').map(l => l.t));
  for (const t in pre.st) if (pre.st[t].ph === 'active') watch.add(t);
  for (const p of ['mega', 'gen']) for (const t in pre.P[p].pos) watch.add(t);
  for (const t of watch) await getNews(t);

  // Run the rules and act on anything new from this check.
  const res = E.run(prices, info, cfg, evs, intraday, flags);
  const newBuys = res.P.mega.log.filter(l => l.day === day && l.tm === tm && l.type === 'buy').map(l => l.t);
  const newGen = res.alerts.filter(a => a.day === day && !alerted[a.t + ':' + a.day]);
  for (const a of newGen) await getNews(a.t);
  const newFlags = Object.keys(flags).filter(t => flags[t].isNew);
  for (const t of newFlags) delete flags[t].isNew;
  if (newFlags.length) console.log('Paused by news: ' + newFlags.map(t => t + ' (' + flags[t].word + ')').join(', '));
  console.log('Mega Dip buys: ' + (newBuys.join(', ') || 'none') + '. Generational alerts: ' + (newGen.map(a => a.t).join(', ') || 'none'));

  if (newGen.length && process.env.GITHUB_TOKEN && process.env.GITHUB_REPOSITORY) {
    const [owner, repo] = process.env.GITHUB_REPOSITORY.split('/');
    const site = 'https://' + owner + '.github.io/' + repo + '/';
    for (const a of newGen) {
      const name = (info.s[a.t] && info.s[a.t].n) || a.t;
      const when = a.tm === 'close' ? 'at the close' : 'at ' + a.tm + ' New York time';
      const heads = ((news[a.t] && news[a.t].items) || []).map(x => '- ' + x.h + (x.s ? ' (' + x.s + ')' : '')).join('\n') || '- No headlines found this week.';
      const body = '@' + owner + ' **' + name + ' (' + a.t + ')** has used all ' + cfg.maxSteps + ' Mega Dip add-ons and is down **' + (-a.drop).toFixed(1) + '%** from its recent high ($' + a.price + ' ' + when + ').\n\nThis is either a great time to buy or a company in real trouble, so the decision is yours. Open Dip Radar to decide: ' + site + '\n\n**Recent headlines**\n' + heads;
      const r = await fetch('https://api.github.com/repos/' + owner + '/' + repo + '/issues', {
        method: 'POST', headers: { Authorization: 'Bearer ' + process.env.GITHUB_TOKEN, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Generational dip: ' + name + ' (' + a.t + ') down ' + (-a.drop).toFixed(1) + '%', body })
      });
      console.log('Alert issue for ' + a.t + ': HTTP ' + r.status);
      if (r.ok) alerted[a.t + ':' + a.day] = true;
    }
  }
  // Tell the owner if a stock they hold has danger words in its news.
  const heldFlags = newFlags.filter(held);
  if (heldFlags.length && process.env.GITHUB_TOKEN && process.env.GITHUB_REPOSITORY) {
    const [owner, repo] = process.env.GITHUB_REPOSITORY.split('/');
    for (const t of heldFlags) {
      const f = flags[t], name = (info.s[t] && info.s[t].n) || t;
      const where = ['mega', 'gen'].filter(p => pre.P[p].pos[t]).map(p => p === 'mega' ? 'Mega Dip' : 'Generational').join(' and ');
      const body = '@' + owner + ' A headline about **' + name + ' (' + t + ')** mentions **"' + f.word + '"**:\n\n> ' + f.h + (f.u ? '\n> ' + f.u : '') + '\n\nYou hold it in your ' + where + ' portfolio. Automatic buys for it are paused until ' + f.until + '. This is a keyword match, so read the story before deciding whether to sell: https://' + owner + '.github.io/' + repo + '/';
      const r = await fetch('https://api.github.com/repos/' + owner + '/' + repo + '/issues', {
        method: 'POST', headers: { Authorization: 'Bearer ' + process.env.GITHUB_TOKEN, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'News warning: ' + name + ' (' + t + ') mentions "' + f.word + '"', body })
      });
      console.log('News warning issue for ' + t + ': HTTP ' + r.status);
    }
  }
  write('data/flags.json', flags);
  if (MODE === 'close') { write('data/prices.json', prices); write('data/info.json', info); }
  write('data/intraday.json', intraday); write('data/news.json', news); write('data/alerted.json', alerted);
  write('data/status.json', { checked: new Date().toISOString(), mode: MODE, day, tm });
}
main().catch(e => { console.error(e.message); process.exit(1); });
