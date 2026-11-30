/* Dip Radar rules engine: "Pullback Bounce" (one fully automatic practice portfolio).
   Used by the website (to show the portfolio and tonight's orders) and by the GitHub jobs (to send the
   order alert), so both always agree. It replays everything from config.startDate on every call, so the
   same saved prices always give the same history. No dependencies. Exact spec: research/strategies/pullback.js.

   Every trading day, after the close, using that day's CLOSING prices:
   1. SELL ALL of a held stock when its close >= average price paid x 1.05 ("bounce"), else when it has been
      held 20 trading days ("time"; the fill day counts as day 0).
   2. BUY a stock not held and not sold today when its close is above its 200-day average close and at least
      5% below its highest close of the 5 trading days before today. Biggest 5-day fall first (ties A-Z).
      At most 10 stocks held, at most 3 new buys a day. Each buy is one tenth of the account, in $10 credits.
   3. Orders fill at the NEXT trading day's open: sells first, then buys. A buy bigger than the cash then is
      skipped (logged as a skip). A held stock with no close for 10 trading days is sold at its last price.

   Live data differs from the backtest only where data is missing (on complete data it is identical):
   - 200-day average: mean of the saved closes in the 200 trading days ending today; needs 190 of them and
     a first saved close at or before the start of that window (so a new listing needs 200 days, as in the backtest).
   - 5-day high: highest saved close of the 5 trading days before today; needs 4 of them.
   - 5-day return: from the last saved close at or before 5 trading days ago (none: ranked last).
   - A missing open at a fill: the order fills at that day's close instead; with no price at all that day it is
     dropped (logged as a skip) and the rules decide again at that close.
   Stock splits: prices.splits[t] = [{day, ratio, rec}] (confirmed by the evening scan) scale every earlier close
   and open by ratio. A close that moved like an unconfirmed split (splitRatio) blocks every decision for that
   stock (buys and sells) while that move is inside the 5-day-high window, and a held stock keeps its last
   trusted price for the account value meanwhile. A split confirmed late (rec = the close it was recorded at,
   after its day) keeps blocking the days before rec, so the replayed past does not change. A sale that fills at an
   open that moved like an unconfirmed split is booked at that open divided by the split ratio (the pre-split price). */
(function (root) {
  'use strict';
  const DEFAULT_RULES = Object.freeze({ trendDays: 200, dropDays: 5, dropMin: 5, rankDays: 5, slots: 10, maxNew: 3, exitGain: 5, maxDays: 20, minFill: 0.5, sellMargin: 0.97, buyMargin: 0.985 });
  const GONE_DAYS = 10;   // a held stock with no close for this many trading days in a row is sold at its last price
  const NEAR_MAX = -2;    // "closest to a buy": at most this % below the 5-day high (and not yet a buy)
  const NEAR_N = 15;

  // Does a move from `prev` to `now` look like a stock split (e.g. exactly half, a third, or 2/3)?
  // Returns the ratio (now/prev) if so.
  const SPLITS = [2, 3, 4, 5, 6, 8, 10, 15, 20, 25, 30, 40, 50, 1.5];
  function splitRatio(prev, now) {
    if (!(prev > 0) || !(now > 0)) return null;
    const r = now / prev;
    if (r > 0.7 && r < 1.4) return null;
    for (const n of SPLITS) for (const x of [1 / n, n]) if (Math.abs(r / x - 1) < 0.015) return x;
    return null;
  }
  // Last saved close before index i.
  function prevClose(arr, i) {
    if (!arr) return null;
    for (let j = Math.min(i, arr.length) - 1; j >= 0; j--) if (arr[j] != null) return arr[j];
    return null;
  }

  // ---- NYSE calendar (full-day holidays only)
  const pad = n => String(n).padStart(2, '0');
  const ymd = (y, m, d) => y + '-' + pad(m) + '-' + pad(d);
  const utc = (y, m, d) => new Date(Date.UTC(y, m - 1, d));
  const iso = dt => dt.toISOString().slice(0, 10);
  const nthWeekday = (y, m, wd, n) => { const first = utc(y, m, 1).getUTCDay(); return ymd(y, m, 1 + ((wd - first + 7) % 7) + 7 * (n - 1)); };
  const lastWeekday = (y, m, wd) => { const last = new Date(Date.UTC(y, m, 0)); const d = last.getUTCDate() - ((last.getUTCDay() - wd + 7) % 7); return ymd(y, m, d); };
  // Saturday holidays move to Friday, Sunday holidays to Monday (New Year's Day on a Saturday is not moved).
  const observed = (y, m, d, satToFri) => { const wd = utc(y, m, d).getUTCDay(); if (wd === 6) return satToFri ? iso(utc(y, m, d - 1)) : null; if (wd === 0) return iso(utc(y, m, d + 1)); return ymd(y, m, d); };
  function easter(y) { // anonymous Gregorian algorithm
    const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
    const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
    const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
    return utc(y, month, day);
  }
  const holidayCache = {};
  function holidays(y) {
    if (holidayCache[y]) return holidayCache[y];
    const e = easter(y);
    const list = [observed(y, 1, 1, false), nthWeekday(y, 1, 1, 3), nthWeekday(y, 2, 1, 3), iso(new Date(e.getTime() - 2 * 864e5)), lastWeekday(y, 5, 1),
      y >= 2022 ? observed(y, 6, 19, true) : null, observed(y, 7, 4, true), nthWeekday(y, 9, 1, 1), nthWeekday(y, 11, 4, 4), observed(y, 12, 25, true)];
    return (holidayCache[y] = new Set(list.filter(Boolean)));
  }
  function isTradingDay(d) {
    const dt = new Date(d + 'T12:00:00Z'), wd = dt.getUTCDay();
    return wd !== 0 && wd !== 6 && !holidays(+d.slice(0, 4)).has(d);
  }
  function nextOpenDay(d) {
    let t = Date.parse(String(d).slice(0, 10) + 'T12:00:00Z');
    for (let k = 0; k < 15; k++) { t += 864e5; const s = new Date(t).toISOString().slice(0, 10); if (isTradingDay(s)) return s; }
    return null;
  }

  const fmt1 = v => (Math.round(v * 10) / 10).toFixed(1);

  function run(prices, cfg, live, opts) {
    cfg = cfg || {}; opts = opts || {};
    const rules = Object.assign({}, DEFAULT_RULES, cfg.rules || {});
    const credit = +cfg.credit > 0 ? +cfg.credit : 10;
    const startCash = typeof cfg.startCash === 'number' && cfg.startCash > 0 ? cfg.startCash : 10000;
    const costs = +cfg.costs > 0 ? +cfg.costs : 0;
    const guardOn = opts.splitGuard !== false;
    const D = (prices && Array.isArray(prices.dates)) ? prices.dates : [], N = D.length;
    const C0 = (prices && prices.c) || {}, O0 = (prices && prices.o) || {}, SPL = (prices && prices.splits) || {};
    const ok = v => (typeof v === 'number' && v > 0 && isFinite(v)) ? v : null;
    // Split-adjusted closes and opens (null where unknown), same length as dates.
    const scale = t => { const s = (SPL[t] || []).filter(x => x && x.day && x.ratio > 0); if (!s.length) return null; return D.map(d => s.reduce((f, x) => x.day > d ? f * x.ratio : f, 1)); };
    const C = {}, O = {}, firstIdx = {};
    for (const t of Object.keys(C0)) {
      const f = scale(t), a = C0[t] || [], b = O0[t] || [];
      const c = new Array(N), o = new Array(N);
      let first = -1;
      for (let j = 0; j < N; j++) {
        const m = f ? f[j] : 1, cv = ok(a[j]), ov = ok(b[j]);
        c[j] = cv == null ? null : cv * m; o[j] = ov == null ? null : ov * m;
        if (first < 0 && cv != null) first = j;
      }
      C[t] = c; O[t] = o; firstIdx[t] = first;
    }
    const universe = Object.keys(C).filter(t => t !== 'SPY').sort();
    const R_ = rules;

    // ---- indicators at close index i
    const high = (t, i) => { const c = C[t]; let h = null, k = 0; for (let j = Math.max(0, i - R_.dropDays); j < i; j++) if (c[j] != null) { k++; if (h == null || c[j] > h) h = c[j]; } return k >= R_.dropDays - 1 ? h : null; };
    const avg = (t, i) => {
      const c = C[t], from = i - R_.trendDays + 1;
      if (from < 0 || firstIdx[t] < 0 || firstIdx[t] > from) return null;
      let s = 0, k = 0;
      for (let j = from; j <= i; j++) if (c[j] != null) { s += c[j]; k++; }
      return k >= R_.trendDays - 10 ? s / k : null;
    };
    const ret = (t, i) => { const c = C[t]; if (c[i] == null) return null; for (let j = i - R_.rankDays; j >= 0; j--) if (c[j] != null) return c[i] / c[j] - 1; return null; };
    const splitAt = (t, i) => C[t][i] != null && !!splitRatio(prevClose(C[t], i), C[t][i]);
    // A split recorded after its day: the closes from its day until it was recorded made no decision for that stock.
    const recBlock = (t, i) => (SPL[t] || []).some(x => x && x.rec && x.day && D[i] >= x.day && D[i] < x.rec);
    const guarded = (t, i, w) => { if (!guardOn || !C[t]) return false; if (recBlock(t, i)) return true; for (let j = Math.max(1, i - w); j <= i; j++) if (splitAt(t, j)) return true; return false; };

    let s0 = -1;
    if (cfg.startDate) for (let j = 0; j < N; j++) if (D[j] >= cfg.startDate) { s0 = j; break; }
    const started = s0 >= 0, L = N - 1;
    let cash = startCash;
    const pos = new Map(); // t -> { sh, cost, fi (fill index, may be N for a live fill), first, lastPrice, missing }
    const log = [], curve = [], guards = [];
    const sellWhy = (kind, gain, held) => kind === 'bounce' ? 'Up ' + fmt1(gain) + '% from the average price paid'
      : kind === 'time' ? 'Held ' + held + ' trading days (' + (gain >= 0 ? '+' : '') + fmt1(gain) + '%)'
        : 'No price for ' + GONE_DAYS + ' trading days, sold at its last price';
    const buyWhy = drop => fmt1(-drop) + '% below its ' + R_.dropDays + '-day high, above its ' + R_.trendDays + '-day average';

    function sellPos(t, ref, day, decided, kind, extra) {
      const p = pos.get(t), fpx = ref * (1 - costs), amount = p.sh * fpx, gain = (amount / p.cost - 1) * 100;
      cash += amount;
      const e = Object.assign({ day, decided, type: 'sell', t, amount, price: fpx, sh: p.sh, kind, gain, cost: p.cost, why: extra && extra.why ? extra.why : sellWhy(kind, gain, extra && extra.held) });
      log.push(e); pos.delete(t);
      return e;
    }
    // Fill a list of orders (sells first, then buys) at day index fi with price function px(t) -> price or null.
    // Returns { filled: [log entries], left: [orders not filled because there was no price] }.
    // keepUnpriced (today's live opens): an order with no price yet stays in `left`. Once a sell or a buy is
    // waiting, every later buy waits too, so buys never fill out of order or with cash that is not there yet.
    function execute(orders, fi, day, decided, px, keepUnpriced) {
      const filled = [], left = [];
      let hold = false;
      for (const o of orders) if (o.type === 'sell') {
        if (!pos.has(o.t)) continue;
        const ref = px(o.t, true);
        if (ref == null) { if (keepUnpriced) { left.push(o); hold = true; } else { const e = { day, decided, type: 'skip', t: o.t, side: 'sell', why: 'No price at the open, so the sale waits for the next decision' }; log.push(e); filled.push(e); } continue; }
        filled.push(sellPos(o.t, ref, day, decided, o.kind, { held: o.held, why: o.why })); // why: the reason at the decision close; gain: what the sale made
      }
      for (const o of orders) if (o.type === 'buy') {
        if (hold) { left.push(o); continue; }
        const ref = px(o.t), dollars0 = o.credits * credit;
        if (ref == null) { if (keepUnpriced) { left.push(o); hold = true; } else { const e = { day, decided, type: 'skip', t: o.t, credits: o.credits, amount: dollars0, why: 'No price at the open, so the buy was skipped' }; log.push(e); filled.push(e); } continue; }
        if (pos.has(o.t)) continue;
        if (dollars0 > cash + 1e-9) { const e = { day, decided, type: 'skip', t: o.t, credits: o.credits, amount: dollars0, price: ref, why: 'Not enough practice cash at the open, so the buy was skipped' }; log.push(e); filled.push(e); continue; }
        const dollars = Math.min(dollars0, cash), fpx = ref * (1 + costs), sh = dollars / fpx;
        cash -= dollars; if (cash < 0 && cash > -1e-6) cash = 0;
        pos.set(o.t, { sh, cost: dollars, fi, first: day, lastPrice: ref, missing: 0 });
        const e = { day, decided, type: 'buy', t: o.t, credits: o.credits, amount: dollars, price: fpx, sh, why: o.why };
        log.push(e); filled.push(e);
      }
      return { filled, left };
    }

    // The rules at the close of day i. eq = account value at that close.
    function decide(i, eq) {
      const orders = [];
      let avail = cash, open = pos.size;
      const selling = new Set();
      for (const [t, q] of pos) {
        const c = C[t] ? C[t][i] : null;
        if (c == null) continue;
        if (guarded(t, i, R_.dropDays)) { guards.push({ day: D[i], t }); continue; }
        const avgPaid = q.cost / q.sh, held = i - q.fi;
        let kind = null;
        if (c >= avgPaid * (1 + R_.exitGain / 100)) kind = 'bounce';
        else if (held >= R_.maxDays) kind = 'time';
        if (!kind) continue;
        const gain = (c / avgPaid - 1) * 100;
        orders.push({ type: 'sell', t, sh: q.sh, amount: q.sh * c, price: c, kind, gain, held, why: sellWhy(kind, gain, held) });
        selling.add(t); open--;
        avail += q.sh * c * (1 - costs) * R_.sellMargin;
      }
      if (open >= R_.slots) return orders;
      const slot = eq / R_.slots, cands = [];
      for (const t of universe) {
        if (pos.has(t) || selling.has(t)) continue;
        const c = C[t][i];
        if (c == null) continue;
        const h = high(t, i);
        if (h == null) continue;
        const d = c / h - 1;
        if (d * 100 > -R_.dropMin) continue;
        const a = avg(t, i);
        if (a == null || !(c > a)) continue;
        if (guarded(t, i, R_.dropDays)) { guards.push({ day: D[i], t }); continue; }
        let score = ret(t, i);
        if (score == null || score !== score) score = 1e9;
        cands.push([t, score, d, c]);
      }
      cands.sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1));
      let added = 0;
      for (const [t, score, d, c] of cands) {
        if (open >= R_.slots || added >= R_.maxNew) break;
        const dollars = Math.min(slot, avail * R_.buyMargin);
        if (dollars < slot * R_.minFill) break;
        const credits = Math.floor(dollars / credit);
        if (credits < 1) break;
        avail -= credits * credit;
        orders.push({ type: 'buy', t, credits, amount: credits * credit, price: c, drop: d * 100, ret5: score === 1e9 ? null : score * 100, why: buyWhy(d * 100) });
        open++; added++;
      }
      return orders;
    }

    const SPY = C.SPY || [];
    let spy0 = null;
    let pending = [], orders = [];
    if (started) {
      for (let j = s0; j < N && spy0 == null; j++) spy0 = SPY[j];
      for (let i = s0; i <= L; i++) {
        if (i > s0 && pending.length) execute(pending, i, D[i], D[i - 1], (t, sell) => {
          const v = O[t] && O[t][i] != null ? O[t][i] : (C[t] && C[t][i] != null ? C[t][i] : null);
          // A sale at an open that moved like a split not (yet) confirmed: the shares are pre-split, so it is booked at
          // the pre-split price. The proceeds are then the same whether or when the split is confirmed later.
          const r = sell && v != null && guardOn ? splitRatio(prevClose(C[t], i), v) : null;
          return r ? v / r : v;
        }, false);
        pending = [];
        // A held stock with no close for GONE_DAYS trading days is sold at its last price.
        for (const [t, p] of [...pos]) if ((!C[t] || C[t][i] == null) && p.missing + 1 >= GONE_DAYS) sellPos(t, p.lastPrice, D[i], D[i], 'gone');
        let v = 0;
        // A close that moved like an unconfirmed split is not trusted: the stock keeps its last trusted price.
        for (const [t, p] of pos) { const c = C[t] ? C[t][i] : null; if (c != null) { if (!guarded(t, i, R_.dropDays)) p.lastPrice = c; p.missing = 0; } else p.missing++; v += p.sh * p.lastPrice; }
        const eq = cash + v;
        curve.push({ day: D[i], value: eq, spy: spy0 && SPY[i] != null ? startCash * SPY[i] / spy0 : null });
        const o = decide(i, eq);
        if (i === L) orders = o; else pending = o;
      }
    }
    const valueClose = curve.length ? curve[curve.length - 1].value : startCash;
    const cashClose = cash;

    // ---- the market day after the last saved close: fills at today's opens and today's prices.
    const lv = live && live.day && started && live.day > D[L] ? live : null;
    let filledToday = [];
    const liveOk = (t, v) => { v = ok(v); if (v == null) return null; const pc = C[t] ? prevClose(C[t], N) : null; return pc != null && splitRatio(pc, v) ? null : v; };
    if (lv && orders.length) {
      const lo = lv.o || {};
      const r = execute(orders, N, lv.day, D[L], t => liveOk(t, lo[t]), true);
      filledToday = r.filled; orders = r.left;
    }
    const lp = lv ? (lv.p || {}) : {};
    const priceNow = (t, p) => { const v = lv && !guarded(t, L, R_.dropDays) ? liveOk(t, lp[t]) : null; return v != null ? v : p.lastPrice; };
    const posOut = {};
    let value = cash;
    for (const [t, p] of pos) {
      const price = priceNow(t, p), avgPaid = p.cost / p.sh, held = Math.max(0, L - p.fi);
      posOut[t] = { sh: p.sh, cost: p.cost, avg: avgPaid, first: p.first, held, left: R_.maxDays - held, target: avgPaid * (1 + R_.exitGain / 100), price, value: p.sh * price, gain: (price / avgPaid - 1) * 100, live: price !== p.lastPrice };
      value += p.sh * price;
    }

    // ---- watch list and lookups, from the last saved close (even before the start date)
    const A = L;
    const sellsAtA = new Set(orders.filter(o => o.type === 'sell').map(o => o.t).concat(filledToday.filter(e => e.type === 'sell').map(e => e.t)));
    const near = [];
    if (A >= 0) for (const t of universe) {
      if (pos.has(t)) continue;
      const c = C[t][A]; if (c == null) continue;
      const h = high(t, A); if (h == null) continue;
      const d = (c / h - 1) * 100;
      if (!(d > -R_.dropMin && d <= NEAR_MAX)) continue;
      const a = avg(t, A); if (a == null || !(c > a)) continue;
      if (guarded(t, A, R_.dropDays)) continue;
      const r5 = ret(t, A);
      near.push({ t, close: c, drop: d, above: (c / a - 1) * 100, ret5: r5 == null ? null : r5 * 100 });
    }
    near.sort((a, b) => a.drop - b.drop || (a.t < b.t ? -1 : 1)); // closest to the -5% buy line first
    near.length = Math.min(near.length, NEAR_N);

    function look(t0) {
      const t = String(t0 || '').trim().toUpperCase();
      if (!t || !C[t] || A < 0) return null;
      const c = C[t][A], h = high(t, A), a = avg(t, A), r5 = ret(t, A);
      const close = c != null ? c : prevClose(C[t], A + 1);
      const drop = c != null && h != null ? (c / h - 1) * 100 : null;
      const above = c != null && a != null ? (c / a - 1) * 100 : null;
      const ord = orders.find(o => o.t === t), filled = filledToday.find(e => e.t === t && (e.type === 'buy' || e.type === 'sell'));
      const held = pos.has(t);
      const signal = ord ? ord.type : null;
      let why;
      if (ord && ord.type === 'sell') why = 'Sell all at the next open: ' + ord.why.charAt(0).toLowerCase() + ord.why.slice(1) + '.';
      else if (ord && ord.type === 'buy') why = 'On the buy list for the next open: ' + ord.credits + ' credits (' + ord.why + ').';
      else if (filled) why = (filled.type === 'buy' ? 'Bought' : 'Sold') + ' at today\'s open.';
      else if (held) { const q = posOut[t]; why = 'You hold it. It sells at $' + q.target.toFixed(2) + ' (+' + R_.exitGain + '%) or in ' + Math.max(0, q.left) + ' trading days.'; }
      else if (t === 'SPY') why = 'SPY is the yardstick, not something the rules buy.';
      else if (c == null) why = 'No closing price for ' + D[A] + ' yet.';
      else if (guarded(t, A, R_.dropDays)) why = 'Its price moved like a stock split. The rules wait until the split is confirmed.';
      else if (sellsAtA.has(t)) why = 'Being sold, so not bought again today.';
      else if (a == null || h == null) why = 'Not enough price history yet (needs about ' + R_.trendDays + ' trading days).';
      else if (!(c > a)) why = 'Below its ' + R_.trendDays + '-day average (' + fmt1(above) + '%), so the rules do not buy it.';
      else if (drop >= 0) why = 'Above its ' + R_.trendDays + '-day average and at or above its ' + R_.dropDays + '-day high. A buy needs a fall of ' + R_.dropMin + '% or more from that high.';
      else if (drop > -R_.dropMin) why = 'Above its ' + R_.trendDays + '-day average, but only ' + fmt1(-drop) + '% below its ' + R_.dropDays + '-day high. A buy needs ' + R_.dropMin + '% or more.';
      else if (!started) { const s = cfg.startDate ? String(cfg.startDate).slice(0, 10) : null, f = s ? (isTradingDay(s) ? s : nextOpenDay(s)) : null; why = 'Meets the buy rule at the last close. ' + (f ? 'Dip Radar makes its first picks at the close on ' + f + '.' : 'Dip Radar has not started yet.'); }
      else why = 'Meets the buy rule, but was not picked (only the biggest 5-day falls are bought: ' + R_.maxNew + ' a day, ' + R_.slots + ' held at most).';
      return { t, day: D[A], close, avg: a, high: h, drop, above, ret5: r5 == null ? null : r5 * 100, signal, held, why };
    }

    const closed = log.filter(e => e.type === 'sell');
    const wins = closed.filter(e => e.amount > e.cost).length;
    const stats = { trades: closed.length, wins, winRate: closed.length ? wins / closed.length * 100 : null, profit: closed.reduce((s, e) => s + e.amount - e.cost, 0), gain: (value / startCash - 1) * 100 };

    return {
      started, start: cfg.startDate || null, last: started ? D[L] : null, asOf: N ? D[L] : null,
      fillDay: started ? nextOpenDay(D[L]) : null,
      live: !!lv, liveDay: lv ? lv.day : null, liveTm: lv ? lv.tm || null : null,
      rules: Object.assign({}, R_), credit, startCash, costs,
      cash, cashClose, pos: posOut, log, orders, filledToday,
      value, valueClose, curve, near, look, stats, guards
    };
  }

  const api = { run, nextOpenDay, isTradingDay, holidays: y => [...holidays(y)].sort(), splitRatio, prevClose, DEFAULT_RULES, GONE_DAYS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.DipEngine = api;
})(this);
