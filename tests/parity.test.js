/* Parity: engine.js must make exactly the same trades as the research backtester (research/backtest.js,
   strategy research/strategies/pullback.js) on the same prices.
   Needs research/history.json.gz (10 years of adjusted prices, not in git). Skips with a message without it.
   Run: node tests/parity.test.js

   Start semantics: the engine's first decision is at the close of cfg.startDate; the backtester's first decision
   is at the close of the trading day BEFORE `from`. So engine startDate = D[s0] <=> backtest from = D[s0 + 1].
   The engine's split guard is turned off here (opts.splitGuard = false): the research prices are already
   split-adjusted, so a real +50% or -33% day would otherwise look like an unconfirmed split. A second pass with
   the guard on reports how many decisions it changes. */
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
const HIST = path.join(ROOT, 'research', 'history.json.gz');
if (!fs.existsSync(HIST)) { console.log('SKIP parity: research/history.json.gz not found (run scripts/research-data.js to make it).'); process.exit(0); }
const bt = require('../research/backtest.js');
const E = require('../engine.js');

const data = bt.loadData();
const D = data.dates;
const sp = fs.readFileSync(path.join(ROOT, 'sp500.txt'), 'utf8').split('\n').filter(l => l && !l.startsWith('#')).join(' ').trim().split(/\s+/);
const uni = sp.filter(t => data.sym[t]);
const arr = a => Array.from(a, v => v === v ? v : null);
let fail = 0;
const check = (name, cond, extra) => { console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? ' ' + extra : '')); if (!cond) fail++; };

function window(startDate, endDate, warm) {
  const s0 = D.findIndex(d => d >= startDate);
  let e = -1; for (let i = D.length - 1; i >= 0; i--) if (D[i] <= endDate) { e = i; break; }
  const a = Math.max(0, s0 - warm);
  const prices = { dates: D.slice(a, e + 1), c: {}, o: {}, splits: {} };
  for (const t of ['SPY', ...uni]) { prices.c[t] = arr(data.sym[t].c.subarray(a, e + 1)); prices.o[t] = arr(data.sym[t].o.subarray(a, e + 1)); }
  return { s0, e, prices };
}

function compare(label, startDate, endDate, costs) {
  costs = costs == null ? 0.0005 : costs;
  const { s0, e, prices } = window(startDate, endDate, 260);
  const cfg = { startDate: D[s0], credit: 10, startCash: 10000, costs };
  const t0 = Date.now();
  const R = E.run(prices, cfg, null, { splitGuard: false });
  const ms = Date.now() - t0;
  const r = bt.run('pullback', { data, from: D[s0 + 1], to: D[e], costs, universe: uni });
  check(label + ': same start day', r.startDate === R.start && r.startDate === D[s0], r.startDate + ' / ' + R.start);
  const mine = R.log.filter(l => l.type === 'buy' || l.type === 'sell').map(l => [l.day, l.t, l.type, l.type === 'buy' ? l.credits : 'all'].join(' '));
  const theirs = r.fills.map(f => [f.date, f.t, f.side, f.side === 'buy' ? Math.round(f.dollars / 10) : 'all'].join(' '));
  let firstDiff = -1;
  for (let k = 0; k < Math.max(mine.length, theirs.length); k++) if (mine[k] !== theirs[k]) { firstDiff = k; break; }
  check(label + ': every fill (day, ticker, side, credits) matches', firstDiff < 0,
    mine.length + ' engine fills vs ' + theirs.length + ' backtest fills' + (firstDiff >= 0 ? '; first difference #' + firstDiff + ': engine "' + mine[firstDiff] + '" vs backtest "' + theirs[firstDiff] + '"' : ''));
  const skipsM = R.log.filter(l => l.type === 'skip').map(l => l.day + ' ' + l.t).join(',');
  const skipsT = r.skips.map(s => s.date + ' ' + s.t).join(',');
  check(label + ': same skipped buys', skipsM === skipsT, '(' + R.log.filter(l => l.type === 'skip').length + ')');
  const pendM = R.orders.map(o => [o.type, o.t, o.credits || 'all'].join(' ')).join(',');
  const pendT = r.pending.map(o => [o.type, o.t, o.credits || 'all'].join(' ')).join(',');
  check(label + ': same orders for the day after the end', pendM === pendT, '[' + pendM + ']');
  const eqT = r.equity[r.equity.length - 1], eqM = R.valueClose;
  check(label + ': same final value', Math.abs(eqT / eqM - 1) < 1e-9, eqM.toFixed(2) + ' vs ' + eqT.toFixed(2));
  check(label + ': same daily values', R.curve.length === r.equity.length && R.curve.every((c, k) => Math.abs(c.value / r.equity[k] - 1) < 1e-9), R.curve.length + ' days');
  console.log('  ' + label + ': engine run ' + ms + ' ms, ' + uni.length + ' stocks x ' + prices.dates.length + ' days, ' + mine.length + ' fills, final $' + eqM.toFixed(0));
  const G = E.run(prices, cfg, null);
  const mg = G.log.filter(l => l.type === 'buy' || l.type === 'sell').map(l => [l.day, l.t, l.type, l.credits || 'all'].join(' '));
  let gd = -1; for (let k = 0; k < Math.max(mg.length, mine.length); k++) if (mg[k] !== mine[k]) { gd = k; break; }
  console.log('  ' + label + ' with the split guard on: ' + G.guards.length + ' guarded decisions' + (G.guards.length ? ' (' + G.guards.slice(0, 5).map(g => g.day + ' ' + g.t).join(', ') + ')' : '') +
    (gd < 0 ? ', fills unchanged' : ', fills differ from #' + gd + ' (' + mg[gd] + ' vs ' + mine[gd] + ')'));
  check(label + ': the split guard only changes trades when it fired', gd < 0 || G.guards.length > 0);
  return { fills: mine.length, ms };
}

const runs = [
  compare('2023-2024', '2023-01-03', '2024-12-31'),
  compare('2020', '2020-01-02', '2020-12-31'),
  compare('2023-2024, no costs (the live config)', '2023-01-03', '2024-12-31', 0),
  compare('2017-11-30 to 2026-11-27', '2017-11-30', '2026-11-27')
];
console.log('\nFills compared: ' + runs.reduce((s, x) => s + x.fills, 0) + '. ' + (fail ? fail + ' FAILED' : 'All matched.'));
process.exitCode = fail ? 1 : 0;
