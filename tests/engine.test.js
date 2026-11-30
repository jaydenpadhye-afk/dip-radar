/* Checks for engine.js (Pullback Bounce) on small synthetic price series. Run: node tests/engine.test.js
   Exact-match checks against the research backtester on real prices are in tests/parity.test.js. */
'use strict';
const E = require('../engine.js');

let pass = 0, fail = 0;
function eq(name, a, b) {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (ok) pass++; else fail++;
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '\n   got      ' + JSON.stringify(a) + '\n   expected ' + JSON.stringify(b)));
}
const near = (name, a, b, tol) => eq(name + ' (' + a + ' ~ ' + b + ')', Math.abs(a - b) <= (tol || 1e-9) * Math.max(1, Math.abs(b)), true);

// Weekdays from 2025-01-06 (holidays do not matter to the replay; it uses the saved dates).
function weekdays(n) {
  const out = []; let d = Date.parse('2025-01-06T12:00:00Z');
  while (out.length < n) { const wd = new Date(d).getUTCDay(); if (wd && wd !== 6) out.push(new Date(d).toISOString().slice(0, 10)); d += 864e5; }
  return out;
}
const W = 210; // warm-up days (more than the 200-day average needs)
const rise = (n, a, b) => Array.from({ length: n }, (_, k) => +(a + (b - a) * k / (n - 1)).toFixed(4));
// A stock that rose steadily from 50 to 100 over the warm-up (200-day average about 76), then `tail` closes.
const stock = tail => rise(W, 50, 100).concat(tail);
// prices from { T: closes } (+ optional opens { T: opens }); SPY flat at 400 unless given.
function mk(c, o) {
  const n = Object.values(c)[0].length, dates = weekdays(n);
  const C = Object.assign({ SPY: Array(n).fill(400) }, c), O = {};
  for (const t in C) O[t] = (o && o[t]) || C[t].slice();
  return { dates, c: C, o: O };
}
const cfgAt = (p, k, extra) => Object.assign({ startDate: p.dates[k], credit: 10, startCash: 10000, costs: 0 }, extra || {});
const trades = R => R.log.map(l => [l.day, l.type, l.t, l.type === 'buy' ? l.credits : l.type === 'sell' ? l.kind : l.why.split(',')[0]]);
const ords = R => R.orders.map(o => o.type === 'buy' ? 'Buy ' + o.credits + ' ' + o.t : 'Sell ' + o.t + ' ' + o.kind);
const flat = (n, v) => Array(n).fill(v);

// ---------------------------------------------------------------- buy signal and next-open fill
{
  let p = mk({ A: stock([94]) });              // 6% below the 5-day high of 100, far above the 200-day average
  let R = E.run(p, cfgAt(p, W), null);
  eq('started on the start date', [R.started, R.last, R.start], [true, p.dates[W], p.dates[W]]);
  eq('buy order at the close: slot = $10,000 / 10 = 100 credits', ords(R), ['Buy 100 A']);
  near('buy order: % below the 5-day high', R.orders[0].drop, -6);
  eq('buy order why', R.orders[0].why, '6.0% below its 5-day high, above its 200-day average');
  eq('no fills yet', R.log.length, 0);
  p = mk({ A: stock([94, 96]) }, { A: stock([94, 95]) });
  R = E.run(p, cfgAt(p, W), null);
  eq('filled at the next open', trades(R), [[p.dates[W + 1], 'buy', 'A', 100]]);
  eq('fill price = the open, decided the day before', [R.log[0].price, R.log[0].decided], [95, p.dates[W]]);
  near('shares = $1,000 / open', R.pos.A.sh, 1000 / 95);
  near('cash after the buy', R.cash, 9000);
  near('value at the close', R.valueClose, 9000 + 1000 / 95 * 96);
  eq('position: held 0 days, 20 left, target +5%', [R.pos.A.held, R.pos.A.left, +R.pos.A.target.toFixed(4)], [0, 20, 99.75]);
  eq('curve from the start day', R.curve.map(c => c.day), [p.dates[W], p.dates[W + 1]]);
  eq('curve: SPY line starts at the start cash', R.curve.map(c => c.spy), [10000, 10000]);
  const R0 = E.run(p, cfgAt(p, W + 2), null);
  eq('not started before the start date', [R0.started, R0.last, R0.orders.length, R0.log.length, R0.value], [false, null, 0, 0, 10000]);
  eq('same answer every time', JSON.stringify(E.run(p, cfgAt(p, W), null)), JSON.stringify(E.run(p, cfgAt(p, W), null)));
}

// ---------------------------------------------------------------- +5% bounce sell
{
  const c = stock([94, 96, 99.7, 99.75, 101]), o = stock([94, 95, 97, 99, 102]);
  const p = mk({ A: c }, { A: o });
  const R = E.run(p, cfgAt(p, W), null);
  eq('99.7 < 95 x 1.05: no sell; 99.75 >= 99.75: sell at the next open', trades(R), [[p.dates[W + 1], 'buy', 'A', 100], [p.dates[W + 4], 'sell', 'A', 'bounce']]);
  const s = R.log[1];
  near('sell amount = shares x open', s.amount, 1000 / 95 * 102);
  near('sell gain %', s.gain, (102 / 95 - 1) * 100);
  eq('sell decided at the bounce close', s.decided, p.dates[W + 3]);
  eq('sell why = the reason at the decision close (gain = what the sale made)', [s.why, +s.gain.toFixed(2)], ['Up 5.0% from the average price paid', 7.37]);
  eq('closed trade stats', [R.stats.trades, R.stats.wins], [1, 1]);
}

// ---------------------------------------------------------------- 20-day time sell, exact day count
{
  const tail = [94].concat(flat(22, 96)), p = mk({ A: stock(tail) });
  p.o.A[W + 1] = 95;
  let q = { dates: p.dates.slice(0, W + 21), c: { SPY: p.c.SPY.slice(0, W + 21), A: p.c.A.slice(0, W + 21) }, o: { SPY: p.o.SPY.slice(0, W + 21), A: p.o.A.slice(0, W + 21) } };
  let R = E.run(q, cfgAt(q, W), null);
  eq('19 trading days after the fill: no sell yet', [R.pos.A.held, R.pos.A.left, ords(R)], [19, 1, []]);
  q = { dates: p.dates.slice(0, W + 22), c: { SPY: p.c.SPY.slice(0, W + 22), A: p.c.A.slice(0, W + 22) }, o: { SPY: p.o.SPY.slice(0, W + 22), A: p.o.A.slice(0, W + 22) } };
  R = E.run(q, cfgAt(q, W), null);
  eq('20 trading days after the fill (fill day = 0): sell order', [R.pos.A.held, ords(R)], [20, ['Sell A time']]);
  eq('time sell why', R.orders[0].why, 'Held 20 trading days (+1.1%)');
  R = E.run(p, cfgAt(p, W), null);
  eq('time sale fills at the next open', trades(R).slice(-1), [[p.dates[W + 22], 'sell', 'A', 'time']]);
}

// ---------------------------------------------------------------- at most 3 new buys a day, ranked by the 5-day fall
{
  // Five stocks drop on the same day; their 5-day returns differ (the drop is the same 6% from a 100 high).
  const c = {}, day5 = { A: 97, B: 99, C: 95, D: 100, E: 98 };
  for (const t in day5) { c[t] = stock([94]); c[t][W - 5] = day5[t]; }
  const p = mk(c), R = E.run(p, cfgAt(p, W), null);
  eq('max 3 new buys, biggest 5-day fall first', ords(R), ['Buy 100 D', 'Buy 100 B', 'Buy 100 E']);
  near('ret5 of the first pick', R.orders[0].ret5, (94 / 100 - 1) * 100);
  // Ties in the 5-day return: symbol A-Z.
  const c2 = { ZZ: stock([94]), MM: stock([94]), AA: stock([94]) }, p2 = mk(c2), R2 = E.run(p2, cfgAt(p2, W, { rules: { maxNew: 2 } }), null);
  eq('ties by symbol A-Z', ords(R2), ['Buy 100 AA', 'Buy 100 MM']);
}

// ---------------------------------------------------------------- 10 slots
{
  const c = {}; for (let k = 0; k < 12; k++) c['S' + String(k).padStart(2, '0')] = stock([94]);
  const p = mk(c), R = E.run(p, cfgAt(p, W, { rules: { maxNew: 12 } }), null);
  eq('never more than 10 stocks held (12 candidates)', R.orders.length, 10);
  eq('the 10th buy is limited to 98.5% of the money left', R.orders.map(o => o.credits), [100, 100, 100, 100, 100, 100, 100, 100, 100, 98]);
  // Already holding 9: only one more.
  const c3 = {}; for (let k = 0; k < 12; k++) c3['S' + String(k).padStart(2, '0')] = stock(k < 9 ? [94, 95, 95, 95] : [100, 100, 100, 94]);
  const p3 = mk(c3), R3 = E.run(p3, cfgAt(p3, W, { rules: { maxNew: 12 } }), null);
  eq('holding 9: one more buy', [Object.keys(R3.pos).length, R3.orders.length], [9, 1]);
}

// ---------------------------------------------------------------- minFill: a buy under half a slot stops buying for the day
{
  // slots 4: three buys of 250 credits fill at an open of 40 (closes 94), so the next close values them 2.35x.
  // Then slot = (2500 + 7500 x 94/40) / 4 = 5031 and 98.5% of the $2,500 cash = 2462 < half a slot: no buy.
  const c = { A: stock([94, 94, 94]), B: stock([94, 94, 94]), C: stock([94, 94, 94]), D: stock([100, 100, 94]) };
  const o = { A: stock([94, 40, 94]), B: stock([94, 40, 94]), C: stock([94, 40, 94]) };
  const rules = { slots: 4, exitGain: 1000 };
  const p = mk(c, o), R = E.run(p, cfgAt(p, W, { rules }), null);
  eq('three buys of 250 credits filled', R.log.map(l => l.type + ' ' + l.t + ' ' + l.credits), ['buy A 250', 'buy B 250', 'buy C 250']);
  eq('D qualifies but the money left is under half a slot: no order', [R.look('D').drop < -5, ords(R)], [true, []]);
  const o2 = { A: stock([94, 94, 94]), B: stock([94, 94, 94]), C: stock([94, 94, 94]) };
  const p2 = mk(c, o2), R2 = E.run(p2, cfgAt(p2, W, { rules }), null);
  eq('same with normal opens: D is bought with 98.5% of the cash', ords(R2), ['Buy 246 D']);
}

// ---------------------------------------------------------------- cash check at the fill
{
  // slots 2: A bought for $5,000, bounces, and D qualifies the same day. The buy is sized on A's close, but A
  // opens at 2 the next morning, so there is not enough cash and the buy is skipped.
  const c = { A: stock([94, 100, 106, 106]), D: stock([100, 100, 94, 94]) };
  const o = { A: stock([94, 100, 106, 2]) };
  const p = mk(c, o), R = E.run(p, cfgAt(p, W, { rules: { slots: 2 } }), null);
  eq('sell fills, buy skipped for cash', trades(R), [[p.dates[W + 1], 'buy', 'A', 500], [p.dates[W + 3], 'sell', 'A', 'bounce'], [p.dates[W + 3], 'skip', 'D', 'Not enough practice cash at the open']]);
  eq('skip keeps credits and amount', [R.log[2].credits, R.log[2].amount], [515, 5150]);
}

// ---------------------------------------------------------------- unconfirmed split guard
{
  // A is held 20+ days, then its close halves (looks like a 2-for-1 split): no decision that day.
  const tail = [94].concat(flat(20, 96), [48]), p = mk({ A: stock(tail) });
  const R = E.run(p, cfgAt(p, W), null);
  eq('held stock: no sell on a split-like close (time sale due today)', [R.pos.A.held, ords(R), R.guards.map(g => g.t)], [20, [], ['A']]);
  // B: a -33.3% close (like a 3-for-2 split) that would otherwise be a buy (still above its 200-day average).
  const b = rise(W, 20, 100).concat([66.67]), q = mk({ B: b });
  eq('not held: no buy on a split-like close', ords(E.run(q, cfgAt(q, W), null)), []);
  eq('guard off (test switch): it would be a buy', ords(E.run(q, cfgAt(q, W), null, { splitGuard: false })), ['Buy 100 B']);
  eq('splitRatio', [E.splitRatio(100, 50), E.splitRatio(100, 66.67), E.splitRatio(100, 90), E.splitRatio(100, 300)], [0.5, 1 / 1.5, null, 3]);
}

// ---------------------------------------------------------------- unconfirmed split of a held stock: value and later days
{
  // A is bought at the open after its 94 close (open 95), then an unconfirmed 1-for-10 move (96 to 960).
  const tail = [94, 96, 960, 962, 963], p = mk({ A: stock(tail), B: stock([100, 100, 100, 100, 94]) }, { A: stock([94, 95, 900, 961, 962]) });
  const R = E.run(p, cfgAt(p, W), null);
  near('the split-like close is not used for the account value', R.valueClose, 9000 + 1000 / 95 * 96);
  eq('no "Sell all" on the days after an unconfirmed split-like move', [ords(R).filter(o => /Sell/.test(o)), R.log.filter(l => l.type === 'sell').length], [[], 0]);
  eq('the buy on that day is sized from the trusted value (100 credits)', ords(R), ['Buy 100 B']);
  // The same move confirmed at the close it happened: no guard, the position continues.
  const q = JSON.parse(JSON.stringify(p)); q.splits = { A: [{ day: q.dates[W + 2], ratio: 10, rec: q.dates[W + 2] }] };
  eq('split confirmed the same evening: no guard', E.run(q, cfgAt(q, W), null).guards.length, 0);
}

// ---------------------------------------------------------------- a split confirmed a day late does not change the past
{
  // A is held, rises, then splits 2-for-1 on day W+3 (a raw 98 close after 97 would be a +5% bounce in post-split terms).
  const raw = stock([94, 96, 97, 51, 51.5]), rawO = stock([94, 95, 96.5, 50, 51]);
  const p = mk({ A: raw }, { A: rawO });
  const before = JSON.parse(JSON.stringify(p)); before.dates = before.dates.slice(0, W + 4); for (const k of ['c', 'o']) for (const t in before[k]) before[k][t] = before[k][t].slice(0, W + 4);
  const R0 = E.run(before, cfgAt(before, W), null);
  eq('split day, not confirmed yet: no decision for A', [ords(R0), !!R0.pos.A], [[], true]);
  p.splits = { A: [{ day: p.dates[W + 3], ratio: 0.5, rec: p.dates[W + 4] }] };
  const R1 = E.run(p, cfgAt(p, W), null);
  eq('confirmed a day later: the split day still made no decision', R1.log.filter(l => l.decided === p.dates[W + 3]).length, 0);
  eq('the rules act at the next close instead', ords(R1), ['Sell A bounce']);
  const p2 = JSON.parse(JSON.stringify(p)); delete p2.splits.A[0].rec;
  eq('without rec (old records) the split day decides as if confirmed', E.run(p2, cfgAt(p2, W), null).log.some(l => l.decided === p.dates[W + 3] && l.type === 'sell'), true);
}

// ---------------------------------------------------------------- a sale that fills at the open of a split day
{
  // A is bought at 95; its 100.5 close is a bounce sell; the next day is a 2-for-1 split (open 50.4), not confirmed
  // that evening. The sale is booked at the pre-split price, the same as once the split is confirmed (late or not).
  const sells = R => R.log.filter(l => l.type === 'sell').map(l => [l.day, Math.round(l.amount * 100) / 100]);
  const p = mk({ A: stock([94, 95, 100.5, 50.4, 50.5]) });
  const R0 = E.run(p, cfgAt(p, W), null);
  eq('split-day sale, unconfirmed: booked at the pre-split price', sells(R0), [[p.dates[W + 3], Math.round(1000 / 95 * 100.8 * 100) / 100]]);
  const late = JSON.parse(JSON.stringify(p)); late.splits = { A: [{ day: p.dates[W + 3], ratio: 0.5, rec: p.dates[W + 4] }] };
  const same = JSON.parse(JSON.stringify(p)); same.splits = { A: [{ day: p.dates[W + 3], ratio: 0.5 }] };
  eq('split-day sale: the same amount once the split is confirmed (late or the same evening)', [sells(E.run(late, cfgAt(p, W), null)), sells(E.run(same, cfgAt(p, W), null))], [sells(R0), sells(R0)]);
  const rv = mk({ A: stock([94, 95, 100.5, 1005, 1006]) });
  eq('split-day sale, 1-for-10 reverse split: no +958% sale', E.run(rv, cfgAt(rv, W), null).log.filter(l => l.type === 'sell').map(l => Math.round(l.gain)), [6]);
}

// ---------------------------------------------------------------- look before the start
{
  const p = mk({ A: stock([94]) });
  const R = E.run(p, cfgAt(p, W, { startDate: '2099-01-02' }), null);
  eq('look before the start: no "not picked"', R.look('A').why, 'Meets the buy rule at the last close. Dip Radar makes its first picks at the close on 2099-01-02.');
}

// ---------------------------------------------------------------- confirmed split scaling (closes and opens)
{
  // A is bought at an open of 95, then splits 2-for-1: raw prices halve from the split day on.
  const raw = stock([94, 96, 97, 48.5, 49]), rawO = stock([94, 95, 96.5, 48.4, 48.8]);
  const p = mk({ A: raw }, { A: rawO });
  p.splits = { A: [{ day: p.dates[W + 3], ratio: 0.5 }] };
  const R = E.run(p, cfgAt(p, W), null);
  eq('confirmed split: no guard, no sale, position continues', [R.guards.length, trades(R)], [0, [[p.dates[W + 1], 'buy', 'A', 100]]]);
  near('buy price scaled by the split ratio', R.log[0].price, 47.5);
  near('shares in post-split terms', R.pos.A.sh, 1000 / 47.5);
  near('value continuous across the split', R.valueClose, 9000 + 1000 / 47.5 * 49);
  near('avg price in post-split terms', R.pos.A.avg, 47.5);
}

// ---------------------------------------------------------------- missing opens
{
  // No open on the fill day: the order fills at that day's close.
  const p = mk({ A: stock([94, 96]) }); p.o.A[W + 1] = null;
  let R = E.run(p, cfgAt(p, W), null);
  eq('no open: fills at the close of the fill day', [R.log[0].type, R.log[0].price], ['buy', 96]);
  // No price at all on the fill day: the buy is dropped (logged) and the rules decide again at the next close.
  const q = mk({ A: stock([94, null, 95]) });
  R = E.run(q, cfgAt(q, W), null);
  eq('no price at all: buy logged as a skip', trades(R), [[q.dates[W + 1], 'skip', 'A', 'No price at the open']]);
  eq('decided again at the next close', ords(R), ['Buy 100 A']);
}

// ---------------------------------------------------------------- gaps in the data
{
  const c = stock([94]);
  for (const k of [20, 40, 60, 80, 100, 120, 140, 160, 180]) c[k] = null; // 9 missing closes in the 200-day window
  c[W - 3] = null;                                                         // + 1 in the 5-day window = 190 of 200
  let p = mk({ A: c });
  eq('gaps: 190 of 200 closes and 4 of 5 are enough', ords(E.run(p, cfgAt(p, W), null)), ['Buy 100 A']);
  const c2 = c.slice(); c2[30] = null; // 11 missing in the window
  p = mk({ A: c2 });
  eq('gaps: 189 of 200 closes is not enough', ords(E.run(p, cfgAt(p, W), null)), []);
  const c3 = stock([94]); c3[W - 2] = null; c3[W - 4] = null;
  p = mk({ A: c3 });
  eq('gaps: 3 of 5 closes is not enough', ords(E.run(p, cfgAt(p, W), null)), []);
  // A new listing with 195 closes in the window is not bought (needs a full window, like the backtest).
  const c4 = stock([94]); for (let k = 0; k < 16; k++) c4[k] = null;
  p = mk({ A: c4 });
  eq('new listing: needs history from the start of the 200-day window', ords(E.run(p, cfgAt(p, W), null)), []);
  // 5-day return falls back to the last close before a gap.
  const c5 = stock([94]); c5[W - 5] = null; c5[W - 6] = 90;
  p = mk({ A: c5 });
  near('ret5 uses the last close at or before 5 days ago', E.run(p, cfgAt(p, W), null).orders[0].ret5, (94 / 90 - 1) * 100);
}

// ---------------------------------------------------------------- a stock that stops trading
{
  const tail = [94, 96, 97].concat(flat(12, null)), p = mk({ A: stock(tail) });
  const R = E.run(p, cfgAt(p, W), null);
  const s = R.log.find(l => l.type === 'sell');
  eq('no close for 10 trading days: sold at its last price on the 10th day', [s && s.day, s && s.kind, s && s.price], [p.dates[W + 12], 'gone', 97]);
  eq('gone why', s.why, 'No price for 10 trading days, sold at its last price');
}

// ---------------------------------------------------------------- live data: fills at today's open
{
  const c = { A: stock([94, 96, 100]), B: stock([100, 100, 94]), C: stock([100, 100, 93]) };
  const p = mk(c, { A: stock([94, 95, 100]) });
  let R = E.run(p, cfgAt(p, W), null);
  eq('orders at the close: sell A (bounce), buy C and B', ords(R), ['Sell A bounce', 'Buy 100 C', 'Buy 100 B']);
  const next = E.nextOpenDay(R.last);
  eq('fill day', R.fillDay, next);
  const live = { day: next, tm: '10:15', checked: next + 'T14:15:00Z', p: { SPY: 401, A: 103, C: 95.5 }, o: { SPY: 400, A: 102, C: 95 } };
  R = E.run(p, cfgAt(p, W), live);
  eq('live: A sold and C bought at today\'s opens; B (no open yet) stays pending', [R.filledToday.map(l => l.type + ' ' + l.t + ' ' + l.price), ords(R)], [['sell A 102', 'buy C 95'], ['Buy 100 B']]);
  eq('live fills are in the log with today\'s date', R.log.slice(-2).map(l => [l.day, l.decided]), [[next, R.last], [next, R.last]]);
  near('value uses live prices', R.value, R.cash + 1000 / 95 * 95.5);
  eq('position bought today: held 0, 20 days left, live price', [R.pos.C.held, R.pos.C.left, R.pos.C.price], [0, 20, 95.5]);
  eq('live flags', [R.live, R.liveDay, R.liveTm], [true, next, '10:15']);
  const old = E.run(p, cfgAt(p, W), Object.assign({}, live, { day: R.last }));
  eq('live data from the last close day is ignored', [old.live, old.filledToday.length, old.orders.length], [false, 0, 3]);
}

// ---------------------------------------------------------------- live data: a sell with no open yet holds the buys
{
  const c = { A: stock([94, 96, 100]), B: stock([100, 100, 94]), C: stock([100, 100, 93]) };
  const p = mk(c, { A: stock([94, 95, 100]) });
  const next = E.nextOpenDay(E.run(p, cfgAt(p, W), null).last);
  let R = E.run(p, cfgAt(p, W), { day: next, tm: '09:35', p: { C: 95 }, o: { C: 95 } });
  eq('live: the sale has no open yet, so no buy fills before it', [R.filledToday.length, ords(R)], [0, ['Sell A bounce', 'Buy 100 C', 'Buy 100 B']]);
  R = E.run(p, cfgAt(p, W), { day: next, tm: '09:35', p: { A: 102, B: 94 }, o: { A: 102, B: 94 } });
  eq('live: buy #1 (C) has no open yet, so buy #2 (B) waits too', [R.filledToday.map(l => l.type + ' ' + l.t), ords(R)], [['sell A'], ['Buy 100 C', 'Buy 100 B']]);
}

// ---------------------------------------------------------------- near and look
{
  const c = { A: stock([97]), B: stock([96]), C: stock([94]), D: stock([99]), L: rise(W, 150, 100).concat([96]) };
  const p = mk(c), R = E.run(p, cfgAt(p, W), null);
  eq('near: not held, above the average, 2-5% below the 5-day high, closest to a buy first', R.near.map(x => x.t), ['B', 'A']);
  near('near drop', R.near[0].drop, -4);
  eq('look: buy order', [R.look('c').signal, R.look('C').held, /buy list/.test(R.look('C').why)], ['buy', false, true]);
  eq('look: not down enough', R.look('D').why, 'Above its 200-day average, but only 1.0% below its 5-day high. A buy needs 5% or more.');
  eq('look: below the average', [R.look('L').signal, /Below its 200-day average/.test(R.look('L').why)], [null, true]);
  eq('look: unknown ticker', R.look('NOPE'), null);
  const keys = Object.keys(R.look('A')).sort();
  eq('look fields', keys, ['above', 'avg', 'close', 'day', 'drop', 'held', 'high', 'ret5', 'signal', 't', 'why']);
}

// ---------------------------------------------------------------- NYSE calendar
eq('Thanksgiving 2026-11-26: Wed -> Fri', E.nextOpenDay('2026-11-25'), '2026-11-27');
eq('Fri 2026-11-27 -> Mon', E.nextOpenDay('2026-11-27'), '2026-11-30');
eq('Good Friday 2027-03-26: Thu -> Mon', E.nextOpenDay('2027-03-25'), '2027-03-29');
eq('Christmas 2027 (Sat) observed Fri Dec 24', E.nextOpenDay('2027-12-23'), '2027-12-27');
eq('Christmas 2022 (Sun) observed Mon Dec 26', E.nextOpenDay('2022-12-23'), '2022-12-27');
eq('July 4 2026 (Sat) observed Fri Jul 3', E.nextOpenDay('2026-07-02'), '2026-07-06');
eq('July 4 2027 (Sun) observed Mon Jul 5', E.nextOpenDay('2027-07-02'), '2027-07-06');
eq('New Year 2028 (Sat) is not moved to Fri Dec 31', E.nextOpenDay('2027-12-30'), '2027-12-31');
eq('New Year 2023 (Sun) observed Mon Jan 2', E.nextOpenDay('2022-12-30'), '2023-01-03');
eq('Juneteenth 2027 (Sat) observed Fri Jun 18', E.nextOpenDay('2027-06-17'), '2027-06-21');
eq('2026 holidays', E.holidays(2026), ['2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25', '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25']);

// ---------------------------------------------------------------- defaults and speed on the real file
eq('default rules', E.DEFAULT_RULES, { trendDays: 200, dropDays: 5, dropMin: 5, rankDays: 5, slots: 10, maxNew: 3, exitGain: 5, maxDays: 20, minFill: 0.5, sellMargin: 0.97, buyMargin: 0.985 });
try {
  const prices = require('../data/prices.json'), cfg = require('../config.json');
  const t0 = Date.now(); const R = E.run(prices, Object.assign({}, cfg, { startDate: prices.dates[prices.dates.length - 60] }), null); const ms = Date.now() - t0;
  console.log('  real data: ' + Object.keys(prices.c).length + ' tickers x ' + prices.dates.length + ' days, 60-day replay in ' + ms + ' ms, ' + R.log.length + ' log entries');
  eq('fast enough for a phone (< 500 ms here)', ms < 500, true);
} catch (e) { console.log('  (real data check skipped: ' + e.message + ')'); }

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
