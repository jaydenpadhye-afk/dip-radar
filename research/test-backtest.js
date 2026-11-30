/* Checks for research/backtest.js. Run: node research/test-backtest.js
   Proves: no look-ahead, fills at the next open (or next close), costs are charged, cash never goes negative,
   a synthetic series gives the hand-computed result, SPY buy-and-hold matches SPY's own adjusted return,
   and the reference strategy current.js makes the same trades as the old live engine (legacy-engine.js) on the same closes. */
'use strict';
const assert = require('assert');
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const bt = require('./backtest');
const engine = require('./legacy-engine.js'); // the old Mega Dip engine, frozen (the live engine.js is Pullback Bounce)

let pass = 0, fail = 0;
function test(name, fn) {
  const t0 = Date.now();
  try { fn(); pass++; console.log('PASS ' + name + ' (' + (Date.now() - t0) + 'ms)'); }
  catch (e) { fail++; console.log('FAIL ' + name + '\n  ' + (e && e.stack || e).toString().split('\n').slice(0, 4).join('\n  ')); }
}
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= (tol == null ? 1e-9 : tol) * Math.max(1, Math.abs(b)), (msg || '') + ' expected ' + b + ' got ' + a);

// ---------- synthetic data helpers
function weekdays(from, n) {
  const out = []; let d = Date.parse(from + 'T00:00:00Z');
  while (out.length < n) { const wd = new Date(d).getUTCDay(); if (wd !== 0 && wd !== 6) out.push(new Date(d).toISOString().slice(0, 10)); d += 864e5; }
  return out;
}
// series: { SYM: { c: [...], o?: [...] } }; SPY flat at 100 unless given.
function synth(series, opts) {
  const n = Object.values(series)[0].c.length, dates = weekdays((opts && opts.start) || '2020-01-06', n);
  const t = { SPY: { c: Array(n).fill(100), o: Array(n).fill(100) } };
  for (const k in series) t[k] = series[k];
  return bt.makeData({ dates, t, sectors: (opts && opts.sectors) || {} });
}
const strat = (onDay, name) => ({ name: name || 'test', defaults: {}, create: () => ({ onDay }) });
// A strategy that gives fixed orders on fixed decision days (by run day number).
const script = plan => strat(ctx => plan[ctx.runDay] || null, 'script');

const data = bt.loadData();
const D = data.dates, idx = d => data.index.get(d);

// ======================================================================= look-ahead
test('look-ahead: every accessor refuses a negative or fractional "ago"', () => {
  const names = ['close', 'open', 'low', 'rawClose', 'capEst'], withN = ['sma', 'highestClose', 'lowestClose', 'lowestLow', 'rsi', 'vol', 'ret', 'dropFromHigh', 'drawdown'];
  let checked = 0;
  bt.run(strat(ctx => {
    if (ctx.runDay !== 3) return;
    for (const f of names) { assert.throws(() => ctx[f]('AAPL', -1), bt.LookAheadError, f); assert.throws(() => ctx[f]('AAPL', 0.5), bt.LookAheadError, f); checked++; }
    for (const f of withN) { assert.throws(() => ctx[f]('AAPL', 5, -1), bt.LookAheadError, f); assert.throws(() => ctx[f]('AAPL', 5, -0.5), bt.LookAheadError, f); checked++; }
    assert.throws(() => ctx.industryMedian('AAPL', 'ret', 5, -1), bt.LookAheadError);
    // ago 0 is today's close, which IS allowed: the strategy runs after the close
    assert.strictEqual(ctx.close('AAPL', 0), data.sym.AAPL.c[ctx.index]);
    assert.strictEqual(ctx.close('AAPL'), data.sym.AAPL.c[ctx.index]);
  }), { data, from: '2020-03-02', to: '2020-03-31' });
  assert.strictEqual(checked, names.length + withN.length);
});

test('look-ahead: a strategy that tries to read tomorrow stops the run', () => {
  assert.throws(() => bt.run(strat(ctx => { if (ctx.close('SPY', -1) > ctx.close('SPY')) return { type: 'buy', t: 'SPY', allCash: true }; }), { data, split: 'test' }), bt.LookAheadError);
});

test('look-ahead: the context is frozen and exposes no price arrays', () => {
  bt.run(strat(ctx => {
    if (ctx.runDay !== 1) return;
    assert.ok(Object.isFrozen(ctx));
    assert.ok(Object.isFrozen(ctx.portfolio) && Object.isFrozen(ctx.portfolio.positions) && Object.isFrozen(ctx.universe));
    assert.throws(() => { 'use strict'; ctx.index = ctx.index + 1; });
    for (const k of Object.keys(ctx)) {
      const v = ctx[k];
      assert.ok(!ArrayBuffer.isView(v), k + ' is a typed array');
      if (Array.isArray(v)) assert.ok(v.every(x => typeof x !== 'number'), k + ' is an array of numbers');
    }
    assert.strictEqual(ctx.data, undefined); assert.strictEqual(ctx.sym, undefined); assert.strictEqual(ctx.dates, undefined);
    // the universe only lists stocks that have a price today
    assert.ok(ctx.universe.every(t => ctx.close(t) != null));
  }), { data, from: '2024-01-02', to: '2024-01-10' });
});

test('look-ahead: decisions do not change when the future is deleted (current.js and an indicator probe)', () => {
  // Run on the full data and on the data cut right after day `cut`: everything decided up to `cut` must be identical.
  const probe = strat(ctx => {
    const t = ctx.universe[ctx.index % ctx.universe.length], u = ctx.universe[(ctx.index * 7) % ctx.universe.length];
    const vals = [ctx.close(t), ctx.open(t), ctx.low(t), ctx.sma(t, 50), ctx.sma(t, 200, 3), ctx.highestClose(t, 252), ctx.lowestClose(t, 20), ctx.lowestLow(t, 10),
      ctx.rsi(t, 2), ctx.rsi(u, 14), ctx.vol(t, 20), ctx.ret(t, 10), ctx.dropFromHigh(u, 7), ctx.drawdown(u), ctx.capEst(t), ctx.capPercentile(u),
      ctx.industryMedian(t, 'ret', 5), ctx.industryMedian(u, 'dropFromHigh', 7), ctx.regime(), ctx.safe(t, { mode: 'est' }), ctx.universe.length];
    return { type: 'alert', t, msg: JSON.stringify(vals) };
  }, 'probe');
  for (const cut of ['2020-03-16', '2022-06-16']) {
    const ci = idx(cut), cutData = bt.truncateData(data, ci);
    assert.strictEqual(cutData.dates[cutData.n - 1], cut);
    const from = D[ci - 250], to = D[Math.min(data.n - 1, ci + 120)];
    for (const [s, params] of [[probe, {}], ['current', { sellGain: 15 }], ['current', { safety: 'est', sellPeak: true }]]) {
      const full = bt.run(s, { data, from, to, params }), part = bt.run(s, { data: cutData, from, to: cut, params });
      const upto = list => JSON.stringify(list.filter(x => x.date <= cut));
      assert.ok(part.signals.length + part.alerts.length > 0, 'nothing decided');
      assert.strictEqual(upto(part.signals), upto(full.signals), 'orders differ before ' + cut);
      assert.strictEqual(upto(part.alerts), upto(full.alerts), 'alerts/probe values differ before ' + cut);
      assert.strictEqual(upto(part.fills), upto(full.fills), 'fills differ before ' + cut);
      assert.deepStrictEqual(part.equity, full.equity.slice(0, part.equity.length));
    }
  }
});

test('look-ahead: cached indicators equal a direct computation from past closes only', () => {
  const k = bt._ind, c = data.sym.MSFT.c, j = idx('2023-05-15');
  const past = c.subarray(0, j + 1);
  let mx = -Infinity, mn = Infinity, s = 0; for (let q = j - 19; q <= j; q++) { mx = Math.max(mx, c[q]); mn = Math.min(mn, c[q]); s += c[q]; }
  near(k.rollExt(c, 20, true)[j], mx); near(k.rollExt(c, 20, false)[j], mn); near(k.smaOf(c, 20)[j], s / 20);
  near(k.rsiOf(c, 14)[j], k.rsiOf(past, 14)[j]); near(k.volOf(c, 20)[j], k.volOf(past, 20)[j]);
});

// ======================================================================= fills, costs, cash
test('fills happen at the NEXT open (fill=open) and next close (fill=close)', () => {
  const d = synth({ AAA: { o: [10, 11, 12, 13, 14, 15], c: [10.5, 11.5, 12.5, 13.5, 14.5, 15.5] } });
  const plan = { 1: { type: 'buy', t: 'AAA', credits: 100 }, 3: { type: 'sell', t: 'AAA', all: true } }; // decided at closes of days 1 and 3
  let r = bt.run(script(plan), { data: d, costs: 0 });
  assert.strictEqual(r.startDate, d.dates[0]); // first decision at the first close
  assert.deepStrictEqual(r.fills.map(f => [f.date, f.sigDate, f.side, f.ref]), [[d.dates[2], d.dates[1], 'buy', 12], [d.dates[4], d.dates[3], 'sell', 14]]);
  r = bt.run(script(plan), { data: d, costs: 0, fill: 'close' });
  assert.deepStrictEqual(r.fills.map(f => [f.date, f.side, f.ref]), [[d.dates[2], 'buy', 12.5], [d.dates[4], 'sell', 14.5]]);
  r = bt.run(script(plan), { data: d, costs: 0, fill: 'sameclose' });
  assert.deepStrictEqual(r.fills.map(f => [f.date, f.side, f.ref]), [[d.dates[1], 'buy', 11.5], [d.dates[3], 'sell', 13.5]]);
});

test('a synthetic series gives the hand-computed result', () => {
  // $10,000; 1 credit = $10. Day 1 close: buy 100 credits ($1,000) of AAA -> fills at day 2 open $50 = 20 shares.
  // Closes: day2 55, day3 45 -> equity 10,100 then 9,900. Day 3 close: sell all -> day 4 open $60 -> +$200.
  const d = synth({ AAA: { o: [40, 40, 50, 48, 60, 60], c: [40, 40, 55, 45, 62, 63] } });
  const r = bt.run(script({ 1: { type: 'buy', t: 'AAA', credits: 100 }, 3: { type: 'sell', t: 'AAA', all: true } }), { data: d, costs: 0 });
  assert.deepStrictEqual(r.equity, [10000, 10000, 10100, 9900, 10200, 10200]);
  assert.deepStrictEqual(r.cash, [10000, 10000, 9000, 9000, 10200, 10200]);
  near(r.fills[0].shares, 20);
  const m = r.metrics;
  near(m.totalReturn, 0.02); near(m.maxDD, 9900 / 10100 - 1);
  assert.strictEqual(m.roundTrips, 1); near(r.roundTrips[0].ret, 0.2); assert.strictEqual(r.roundTrips[0].days, 2);
  assert.strictEqual(m.fills, 2); assert.strictEqual(m.winRate, 1);
  near(m.exposure, (0 + 0 + 1100 / 10100 + 900 / 9900 + 0 + 0) / 6);
  near(m.cagr, Math.pow(1.02, 365.25 / 7) - 1); // 2020-01-06 .. 2020-01-13 = 7 calendar days
  // the same with 0.1% costs per side: buy at 50.05, sell at 59.94
  const r2 = bt.run(script({ 1: { type: 'buy', t: 'AAA', credits: 100 }, 3: { type: 'sell', t: 'AAA', all: true } }), { data: d, costs: 0.001 });
  const sh = 1000 / 50.05;
  near(r2.fills[0].price, 50.05); near(r2.fills[1].price, 59.94); near(r2.fills[1].dollars, sh * 59.94);
  near(r2.equity[5], 9000 + sh * 59.94);
  near(r2.totalFees, 1000 - sh * 50 + sh * 60 * 0.001);
  near(r2.equity[2], 9000 + sh * 55);
});

test('costs are charged on every side and scale with the rate', () => {
  const d = synth({ AAA: { c: Array(30).fill(100) } });
  const plan = {}; for (let k = 0; k < 28; k += 2) { plan[k] = { type: 'buy', t: 'AAA', credits: 500 }; plan[k + 1] = { type: 'sell', t: 'AAA', all: true }; }
  const end = c => bt.run(script(plan), { data: d, costs: c }).equity.slice(-1)[0];
  assert.strictEqual(end(0), 10000);
  // 14 round trips of a fixed $5,000: each loses 5000 * (1 - (1-c)/(1+c)) (the buy fills c above, the sell c below the price)
  near(end(0.0005), 10000 - 14 * 5000 * (1 - (1 - 0.0005) / (1 + 0.0005)), 1e-12);
  near(end(0.002), 10000 - 14 * 5000 * (1 - (1 - 0.002) / (1 + 0.002)), 1e-12);
  assert.ok(end(0.002) < end(0.0005));
});

test('cash never goes negative; oversized buys are skipped (or partly filled with cash=partial)', () => {
  // A greedy strategy that orders far more than it has, every day, on real data.
  const greedy = strat(ctx => {
    const u = ctx.universe, out = [];
    for (let q = 0; q < 6; q++) out.push({ type: 'buy', t: u[(ctx.index * 13 + q * 31) % u.length], credits: 150 });
    if (ctx.runDay % 3 === 0) for (const t of Object.keys(ctx.portfolio.positions).slice(0, 4)) out.push({ type: 'sell', t, fraction: 0.5 });
    return out;
  });
  for (const cashPolicy of ['skip', 'partial']) for (const fill of ['open', 'close']) {
    const r = bt.run(greedy, { data, split: 'train', cashPolicy, fill });
    assert.ok(Math.min(...r.cash) >= 0, 'negative cash ' + Math.min(...r.cash));
    assert.ok(r.skips.some(s => s.reason === 'not enough cash') || cashPolicy === 'partial');
    for (let k = 0; k < r.equity.length; k++) near(r.equity[k], r.cash[k] + r.invested[k] + r.parked[k], 1e-9);
    // cash rebuilt from the fills alone
    let cash = 10000; for (const f of r.fills) cash += f.side === 'buy' ? -f.dollars : f.dollars;
    near(cash, r.cash[r.cash.length - 1], 1e-9);
  }
});

// ======================================================================= SPY benchmark
test('SPY buy-and-hold matches SPY\'s own adjusted return on the same dates', () => {
  // Read SPY straight from the file (independently of loadData).
  const h = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, 'history.json.gz'))));
  const spy = h.t.SPY, at = d => h.dates.indexOf(d);
  for (const split of ['train', 'test', 'full']) {
    const sp = bt.SPLITS[split], S = at(sp.from), E = at(sp.to);
    for (const costs of [0, 0.0005]) {
      const r = bt.run('spy', { data, split, costs });
      assert.strictEqual(r.from, sp.from); assert.strictEqual(r.to, sp.to); assert.strictEqual(r.startDate, h.dates[S - 1]);
      assert.strictEqual(r.fills.length, 1); assert.strictEqual(r.fills[0].date, sp.from); assert.strictEqual(r.fills[0].ref, spy.o[S]);
      near(r.metrics.totalReturn, spy.c[E] / spy.o[S] / (1 + costs) - 1, 1e-12);
      // from the first full day on, the equity moves exactly like SPY's adjusted close
      for (let k = 2; k < r.equity.length; k++) near(r.equity[k] / r.equity[k - 1], spy.c[S - 1 + k] / spy.c[S - 2 + k], 1e-12);
      // the benchmark line is SPY's close-to-close return over the split's days
      near(r.benchmark.totalReturn, spy.c[E] / spy.c[S - 1] - 1, 1e-12);
    }
  }
  // fill=close stress: bought at the first day's close
  const r = bt.run('spy', { data, split: 'test', costs: 0, fill: 'close' });
  near(r.metrics.totalReturn, spy.c[at('2026-11-27')] / spy.c[at('2022-01-03')] - 1, 1e-12);
  assert.strictEqual(data.dates[data.n - 1], h.dates[h.dates.length - 2]); // today's incomplete day is dropped
});

test('park=SPY: idle cash goes to SPY and is sold to pay for buys', () => {
  const nothing = strat(() => null);
  const r = bt.run(nothing, { data, split: 'test', park: 'SPY' }), s = bt.run('spy', { data, split: 'test' });
  near(r.equity[r.equity.length - 1], s.equity[s.equity.length - 1], 1e-12);
  const d = synth({ AAA: { c: Array(8).fill(10) } });
  const p = bt.run(script({ 2: { type: 'buy', t: 'AAA', credits: 300 }, 4: { type: 'sell', t: 'AAA', all: true } }), { data: d, park: 'SPY', costs: 0 });
  assert.deepStrictEqual(p.fills.map(f => [f.date === d.dates[1] ? 1 : f.date === d.dates[3] ? 3 : f.date === d.dates[5] ? 5 : -1, f.side, f.t, Math.round(f.dollars)]),
    [[1, 'buy', 'SPY', 10000], [3, 'sell', 'SPY', 3000], [3, 'buy', 'AAA', 3000], [5, 'sell', 'AAA', 3000], [5, 'buy', 'SPY', 3000]]);
  assert.throws(() => bt.run(script({ 1: { type: 'buy', t: 'SPY', credits: 5 } }), { data: d, park: 'SPY' }), /park/);
});

test('a held stock with no prices for 10 days is sold at its last price', () => {
  const c = [10, 10, 10, 12].concat(Array(12).fill(null));
  const d = synth({ AAA: { c }, BBB: { c: Array(16).fill(5) } });
  const r = bt.run(script({ 1: { type: 'buy', t: 'AAA', credits: 100 } }), { data: d, costs: 0 });
  const last = r.fills[r.fills.length - 1];
  assert.strictEqual(last.kind, 'delist'); assert.strictEqual(last.date, d.dates[13]); assert.strictEqual(last.ref, 12);
  near(r.equity[r.equity.length - 1], 10000 + 100 * 10 * 0.2);
});

// ======================================================================= metrics
test('metrics: CAGR, drawdown, per-year table, trades per week', () => {
  const c = bt.curveStats(['2020-12-30', '2020-12-31', '2021-06-30', '2021-12-31', '2022-03-01'], [100, 110, 88, 132, 66]);
  near(c.totalReturn, -0.34); near(c.maxDD, -0.5); assert.strictEqual(c.ddPeak, '2021-12-31'); assert.strictEqual(c.ddTrough, '2022-03-01');
  assert.deepStrictEqual(c.byYear.map(y => [y.year, +y.ret.toFixed(6)]), [['2020', 0.1], ['2021', 0.2], ['2022', -0.5]]);
  near(c.cagr, Math.pow(0.66, 365.25 / 426) - 1);
  near(c.worstYear, -0.5);
  const d = synth({ AAA: { c: Array(15).fill(10) } }); // 3 weeks
  const r = bt.run(script({ 0: [{ type: 'buy', t: 'AAA', credits: 1 }, { type: 'buy', t: 'AAA', credits: 1 }], 1: { type: 'buy', t: 'AAA', credits: 1 }, 7: { type: 'sell', t: 'AAA', all: true } }), { data: d });
  assert.strictEqual(r.metrics.fills, 4); assert.strictEqual(r.metrics.busiestWeek, 3); near(r.metrics.tradesPerWeek, 4 / 3);
});

// ======================================================================= the reference strategy
test('current.js: ladder rules on synthetic prices (same cases as tests/engine.test.js)', () => {
  const pre = Array(40).fill(100);
  const runPath = (pr, spy) => {
    pr = pr.concat([pr[pr.length - 1]]); if (spy) spy = spy.concat([spy[spy.length - 1]]); // a quiet extra day: the last day's orders are only reported, not filled
    const c = pre.concat(pr);
    const d = synth({ A: { c }, B: { c: c.map(v => v * 2) } }, { sectors: { A: 'X', B: 'Y' } });
    if (spy) { d.sym.SPY.c.set(spy.concat ? pre.concat(spy) : spy); }
    const r = bt.run('current', { data: d, costs: 0, fill: 'sameclose', params: { safety: 'off' }, universe: ['A'] });
    return { credits: r.fills.filter(f => f.t === 'A' && f.side === 'buy').map(f => Math.round(f.dollars / 10)), alerts: r.alerts.map(a => a.t), r };
  };
  let x = runPath([100, 100, 90, 85.5, 81.2, 77.1, 73.2, 70]);
  assert.deepStrictEqual(x.credits, [5, 8, 8, 8, 8]); assert.deepStrictEqual(x.alerts, ['A']);
  x = runPath([100, 100, 90, 95, 110, 120, 200, 180]);
  assert.deepStrictEqual(x.credits, [5]);
  x = runPath([100, 100, 90, 85.5, 81.2, 90, 95, 81, 76.9, 73]);
  assert.deepStrictEqual(x.credits, [5, 8, 8, 10, 15, 15]); assert.deepStrictEqual(x.alerts, ['A']);
  x = runPath([100, 100, 90, 85.5, 81.2, 83, 81.1, 84, 81]);
  assert.deepStrictEqual(x.credits, [5, 8, 8]);
  x = runPath([100, 100, 90, 90], [100, 100, 96, 96]); // market fell too
  assert.deepStrictEqual(x.credits, []);
  // next-open fills: the order from the 90 close fills at the next open
  const c = pre.concat([100, 100, 90, 92, 93]), d = synth({ A: { c, o: c.map((v, k) => v + 0.5) } });
  const r = bt.run('current', { data: d, costs: 0, params: { safety: 'off' }, universe: ['A'] });
  assert.deepStrictEqual(r.fills.map(f => [f.date, f.ref]), [[d.dates[43], 92.5]]);
});

test('current.js makes the same trades as engine.js on the same closes (sameclose fills, no costs)', () => {
  // The live engine buys at the price it sees; with fill=sameclose and zero costs the backtester must agree trade for trade.
  const i0 = idx('2018-03-01'), iE = idx('2020-12-31');
  const uni = data.members.filter(t => { const c = data.sym[t].c; for (let i = 0; i <= iE + 1; i++) if (c[i] !== c[i]) return false; return true; });
  assert.ok(uni.length > 400, 'universe ' + uni.length);
  const cfg = Object.assign({}, JSON.parse(fs.readFileSync(path.join(__dirname, 'legacy-config.json'), 'utf8')), { startDate: D[i0], startCash: { mega: 10000, gen: 0 }, credit: 10, sell: { gain: 15 } });
  const c = { SPY: Array.from(data.sym.SPY.c.subarray(0, iE + 1)) };
  for (const t of uni) c[t] = Array.from(data.sym[t].c.subarray(0, iE + 1));
  const er = engine.run({ dates: D.slice(0, iE + 1), c }, { s: data.infoRaw }, cfg, [], {}, {});
  const r = bt.run('current', { data, from: D[i0 + 1], to: D[iE + 1], costs: 0, fill: 'sameclose', universe: uni, params: { sellGain: 15 } });
  assert.strictEqual(r.startDate, D[i0]);
  // Within one day the backtester fills sells before buys while the engine goes ticker by ticker: compare each day's set.
  const mine = r.fills.filter(f => f.date <= D[iE]).map(f => [f.date, f.t, f.side, f.side === 'buy' ? Math.round(f.dollars) : 0].join(' ')).sort();
  const theirs = er.P.mega.log.filter(l => l.type === 'buy' || l.type === 'sell').map(l => [l.day, l.t, l.type, l.type === 'buy' ? l.amount : 0].join(' ')).sort();
  assert.ok(theirs.length > 500, 'engine made ' + theirs.length + ' trades');
  assert.ok(er.P.mega.log.some(l => l.type === 'skip'), 'the window should include days when the cash ran out');
  assert.deepStrictEqual(mine, theirs);
  near(r.equity[iE - i0], er.value('mega'), 1e-9);
  assert.deepStrictEqual(r.alerts.filter(a => a.date <= D[iE]).map(a => [a.date, a.t]), er.alerts.map(a => [a.day, a.t]));
});

test('speed: one config over 10 years x 500 stocks takes a few seconds', () => {
  const t0 = Date.now(); bt.run('current', { data, split: 'full', params: { sellGain: 15 } });
  const ms = Date.now() - t0; console.log('  current.js FULL run: ' + ms + 'ms');
  assert.ok(ms < 5000);
});

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
