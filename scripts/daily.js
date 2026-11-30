/* Dip Radar scan. Two modes:
   MODE=live  (about every 15 min while the US market is open, .github/workflows/live-scan.yml)
     Light: gets the current price (and today's open) of SPY, the stocks held and the stocks in pending orders
     (about 15 Finnhub calls) and writes data/live.json, so the site can show today's fills and values.
     Writes market=open|closed to $GITHUB_OUTPUT so the workflow knows whether to queue the next check.
   MODE=close (default, after the close, .github/workflows/daily-scan.yml, with backup runs later)
     Saves the close and open of every current S&P 500 member (plus anything held or in pending orders),
     confirms stock splits, runs the rules (engine.js) and posts the order alert as a GitHub issue.
   Alert text: scripts/notify.js. Env for tests: FINNHUB_BASE, YAHOO_BASE, GITHUB_API_BASE, CALL_GAP_MS, NOW_MS, CLOSE_BUDGET_MS. */
const fs = require('fs');
const path = require('path');
const E = require('../engine.js');
const N = require('./notify.js');

const ROOT = process.env.DIP_ROOT || path.join(__dirname, '..');
const KEY = process.env.FINNHUB_KEY;
const MODE = process.env.MODE === 'live' ? 'live' : 'close';
const BASE = process.env.FINNHUB_BASE || 'https://finnhub.io/api/v1/';
const YAHOO = process.env.YAHOO_BASE || 'https://query1.finance.yahoo.com/v8/finance/chart/';
const GH_API = (process.env.GITHUB_API_BASE || 'https://api.github.com').replace(/\/+$/, '');
// Finnhub's free plan allows 60 calls a minute. One call every 1300 ms (including the call's own
// time) is about 46 a minute, leaving room so a slow minute never trips the limit.
const GAP = +(process.env.CALL_GAP_MS || 1300);
const now = () => process.env.NOW_MS ? +process.env.NOW_MS : Date.now();
// The closing scan stops fetching after this long (the job times out at 90 minutes). What is missing then counts as
// missing: under 90% of prices, the alert waits for a backup run, which fetches only what is missing.
const T0 = Date.now(), BUDGET = +(process.env.CLOSE_BUDGET_MS || 50 * 60e3);
const overBudget = () => Date.now() - T0 > BUDGET;
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8')); } catch (e) { return d; } };
const write = (f, v) => fs.writeFileSync(path.join(ROOT, f), JSON.stringify(v));
const wait = ms => new Promise(r => setTimeout(r, ms));
const nyDate = ms => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const nyTime = ms => new Date(ms).toLocaleTimeString('en-GB', { timeZone: 'America/New_York', hour12: false }).slice(0, 5);
const r2 = v => v == null ? null : Math.round(v * 100) / 100;
const pos = v => typeof v === 'number' && isFinite(v) && v > 0 ? v : null;
const addDays = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);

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
    await wait(Math.min(5000 * Math.pow(2, Math.min(k, 3)), +(process.env.RETRY_MAX_MS || 1e9))); // network or server error: back off and retry
  }
  throw new Error('Gave up after several tries: ' + p.split('?')[0]);
}

async function marketOpen() {
  try { const m = await api('stock/market-status?exchange=US'); if (m && typeof m.isOpen === 'boolean') return m.isOpen; } catch (e) { console.log('market-status: ' + e.message); }
  // Fallback: weekday, 9:30 to 16:00 New York time.
  const t = now(), wd = new Date(t).toLocaleDateString('en-US', { timeZone: 'America/New_York', weekday: 'short' }), tm = nyTime(t);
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
    return list.some(x => x && x.numerator > 0 && x.denominator > 0 && now() - x.date * 1000 < 10 * 864e5 && Math.abs((x.denominator / x.numerator) / ratio - 1) < 0.03);
  } catch (e) { return false; }
}

// The split ratio (as E.splitRatio returns it) nearest to the move from prev to now, if within 8% of it.
function nearSplit(prev, now) {
  if (!(prev > 0) || !(now > 0)) return null;
  const r = now / prev;
  if (r > 0.7 && r < 1.4) return null;
  let best = null, bd = 0.08;
  for (const n of [2, 3, 4, 5, 6, 8, 10, 15, 20, 25, 30, 40, 50, 1.5]) for (const x of [1 / n, n]) { const d = Math.abs(r / x - 1); if (d < bd) { best = x; bd = d; } }
  return best;
}

// GitHub issue for the owner (the GitHub app sends a push because the body @mentions them).
async function postIssue(owner, repo, title, body) {
  try {
    const r = await fetch(GH_API + '/repos/' + owner + '/' + repo + '/issues', {
      method: 'POST', headers: { Authorization: 'Bearer ' + process.env.GITHUB_TOKEN, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', 'User-Agent': 'dip-radar' },
      body: JSON.stringify({ title, body }), signal: AbortSignal.timeout(20000)
    });
    let number = null; try { number = (await r.json()).number || null; } catch (e) { /* no body */ }
    return { ok: r.ok, status: r.status, number };
  } catch (e) { return { ok: false, status: 0, error: e.message }; }
}

// Make every c and o array as long as dates (null where unknown).
function align(prices) {
  prices.o = prices.o || {}; prices.splits = prices.splits || {};
  const n = prices.dates.length;
  for (const k of ['c', 'o']) for (const t in prices[k]) { const a = prices[k][t]; while (a.length < n) a.push(null); if (a.length > n) a.length = n; }
}

async function liveScan(cfg, prices, status) {
  const open = await marketOpen();
  // Tell the workflow whether the market is open, so it knows whether to queue the next check.
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, 'market=' + (open ? 'open' : 'closed') + '\n');
  if (!open) { console.log('Market is closed. Nothing to do.'); return; }
  const t = now(), day = nyDate(t), tm = nyTime(t);
  const R = E.run(prices, cfg, null);
  const tickers = [...new Set(['SPY', ...Object.keys(R.pos), ...R.orders.map(o => o.t)])];
  // Keep what an earlier check today already got (an open does not change; a failed quote keeps its last price).
  const old = read('data/live.json', null), same = old && old.day === day;
  const p = {}, o = {};
  for (const s of tickers) {
    try {
      const q = await api('quote?symbol=' + encodeURIComponent(s));
      // A "no data" answer ({c:0,t:0}) or a quote from an earlier day gets nothing new, but still keeps what an earlier check got.
      if (q && q.t && nyDate(q.t * 1000) === day) { if (pos(q.c)) p[s] = r2(q.c); if (pos(q.o)) o[s] = r2(q.o); }
    } catch (e) { console.log(s + ': ' + e.message); }
    if (same && p[s] == null && pos((old.p || {})[s])) p[s] = old.p[s];
    if (same && o[s] == null && pos((old.o || {})[s])) o[s] = old.o[s];
  }
  const checked = new Date(t).toISOString();
  write('data/live.json', { day, tm, checked, p, o });
  status.live = { day, tm, checked, n: Object.keys(p).length, of: tickers.length };
  write('data/status.json', status);
  console.log('Live prices at ' + day + ' ' + tm + ' New York time: ' + Object.keys(p).length + ' of ' + tickers.length + ' (' + tickers.join(' ') + ')');
}

async function closeScan(cfg, prices, info, status, alerted, sp) {
  // The closing scan runs after the market closes; a run started by hand during the day would
  // save mid-day prices as the close.
  if (process.env.FORCE_CLOSE !== '1' && await marketOpen()) { console.log('The market is still open. The closing scan runs after 4 pm New York time (1 PM PT).'); return; }
  const spy = await api('quote?symbol=SPY');
  if (!spy || !spy.t) throw new Error('No SPY quote returned');
  const day = nyDate(spy.t * 1000);
  const before = E.run(prices, cfg, null);
  const old = status.close || {};
  const saved = old.day === day && old.filled >= 0.95 && prices.dates.includes(day);
  let filled = saved ? old.filled : null, got = 0, of = 0;
  if (saved) console.log('Closing prices for ' + day + ' are already saved. Checking the alert only.');
  else {
    let i = prices.dates.indexOf(day);
    if (i < 0) {
      prices.dates.push(day); prices.dates.sort(); i = prices.dates.indexOf(day);
      for (const k of ['c', 'o']) for (const t in prices[k]) prices[k][t].splice(i, 0, null);
    }
    align(prices);
    // Every current member, plus anything still held or in pending orders.
    const tickers = [...new Set(['SPY', ...sp, ...Object.keys(before.pos), ...before.orders.map(o => o.t)])];
    of = tickers.length;
    const blank = () => prices.dates.map(() => null);
    let late = false;
    for (const t of tickers) {
      const c = prices.c[t] || (prices.c[t] = blank()), o = prices.o[t] || (prices.o[t] = blank());
      if (c[i] != null && o[i] != null) { got++; continue; } // a backup run only fetches what is missing
      if (t !== 'SPY' && (late || overBudget())) { if (!late) console.log('Out of time: the rest count as missing; a backup run fetches them.'); late = true; if (c[i] != null) got++; continue; }
      try {
        const q = t === 'SPY' ? spy : await api('quote?symbol=' + encodeURIComponent(t));
        if (!q || !q.t || !pos(q.c) || nyDate(q.t * 1000) !== day) continue;
        c[i] = r2(q.c); if (pos(q.o)) o[i] = r2(q.o);
        got++;
      } catch (e) { console.log(t + ': ' + e.message); }
    }
    // Drop arrays that never got a price (e.g. a ticker that failed on its first day).
    for (const t of Object.keys(prices.c)) if (!prices.c[t].some(v => v != null)) { delete prices.c[t]; delete prices.o[t]; }
    for (const t of Object.keys(prices.o)) if (!prices.c[t]) delete prices.o[t];
    filled = of ? got / of : 0;
    console.log('Closing prices for ' + day + ': ' + got + ' of ' + of);
    // Stock splits: a close that is exactly 1/2, 1/3, 2/3 ... of the one before, confirmed by Yahoo, is recorded.
    // The engine then scales earlier prices so the rules see the true change. The last 5 saved days are checked,
    // so a split Yahoo had not listed yet is picked up by a later scan.
    for (const t in prices.c) {
      const arr = prices.c[t];
      for (let j = Math.max(1, i - 4); j <= i; j++) {
        // exact: a move the engine treats as split-like (it made no decision on it). Yahoo is also asked about a move
        // within 8% of a split ratio (a split on a day the stock also moved), and stays the judge with its own ratio.
        const pc = E.prevClose(arr, j), exact = E.splitRatio(pc, arr[j]), ratio = exact || nearSplit(pc, arr[j]);
        if (!ratio || (prices.splits[t] || []).some(x => x.day === prices.dates[j])) continue;
        // rec: the close it was recorded at, when that is later than the split day and the engine held off on those
        // days (it keeps that past unchanged).
        if (await splitConfirmed(t, ratio)) { (prices.splits[t] = prices.splits[t] || []).push(Object.assign({ day: prices.dates[j], ratio }, exact && prices.dates[j] < day ? { rec: day } : {})); console.log('Stock split recorded for ' + t + ' on ' + prices.dates[j] + ': earlier prices x ' + ratio.toFixed(4)); }
        else if (j === i && exact) console.log('Possible split for ' + t + ' not confirmed; the rules make no decision on it today.');
      }
    }
    // Names for the alert and the site: only companies never looked up.
    let looked = 0;
    for (const t of tickers.filter(t => t !== 'SPY' && !(info.s[t] && info.s[t].n))) {
      if (looked++ >= 60 || overBudget()) break;
      try { const pr = await api('stock/profile2?symbol=' + encodeURIComponent(t)); if (pr && pr.name) info.s[t] = { n: String(pr.name), ind: String(pr.finnhubIndustry || '') }; }
      catch (e) { console.log(t + ' profile: ' + e.message); }
    }
    if (looked) info.updated = new Date(now()).toISOString();
    write('data/prices.json', prices);
    write('data/info.json', info);
  }

  // Run the rules on the saved closes and send the order alert.
  const R = E.run(prices, cfg, null);
  const note = await alert(R, cfg, info, alerted, day, filled);
  status.close = Object.assign({ day, filled: filled == null ? null : Math.round(filled * 1000) / 1000, checked: new Date(now()).toISOString() },
    saved ? { n: old.n, of: old.of } : { n: got, of }, { orders: R.last === day ? R.orders.length : null, alert: note });
  write('data/status.json', status);
  write('data/alerted.json', alerted);
}

// Posts the alert for decision day `day` once. Returns a short note for status.json.
async function alert(R, cfg, info, alerted, day, filled) {
  if (!R.started || R.last !== day) { console.log('No decision for ' + day + (R.started ? ' (no saved close for it)' : ' (before the start date ' + cfg.startDate + ')') + '.'); return 'none'; }
  const lastBackup = now() >= Date.parse(addDays(day, 1) + 'T02:30:00Z');
  if (filled != null && filled < 0.9 && !lastBackup) { console.log('Only ' + Math.round(filled * 100) + '% of closing prices so far; the alert waits for a backup run.'); return 'waiting'; }
  const gh = process.env.GITHUB_TOKEN && process.env.GITHUB_REPOSITORY;
  const [owner, repo] = gh ? process.env.GITHUB_REPOSITORY.split('/') : ['owner', 'repo'];
  const site = 'https://' + owner + '.github.io/' + repo + '/';
  await missedAlert(R, info, alerted, day, gh, owner, repo, site);
  const key = N.orderKey(R.orders), prev = alerted[day];
  console.log('Orders for ' + R.fillDay + ': ' + (key || 'none'));
  if (prev && prev.key === key) return prev.issue ? 'posted' : 'none';
  if (!R.orders.length && !(prev && prev.issue)) { alerted[day] = { key: '', issue: null, at: new Date(now()).toISOString() }; return 'none'; }
  // At most one "Updated orders" issue per decision day, and only once the closing prices are complete (no later
  // run fetches more) or on the last backup run, so one evening never sends a chain of updates.
  if (prev && prev.issue && ((prev.updates || 0) >= 1 || (filled != null && filled < 0.95 && !lastBackup))) {
    console.log('The orders changed since the alert, but ' + ((prev.updates || 0) >= 1 ? 'an update was already sent.' : 'more closing prices may still come in; the update waits for a later run.'));
    return (prev.updates || 0) >= 1 ? 'posted' : 'update waiting';
  }
  const a = { orders: R.orders, info, owner, site, day, fillDay: R.fillDay, credit: R.credit, startCash: R.startCash, filled: filled != null && filled < 0.9 ? filled : null, previous: prev && prev.key };
  const msg = prev && prev.issue ? N.buildUpdate(a) : N.buildAlert(a);
  if (!gh) { console.log('No GITHUB_TOKEN/GITHUB_REPOSITORY, so the alert is only printed:\n' + msg.title + '\n\n' + msg.body); return 'not posted'; }
  const r = await postIssue(owner, repo, msg.title, msg.body);
  console.log((prev && prev.issue ? 'Update' : 'Alert') + ' issue "' + msg.title + '": HTTP ' + r.status + (r.number ? ' #' + r.number : ''));
  if (!r.ok) return 'failed';
  alerted[day] = { key, issue: r.number || true, at: new Date(now()).toISOString(), updates: prev && prev.issue ? (prev.updates || 0) + 1 : 0, first: prev && prev.issue ? prev.first || prev.issue : r.number || true };
  return 'posted';
}

// The alert for the decision day before `day` never went out (every run that evening failed to post), but the
// tracker filled its orders at the next open. Tell the owner once, so the tracker and their account do not drift.
async function missedAlert(R, info, alerted, day, gh, owner, repo, site) {
  const k = R.curve.findIndex(x => x.day === day), prevDay = k > 0 ? R.curve[k - 1].day : null;
  if (!prevDay) return;
  const rec = alerted[prevDay];
  // Posted already. A record with no issue (key '') was written by a run that found no orders at that time; fills that
  // exist now come from orders a later run found but could not post, so they were never alerted.
  if (rec && rec.issue) return;
  const fills = R.log.filter(e => e.decided === prevDay && e.day !== prevDay && (e.type === 'buy' || e.type === 'sell'));
  if (!fills.length) return;
  const msg = N.buildMissed({ fills, orders: R.last === day ? R.orders : [], owner, site, day: prevDay, fillDay: fills[0].day, credit: R.credit, startCash: R.startCash });
  if (!gh) { console.log('Missed alert (only printed):\n' + msg.title + '\n\n' + msg.body); return; }
  const r = await postIssue(owner, repo, msg.title, msg.body);
  console.log('Missed-alert issue "' + msg.title + '": HTTP ' + r.status + (r.number ? ' #' + r.number : ''));
  if (r.ok) alerted[prevDay] = { key: N.orderKey(fills), issue: r.number || true, at: new Date(now()).toISOString(), missed: true };
}

async function main() {
  if (!KEY) throw new Error('FINNHUB_KEY secret is missing. Add it under Settings > Secrets and variables > Actions.');
  const cfg = read('config.json');
  const prices = read('data/prices.json', { dates: [], c: {} });
  align(prices);
  const info = read('data/info.json', { updated: null, s: {} });
  info.s = info.s || {};
  const status = read('data/status.json', {});
  // Older status files were flat ({ mode, day, tm, filled, checked }): move them to the new shape.
  if (status.mode) {
    if (status.mode === 'close') status.close = { day: status.day, filled: status.filled, checked: status.checked };
    else if (!status.live) status.live = { day: status.day, tm: status.tm, checked: status.checked };
    for (const k of ['mode', 'day', 'tm', 'filled', 'checked']) delete status[k];
  }
  const alerted = read('data/alerted.json', {});
  const sp = fs.readFileSync(path.join(ROOT, 'sp500.txt'), 'utf8').split('\n').filter(l => l && !l.startsWith('#')).join(' ').trim().split(/\s+/);
  if (MODE === 'live') await liveScan(cfg, prices, status);
  else await closeScan(cfg, prices, info, status, alerted, sp);
}
if (require.main === module) main().catch(e => { console.error(e.message); process.exit(1); });
module.exports = { align };
