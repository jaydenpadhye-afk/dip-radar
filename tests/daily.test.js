/* End-to-end checks for scripts/daily.js (MODE=close and MODE=live) and scripts/backfill.js against local fake
   Finnhub, Yahoo and GitHub servers, on a temporary copy of the repo. Nothing touches the network or the real repo.
   Run: node tests/daily.test.js   (TMP_DIR overrides where the temporary copies go) */
'use strict';
const fs = require('fs'), path = require('path'), http = require('http'), os = require('os');
const { execFile } = require('child_process');
const E = require('../engine.js');

const ROOT = path.join(__dirname, '..');
const TMP = process.env.TMP_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'dip-radar-e2e-'));
let pass = 0, fail = 0;
function eq(name, a, b) {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (ok) pass++; else fail++;
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '\n   got      ' + JSON.stringify(a) + '\n   expected ' + JSON.stringify(b)));
}

// ---------------------------------------------------------------- fake servers
const S = { open: false, quotes: {}, fail: new Set(), issues: [], calls: [], splits: {}, history: null };
function handler(req, res) {
  const u = new URL(req.url, 'http://x');
  const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  if (u.pathname.startsWith('/fh/')) {
    const p = u.pathname.slice(4), sym = u.searchParams.get('symbol');
    S.calls.push(p + (sym ? ' ' + sym : ''));
    if (p === 'stock/market-status') return send(200, { isOpen: S.open });
    if (p === 'quote') { if (S.fail.has(sym) || !S.quotes[sym]) return send(404, {}); return send(200, S.quotes[sym]); }
    if (p === 'stock/profile2') return send(200, { name: sym + ' Corp', finnhubIndustry: 'Testing' });
    return send(404, {});
  }
  if (u.pathname.startsWith('/yh/')) {
    const sym = decodeURIComponent(u.pathname.slice(4));
    if (u.searchParams.get('events') === 'split') return send(200, { chart: { result: [{ events: { splits: S.splits[sym] || {} } }] } });
    const h = S.history && S.history[sym];
    if (!h) return send(404, {});
    return send(200, { chart: { result: [{ timestamp: h.map(x => x[0]), indicators: { quote: [{ close: h.map(x => x[1]) }] } }] } });
  }
  if (u.pathname.startsWith('/gh/') && req.method === 'POST') {
    let body = ''; req.on('data', d => { body += d; }); req.on('end', () => { const j = JSON.parse(body); S.issues.push(j); send(201, { number: S.issues.length }); });
    return;
  }
  send(404, {});
}
const server = http.createServer(handler);

// ---------------------------------------------------------------- a small repo copy
const SP = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE', 'FFF'];
function tradingDaysBefore(day, n) { const out = []; let t = Date.parse(day + 'T12:00:00Z'); while (out.length < n) { t -= 864e5; const d = new Date(t).toISOString().slice(0, 10); if (E.isTradingDay(d)) out.unshift(d); } return out; }
function makeRepo(name) {
  const dir = path.join(TMP, name);
  fs.rmSync(dir, { recursive: true, force: true });
  for (const d of ['scripts', 'data']) fs.mkdirSync(path.join(dir, d), { recursive: true });
  for (const f of ['engine.js', 'config.json', 'scripts/daily.js', 'scripts/notify.js', 'scripts/backfill.js']) fs.copyFileSync(path.join(ROOT, f), path.join(dir, f));
  fs.writeFileSync(path.join(dir, 'sp500.txt'), '# test list\n' + SP.join(' ') + '\n');
  const dates = tradingDaysBefore('2026-11-30', 230), n = dates.length;
  const ramp = (a, b) => Array.from({ length: n }, (_, k) => +(a + (b - a) * k / (n - 1)).toFixed(2));
  const c = { SPY: ramp(500, 600) };
  for (const t of SP) c[t] = ramp(50, 100);
  c.ZZZ = ramp(10, 20).map((v, k) => k < n - 30 ? v : null); // a former member, no longer fetched
  fs.writeFileSync(path.join(dir, 'data/prices.json'), JSON.stringify({ dates, c }));
  fs.writeFileSync(path.join(dir, 'data/info.json'), JSON.stringify({ updated: '2026-11-29T00:00:00Z', s: { AAA: { n: 'Alpha Inc', ind: 'Tech' }, BBB: { n: 'Beta Co', ind: 'Tech' }, CCC: { n: 'Gamma', ind: 'X' }, DDD: { n: 'Delta', ind: 'X' }, EEE: { n: 'Eps', ind: 'X' } } }));
  fs.writeFileSync(path.join(dir, 'data/status.json'), JSON.stringify({ checked: '2026-11-30T17:58:05.927Z', mode: 'live', day: '2026-11-30', tm: '12:47' }));
  fs.writeFileSync(path.join(dir, 'data/alerted.json'), '{}');
  return dir;
}
const readJ = (dir, f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
const tsOf = (day, hhmmUtc) => Math.floor(Date.parse(day + 'T' + hhmmUtc + ':00Z') / 1000);
// Closing quotes for 2026-11-30 (21:00 UTC = 4 PM New York). BBB falls 7%, AAA 6%: both are buys (BBB first).
function closeQuotes() {
  const t = tsOf('2026-11-30', '21:00');
  S.quotes = { SPY: { c: 601, o: 600, t }, AAA: { c: 94, o: 99, t }, BBB: { c: 93, o: 99.5, t }, CCC: { c: 100.2, o: 100, t }, DDD: { c: 100.1, o: 100, t }, EEE: { c: 99.9, o: 100, t }, FFF: { c: 50, o: 50.2, t } };
  // FFF halves: a 2-for-1 split that Yahoo confirms.
  S.splits = { FFF: { x: { date: tsOf('2026-11-30', '14:30'), numerator: 2, denominator: 1 } } };
}

function run(dir, env) {
  const out = path.join(dir, 'gh-output.txt');
  fs.writeFileSync(out, '');
  const port = server.address().port;
  const e = Object.assign({}, process.env, {
    FINNHUB_KEY: 'test-key', FINNHUB_BASE: 'http://127.0.0.1:' + port + '/fh/', YAHOO_BASE: 'http://127.0.0.1:' + port + '/yh/', GITHUB_API_BASE: 'http://127.0.0.1:' + port + '/gh',
    GITHUB_TOKEN: 'test-token', GITHUB_REPOSITORY: 'owner1/dip-radar', GITHUB_OUTPUT: out, CALL_GAP_MS: '0', RETRY_MAX_MS: '10', MODE: 'close', FORCE_CLOSE: ''
  }, env || {});
  S.calls = [];
  return new Promise(resolve => execFile(process.execPath, [path.join(dir, 'scripts/daily.js')], { env: e, timeout: 60000 }, (err, stdout, stderr) => {
    resolve({ code: err ? err.code || 1 : 0, out: stdout + stderr, ghOut: fs.readFileSync(out, 'utf8') });
  }));
}
const quoteCalls = () => S.calls.filter(c => c.startsWith('quote ')).map(c => c.slice(6));

async function main() {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  console.log('temp repos in ' + TMP);

  // ============================================================ close mode: first run after the close
  let dir = makeRepo('close');
  closeQuotes(); S.open = false; S.issues = [];
  let r = await run(dir, { NOW_MS: String(Date.parse('2026-11-30T21:30:00Z')) });
  eq('close run exits 0', r.code, 0);
  let p = readJ(dir, 'data/prices.json'), i = p.dates.indexOf('2026-11-30');
  eq('close: the day is added to dates', i, p.dates.length - 1);
  eq('close: closes saved', SP.concat('SPY').map(t => p.c[t][i]), [94, 93, 100.2, 100.1, 99.9, 50, 601]);
  eq('close: opens saved, lined up with dates', SP.concat('SPY').map(t => [p.o[t].length, p.o[t][i]]), [[231, 99], [231, 99.5], [231, 100], [231, 100], [231, 100], [231, 50.2], [231, 600]]);
  eq('close: earlier opens are null', p.o.AAA.slice(0, 3), [null, null, null]);
  eq('close: former member kept but not fetched', [p.c.ZZZ[i], quoteCalls().includes('ZZZ')], [null, false]);
  eq('close: split confirmed by Yahoo is recorded', p.splits, { FFF: [{ day: '2026-11-30', ratio: 0.5 }] });
  eq('close: missing company name looked up', readJ(dir, 'data/info.json').s.FFF, { n: 'FFF Corp', ind: 'Testing' });
  let st = readJ(dir, 'data/status.json');
  eq('close: status', [st.close.day, st.close.filled, typeof st.close.checked, st.close.orders, st.close.alert, st.live.day, st.live.tm, 'mode' in st], ['2026-11-30', 1, 'string', 2, 'posted', '2026-11-30', '12:47', false]);
  eq('close: one alert issue', S.issues.map(x => x.title), ['Buy 100 credits of BBB · Buy 100 credits of AAA']);
  const body = S.issues[0] && S.issues[0].body || '';
  eq('close: alert body', [body.startsWith('@owner1 Orders for the open on Tue, Dec 1 (6:30 AM PT).'), body.includes('**Buy 100 credits of BBB** (Beta Co)'), body.includes('https://owner1.github.io/dip-radar/'), body.includes('Decided on closing prices from Mon, Nov 30.')], [true, true, true, true]);
  let al = readJ(dir, 'data/alerted.json');
  eq('close: alert recorded for the decision day', [Object.keys(al), al['2026-11-30'].key, al['2026-11-30'].issue], [['2026-11-30'], 'buy BBB 100, buy AAA 100', 1]);
  eq('close: split stock not bought (it looks like a 50% fall without the split record)', /FFF/.test(S.issues[0].title), false);

  // ---- a backup run the same evening: nothing refetched, no second issue
  r = await run(dir, { NOW_MS: String(Date.parse('2026-11-30T23:47:00Z')) });
  eq('backup run: only the SPY quote is fetched', quoteCalls(), ['SPY']);
  eq('backup run: no second issue (dedupe)', S.issues.length, 1);

  // ---- closing prices saved, but the alert never went out (posting failed, or the old code ran)
  fs.writeFileSync(path.join(dir, 'data/alerted.json'), '{}');
  r = await run(dir, { NOW_MS: String(Date.parse('2026-12-01T03:17:00Z')) });
  eq('saved but not alerted: alert posted without refetching', [quoteCalls(), S.issues.length, S.issues[1] && S.issues[1].title], [['SPY'], 2, 'Buy 100 credits of BBB · Buy 100 credits of AAA']);

  // ---- the old status file shape counts as saved too
  const dirOld = makeRepo('old-status');
  fs.copyFileSync(path.join(dir, 'data/prices.json'), path.join(dirOld, 'data/prices.json'));
  fs.writeFileSync(path.join(dirOld, 'data/status.json'), JSON.stringify({ checked: '2026-11-30T21:40:00Z', mode: 'close', day: '2026-11-30', tm: 'close', filled: 0.998 }));
  S.issues = [];
  r = await run(dirOld, { NOW_MS: String(Date.parse('2026-11-30T23:47:00Z')) });
  eq('old status shape: alert posted without refetching', [quoteCalls(), S.issues.length], [['SPY'], 1]);

  // ============================================================ incomplete closing data
  dir = makeRepo('incomplete');
  closeQuotes(); S.issues = []; S.fail = new Set(['AAA', 'CCC', 'DDD']); // 4 of 7 prices
  r = await run(dir, { NOW_MS: String(Date.parse('2026-11-30T21:30:00Z')) });
  st = readJ(dir, 'data/status.json');
  eq('incomplete: waits for a backup run', [S.issues.length, st.close.filled, st.close.alert], [0, 0.571, 'waiting']);
  r = await run(dir, { NOW_MS: String(Date.parse('2026-11-30T23:47:00Z')) });
  eq('incomplete: only the missing prices are fetched again', quoteCalls().sort(), ['AAA', 'CCC', 'DDD', 'SPY']);
  eq('incomplete: still waiting at 23:47 UTC', S.issues.length, 0);
  r = await run(dir, { NOW_MS: String(Date.parse('2026-12-01T03:17:00Z')) });
  eq('incomplete: the last backup run (after 02:30 UTC) alerts anyway, with a note', [S.issues.map(x => x.title), /only 57% of stocks/.test(S.issues[0] && S.issues[0].body)], [['Buy 100 credits of BBB'], true]);
  S.fail = new Set();
  r = await run(dir, { NOW_MS: String(Date.parse('2026-12-01T04:00:00Z')), FORCE_CLOSE: '1' });
  eq('incomplete: more prices later change the orders: one "Updated orders" issue', [S.issues.length, S.issues[1] && S.issues[1].title], [2, 'Updated orders for Tue, Dec 1: Buy 100 credits of BBB · Buy 100 credits of AAA']);
  eq('incomplete: update body', /Full new list/.test(S.issues[1] && S.issues[1].body), true);
  r = await run(dir, { NOW_MS: String(Date.parse('2026-12-01T04:30:00Z')), FORCE_CLOSE: '1' });
  eq('incomplete: no further issue when nothing changed', S.issues.length, 2);

  // ============================================================ the market is still open
  dir = makeRepo('still-open');
  closeQuotes(); S.issues = []; S.open = true;
  r = await run(dir, { NOW_MS: String(Date.parse('2026-11-30T19:00:00Z')) });
  eq('close mode while the market is open: nothing saved', [readJ(dir, 'data/prices.json').dates.includes('2026-11-30'), /still open/.test(r.out)], [false, true]);

  // ============================================================ live mode
  dir = path.join(TMP, 'close'); // the repo from the first close run: BBB and AAA are pending buys
  S.open = true;
  const t = tsOf('2026-12-01', '15:15');
  S.quotes = { SPY: { c: 603, o: 602, t }, AAA: { c: 95, o: 94.5, t }, BBB: { c: 94, o: 93.5, t }, CCC: { c: 101, o: 100, t } };
  r = await run(dir, { MODE: 'live', NOW_MS: String(Date.parse('2026-12-01T15:15:00Z')) });
  eq('live: exit 0 and market=open for the workflow', [r.code, r.ghOut], [0, 'market=open\n']);
  eq('live: only SPY + held + pending tickers fetched', quoteCalls(), ['SPY', 'BBB', 'AAA']);
  const lv = readJ(dir, 'data/live.json');
  eq('live: live.json', [lv.day, lv.tm, typeof lv.checked, lv.p, lv.o], ['2026-12-01', '10:15', 'string', { SPY: 603, BBB: 94, AAA: 95 }, { SPY: 602, BBB: 93.5, AAA: 94.5 }]);
  st = readJ(dir, 'data/status.json');
  eq('live: status.live', [st.live.day, st.live.tm, st.live.n, st.live.of, st.close.day], ['2026-12-01', '10:15', 3, 3, '2026-11-30']);
  const R = E.run(readJ(dir, 'data/prices.json'), readJ(dir, 'config.json'), lv);
  eq('live: the engine fills the pending orders at today\'s opens', R.filledToday.map(x => x.type + ' ' + x.t + ' ' + x.price), ['buy BBB 93.5', 'buy AAA 94.5']);
  eq('live: no issue posted', S.issues.length, 0);
  // ---- a later check where one quote fails keeps the open (and price) an earlier check got today
  S.fail = new Set(['BBB']); S.quotes.AAA = { c: 96, o: 94.5, t: tsOf('2026-12-01', '15:30') };
  r = await run(dir, { MODE: 'live', NOW_MS: String(Date.parse('2026-12-01T15:30:00Z')) });
  const lv2 = readJ(dir, 'data/live.json');
  eq('live: a failed quote keeps today\'s earlier open and price', [lv2.tm, lv2.o.BBB, lv2.p.BBB, lv2.p.AAA], ['10:30', 93.5, 94, 96]);
  // ---- Finnhub's "no data" answer (HTTP 200 {c:0,o:0,t:0}) or a quote dated an earlier day also keeps them
  S.fail = new Set(); S.quotes.BBB = { c: 0, o: 0, t: 0 }; S.quotes.AAA = { c: 93, o: 92, t: tsOf('2026-11-30', '21:00') };
  r = await run(dir, { MODE: 'live', NOW_MS: String(Date.parse('2026-12-01T15:45:00Z')) });
  const lv3 = readJ(dir, 'data/live.json');
  eq('live: a "no data" or stale quote keeps today\'s earlier open and price', [lv3.tm, lv3.o.BBB, lv3.p.BBB, lv3.o.AAA, lv3.p.AAA], ['10:45', 93.5, 94, 94.5, 96]);
  eq('live: so the engine still shows both as filled', E.run(readJ(dir, 'data/prices.json'), readJ(dir, 'config.json'), lv3).filledToday.map(x => x.type + ' ' + x.t), ['buy BBB', 'buy AAA']);
  S.fail = new Set();
  S.open = false;
  const before = fs.readFileSync(path.join(dir, 'data/live.json'), 'utf8');
  r = await run(dir, { MODE: 'live', NOW_MS: String(Date.parse('2026-12-01T21:15:00Z')) });
  eq('live, market closed: market=closed, nothing written', [r.ghOut, fs.readFileSync(path.join(dir, 'data/live.json'), 'utf8') === before, quoteCalls()], ['market=closed\n', true, []]);

  // ============================================================ out of time: the rest count as missing
  dir = makeRepo('budget');
  closeQuotes(); S.open = false; S.issues = [];
  r = await run(dir, { NOW_MS: String(Date.parse('2026-11-30T21:30:00Z')), CLOSE_BUDGET_MS: '0' });
  st = readJ(dir, 'data/status.json');
  eq('out of time: only SPY saved, the alert waits', [quoteCalls(), st.close.filled, st.close.alert, S.issues.length, readJ(dir, 'data/prices.json').c.SPY.slice(-1)[0]], [['SPY'], 0.143, 'waiting', 0, 601]);

  // ============================================================ an alert that never went out (every post failed)
  dir = makeRepo('missed');
  closeQuotes(); S.issues = [];
  r = await run(dir, { NOW_MS: String(Date.parse('2026-11-30T21:30:00Z')) });
  fs.writeFileSync(path.join(dir, 'data/alerted.json'), '{}'); S.issues = [];
  const t2 = tsOf('2026-12-01', '21:00');
  S.quotes = { SPY: { c: 602, o: 601, t: t2 }, AAA: { c: 95, o: 94.5, t: t2 }, BBB: { c: 94, o: 93.5, t: t2 }, CCC: { c: 100.3, o: 100, t: t2 }, DDD: { c: 100.2, o: 100, t: t2 }, EEE: { c: 100, o: 100, t: t2 }, FFF: { c: 50.1, o: 50, t: t2 } };
  r = await run(dir, { NOW_MS: String(Date.parse('2026-12-01T21:30:00Z')) });
  al = readJ(dir, 'data/alerted.json');
  eq('missed alert: one catch-up issue for the orders filled at the Dec 1 open', [S.issues.map(x => x.title), al['2026-11-30'] && al['2026-11-30'].missed], [['Missed alert: Buy 100 credits of BBB · Buy 100 credits of AAA'], true]);
  eq('missed alert body', /did not go out, but the practice tracker filled these orders/.test(S.issues[0] && S.issues[0].body), true);
  r = await run(dir, { NOW_MS: String(Date.parse('2026-12-01T23:47:00Z')) });
  eq('missed alert: sent once', S.issues.length, 1);
  // ---- an early run that evening found no orders yet (key ''), the later runs found orders but could not post them
  dir = makeRepo('missed-empty');
  closeQuotes(); S.issues = [];
  r = await run(dir, { NOW_MS: String(Date.parse('2026-11-30T21:30:00Z')) });
  fs.writeFileSync(path.join(dir, 'data/alerted.json'), JSON.stringify({ '2026-11-30': { key: '', issue: null, at: '2026-11-30T21:25:00Z' } })); S.issues = [];
  S.quotes = { SPY: { c: 602, o: 601, t: t2 }, AAA: { c: 95, o: 94.5, t: t2 }, BBB: { c: 94, o: 93.5, t: t2 }, CCC: { c: 100.3, o: 100, t: t2 }, DDD: { c: 100.2, o: 100, t: t2 }, EEE: { c: 100, o: 100, t: t2 }, FFF: { c: 50.1, o: 50, t: t2 } };
  r = await run(dir, { NOW_MS: String(Date.parse('2026-12-01T21:30:00Z')) });
  eq('missed alert after an early no-orders record', S.issues.map(x => x.title), ['Missed alert: Buy 100 credits of BBB · Buy 100 credits of AAA']);

  // ============================================================ a split Yahoo confirms a day late keeps the day it was recorded
  dir = makeRepo('latesplit');
  closeQuotes(); S.issues = []; const yh = S.splits; S.splits = {};
  r = await run(dir, { NOW_MS: String(Date.parse('2026-11-30T21:30:00Z')) });
  eq('split not confirmed yet: nothing recorded', readJ(dir, 'data/prices.json').splits, {});
  const t3 = tsOf('2026-12-01', '21:00');
  for (const k in S.quotes) S.quotes[k] = Object.assign({}, S.quotes[k], { t: t3 });
  S.splits = yh;
  r = await run(dir, { NOW_MS: String(Date.parse('2026-12-01T21:30:00Z')) });
  eq('split confirmed the next evening: recorded with rec', readJ(dir, 'data/prices.json').splits, { FFF: [{ day: '2026-11-30', ratio: 0.5, rec: '2026-12-01' }] });

  // ============================================================ a split on a day the stock also moved (outside the engine's 1.5%)
  dir = makeRepo('widesplit');
  closeQuotes(); S.issues = []; S.quotes.FFF = { c: 49, o: 49.5, t: S.quotes.SPY.t };
  r = await run(dir, { NOW_MS: String(Date.parse('2026-11-30T21:30:00Z')) });
  eq('split with a -2% day: Yahoo is asked and it is recorded', [E.splitRatio(100, 49), readJ(dir, 'data/prices.json').splits], [null, { FFF: [{ day: '2026-11-30', ratio: 0.5 }] }]);

  // ============================================================ prices between 90% and 95%: alert, then at most one update
  dir = makeRepo('partial');
  const FILL = Array.from({ length: 24 }, (_, k) => 'G' + String(k + 1).padStart(2, '0'));
  fs.writeFileSync(path.join(dir, 'sp500.txt'), SP.concat(FILL).join(' ') + '\n');
  closeQuotes(); S.issues = [];
  for (const g of FILL) S.quotes[g] = { c: 100, o: 100, t: S.quotes.SPY.t };
  S.fail = new Set(['AAA', 'G01', 'G02']);
  r = await run(dir, { NOW_MS: String(Date.parse('2026-11-30T21:30:00Z')) });
  eq('90% in: alert posted', [readJ(dir, 'data/status.json').close.filled, S.issues.map(x => x.title)], [0.903, ['Buy 100 credits of BBB']]);
  S.fail = new Set(['G01', 'G02']);
  r = await run(dir, { NOW_MS: String(Date.parse('2026-11-30T23:47:00Z')) });
  st = readJ(dir, 'data/status.json');
  eq('94% in, orders changed: the update waits (more prices may come)', [st.close.filled, st.close.alert, S.issues.length], [0.935, 'update waiting', 1]);
  S.fail = new Set(['G01']);
  r = await run(dir, { NOW_MS: String(Date.parse('2026-12-01T03:17:00Z')) });
  eq('last backup run: one update', [S.issues.length, S.issues[1] && S.issues[1].title], [2, 'Updated orders for Tue, Dec 1: Buy 100 credits of BBB · Buy 100 credits of AAA']);
  S.fail = new Set();
  r = await run(dir, { NOW_MS: String(Date.parse('2026-12-01T04:00:00Z')), FORCE_CLOSE: '1' });
  eq('no further issues that evening', S.issues.length, 2);

  // ============================================================ backfill keeps opens and splits
  dir = path.join(TMP, 'close');
  p = readJ(dir, 'data/prices.json');
  const first = p.dates[0], back = tradingDaysBefore(first, 200);
  S.history = {};
  for (const s of ['SPY'].concat(SP)) S.history[s] = back.map(d => [tsOf(d, '20:00'), s === 'SPY' ? 450 : 40]);
  await new Promise(resolve => execFile(process.execPath, [path.join(dir, 'scripts/backfill.js')], { env: Object.assign({}, process.env, { YAHOO_BASE: 'http://127.0.0.1:' + server.address().port + '/yh/', STOOQ_BASE: 'http://127.0.0.1:' + server.address().port + '/none/', CALL_GAP_MS: '0' }), timeout: 60000 }, (err, so, se) => { if (err) console.log(so + se); resolve(); }));
  const q = readJ(dir, 'data/prices.json'), k = q.dates.indexOf('2026-11-30');
  eq('backfill: 200 days added in front', [q.dates.length, q.dates[0]], [p.dates.length + 200, back[0]]);
  eq('backfill: opens still lined up with dates', [q.o.AAA.length, q.o.AAA[k], q.o.SPY[k], q.o.AAA[0]], [q.dates.length, 99, 600, null]);
  eq('backfill: closes kept', [q.c.AAA[k], q.c.AAA[0]], [94, 40]);
  eq('backfill: splits kept', q.splits, p.splits);

  server.close();
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
}
main().catch(e => { console.error(e); server.close(); process.exitCode = 1; });
