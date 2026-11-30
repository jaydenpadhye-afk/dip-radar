#!/usr/bin/env node
/* Dip Radar research backtester (plain Node, no dependencies). Research only: nothing on the site or
   in the scans reads this file.

   Daily model
   - A strategy is called once per trading day AFTER the close. It gets a read-only context (ctx) that
     only shows data up to and including that day: asking for a future value throws a LookAheadError.
   - The orders it returns fill at the NEXT trading day's open (fill 'open', the default), or at the next
     day's close (fill 'close', the "owner was late" stress mode), with a cost per trade side charged as
     slippage on the fill price. 'sameclose' (fill at the decision close itself) is an idealised
     diagnostic only, used to check this file against engine.js.
   - The portfolio is marked to market at every close. Cash never goes negative and shares can be
     fractional.

   See research/README.md for the strategy interface, the CLI and the known biases of the data. */
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib');

const HERE = __dirname, ROOT = path.join(HERE, '..');
const PATHS = Object.freeze({
  history: path.join(HERE, 'history.json.gz'),
  // Frozen 2026-11-29 fundamentals and the old Mega Dip engine (the live data/info.json now only holds names and
  // industries, and the live engine.js runs Pullback Bounce). Research results stay reproducible with these.
  info: path.join(HERE, 'info-2026-11-29.json'),
  engine: path.join(HERE, 'legacy-engine.js'),
  strategies: path.join(HERE, 'strategies')
});
const SECTOR_FUNDS = Object.freeze(['XLK', 'XLF', 'XLV', 'XLY', 'XLP', 'XLE', 'XLI', 'XLB', 'XLU', 'XLRE', 'XLC']);
const NON_STOCKS = new Set(['SPY', '^VIX', ...SECTOR_FUNDS]);
// Evaluation periods (identical for everyone). A run over a split starts fresh: the portfolio is set up
// at the close of the trading day BEFORE `from` with all cash, the strategy makes its first decision at
// that close, and its first orders fill at the open of `from`. So the split's daily returns are exactly
// the returns of the days from..to. Indicators may use any earlier history for warm-up.
const SPLITS = Object.freeze({
  train: Object.freeze({ from: '2016-12-01', to: '2021-12-31' }),
  test: Object.freeze({ from: '2022-01-03', to: '2026-11-27' }),
  full: Object.freeze({ from: '2016-12-01', to: '2026-11-27' })
});
const DEFAULTS = Object.freeze({
  startCash: 10000,     // practice money
  creditPct: 0.1,       // 1 credit = 0.1% of the starting money ($10 of $10,000), fixed for the whole run
  costs: 0.0005,        // per trade side, as slippage on the fill price (0.05%); stress: 0.002
  fill: 'open',         // 'open' | 'close' | 'sameclose' (diagnostic)
  universe: 'sp500',    // 'sp500' | 'sectors' | array or comma list of symbols
  cashPolicy: 'skip',   // a buy bigger than the cash: 'skip' it (like the live engine) or 'partial' (spend what is left)
  park: false,          // 'SPY': keep idle cash in SPY (sold automatically to pay for buys)
  delistDays: 10,       // a held stock with no price for this many trading days is sold at its last price
  minOrder: 0.01        // orders below 1 cent are ignored
});
const FIN = /^(Banking|Financial Services|Insurance)$/; // same as engine.js safety()

class LookAheadError extends Error { constructor(m) { super(m); this.name = 'LookAheadError'; } }

// ---------------------------------------------------------------- data
const f64 = (a, n) => { const out = new Float64Array(n); for (let i = 0; i < n; i++) { const v = a ? a[i] : null; out[i] = v == null || !(v > 0) ? NaN : +v; } return out; };
const dayNum = d => Date.parse(d + 'T00:00:00Z') / 864e5;

/* Builds the in-memory data object from plain arrays:
   raw = { dates: ['YYYY-MM-DD', ...], t: { SYM: { c: [...], o?: [...], l?: [...], r?: [...] } }, sectors?: { SYM: industry },
           info?: { SYM: { name, ind, cap, pm, de, cov, shares } }, infoRaw?: { SYM: info.json entry }, members?: [stock symbols] }
   Missing values are null. Used for the real history and for synthetic test series. */
function makeData(raw) {
  const dates = Object.freeze(raw.dates.slice()), n = dates.length;
  const sym = Object.create(null);
  for (const name of Object.keys(raw.t)) {
    const s = raw.t[name], c = f64(s.c, n), o = s.o ? f64(s.o, n) : Float64Array.from(c), r = s.r ? f64(s.r, n) : Float64Array.from(c);
    let l;
    if (s.l) l = f64(s.l, n); else { l = new Float64Array(n); for (let i = 0; i < n; i++) l[i] = Math.min(o[i], c[i]); }
    let first = -1, last = -1;
    for (let i = 0; i < n; i++) if (c[i] === c[i]) { if (first < 0) first = i; last = i; }
    sym[name] = { name, o, l, c, r, first, last, cache: Object.create(null) };
  }
  const members = Object.freeze((raw.members || Object.keys(raw.t).filter(t => !NON_STOCKS.has(t))).filter(t => sym[t]));
  const week = new Array(n), year = new Array(n), weekday = new Int8Array(n);
  for (let i = 0; i < n; i++) {
    const dn = dayNum(dates[i]), wd = new Date(dn * 864e5).getUTCDay();
    weekday[i] = wd; year[i] = dates[i].slice(0, 4);
    week[i] = new Date((dn - ((wd + 6) % 7)) * 864e5).toISOString().slice(0, 10); // Monday of that week
  }
  return {
    dates, n, sym, members, week, year, weekday,
    index: new Map(dates.map((d, i) => [d, i])),
    sectors: Object.freeze(Object.assign({}, raw.sectors || {})),
    info: Object.freeze(Object.assign({}, raw.info || {})),
    infoRaw: raw.infoRaw || null,
    dayCache: new Map()
  };
}

// The same data cut after day `last` (inclusive). Static fundamentals are kept. Used by the look-ahead tests.
function truncateData(data, last) {
  const t = {};
  const back = a => Array.from(a.subarray(0, last + 1), v => v === v ? v : null);
  for (const k in data.sym) { const s = data.sym[k]; t[k] = { o: back(s.o), l: back(s.l), c: back(s.c), r: back(s.r) }; }
  return makeData({ dates: data.dates.slice(0, last + 1), t, sectors: data.sectors, info: data.info, infoRaw: data.infoRaw, members: data.members });
}

const loaded = new Map();
/* Loads research/history.json.gz once per process (cached). The last date in the file is today's
   incomplete day and is dropped unless keepLastDay. Fundamentals come from info-2026-11-29.json: they are
   TODAY's numbers, so any use of them on past dates is look-ahead (see README). */
function loadData(opts) {
  const o = Object.assign({ history: PATHS.history, info: PATHS.info, keepLastDay: false }, opts || {});
  const key = o.history + '|' + o.info + '|' + o.keepLastDay;
  if (loaded.has(key)) return loaded.get(key);
  const h = JSON.parse(zlib.gunzipSync(fs.readFileSync(o.history)));
  const n = o.keepLastDay ? h.dates.length : h.dates.length - 1;
  const t = {};
  for (const k in h.t) { const s = h.t[k]; t[k] = { o: s.o.slice(0, n), l: s.l.slice(0, n), c: s.c.slice(0, n), r: s.r.slice(0, n) }; }
  let infoRaw = {};
  try { infoRaw = JSON.parse(fs.readFileSync(o.info, 'utf8')).s || {}; } catch (e) { infoRaw = {}; }
  const info = {};
  for (const k in infoRaw) {
    const x = infoRaw[k], r = t[k] ? t[k].r : null;
    let lastRaw = null;
    if (r) for (let i = r.length - 1; i >= 0; i--) if (r[i] > 0) { lastRaw = r[i]; break; }
    info[k] = Object.freeze({ name: x.n, ind: x.ind, cap: x.cap, pm: x.pm, de: x.de, cov: x.cov, gone: !!x.gone,
      // Today's share count (cap / today's price): lets capEst() estimate past market caps from past prices.
      shares: x.cap != null && lastRaw ? x.cap * 1e9 / lastRaw : null });
  }
  const members = Object.keys(h.t).filter(k => !NON_STOCKS.has(k));
  const data = makeData({ dates: h.dates.slice(0, n), t, sectors: h.sectors, info, infoRaw, members });
  data.source = { file: o.history, made: h.made, droppedLastDay: o.keepLastDay ? null : h.dates[h.dates.length - 1] };
  loaded.set(key, data);
  return data;
}

// ---------------------------------------------------------------- indicators (all causal: value at day j uses days <= j only)
// Every rolling window is strict: it needs n valid values in a row, else NaN (shown to strategies as null).
function rollExt(c, n, isMax) {
  const N = c.length, out = new Float64Array(N).fill(NaN), dq = new Int32Array(N);
  let h = 0, t = 0, run = 0;
  for (let j = 0; j < N; j++) {
    const v = c[j];
    if (v !== v) { run = 0; h = t = 0; continue; }
    run++;
    while (t > h && (isMax ? c[dq[t - 1]] <= v : c[dq[t - 1]] >= v)) t--;
    dq[t++] = j;
    while (dq[h] <= j - n) h++;
    if (run >= n) out[j] = c[dq[h]];
  }
  return out;
}
function smaOf(c, n) {
  const N = c.length, out = new Float64Array(N).fill(NaN);
  let run = 0;
  for (let j = 0; j < N; j++) {
    if (c[j] !== c[j]) { run = 0; continue; }
    if (++run >= n) { let s = 0; for (let k = j - n + 1; k <= j; k++) s += c[k]; out[j] = s / n; }
  }
  return out;
}
// Wilder's RSI on closes. Restarts after a gap in the data.
function rsiOf(c, n) {
  const N = c.length, out = new Float64Array(N).fill(NaN);
  let ag = 0, al = 0, k = 0, prev = NaN;
  for (let j = 0; j < N; j++) {
    const v = c[j];
    if (v !== v) { prev = NaN; k = 0; ag = al = 0; continue; }
    if (prev === prev) {
      const ch = v - prev, g = ch > 0 ? ch : 0, l = ch < 0 ? -ch : 0;
      k++;
      if (k <= n) { ag += g; al += l; if (k === n) { ag /= n; al /= n; } }
      else { ag = (ag * (n - 1) + g) / n; al = (al * (n - 1) + l) / n; }
      if (k >= n) out[j] = al === 0 ? (ag === 0 ? 50 : 100) : 100 - 100 / (1 + ag / al);
    }
    prev = v;
  }
  return out;
}
// Standard deviation of the last n daily returns (not annualised); needs n+1 closes in a row.
function volOf(c, n) {
  const N = c.length, out = new Float64Array(N).fill(NaN);
  let run = 0;
  for (let j = 0; j < N; j++) {
    if (c[j] !== c[j]) { run = 0; continue; }
    if (++run >= n + 1) {
      let s = 0, s2 = 0;
      for (let k = j - n + 1; k <= j; k++) { const r = c[k] / c[k - 1] - 1; s += r; s2 += r * r; }
      const m = s / n; out[j] = n > 1 ? Math.sqrt(Math.max(0, (s2 - n * m * m) / (n - 1))) : 0;
    }
  }
  return out;
}

const median = a => { const v = a.filter(x => x != null && x === x).sort((x, y) => x - y); if (!v.length) return null; const m = v.length >> 1; return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };

// ---------------------------------------------------------------- strategies
function loadStrategy(spec) {
  let mod = spec, file = null;
  if (typeof spec === 'string') {
    const cands = [path.resolve(spec), path.resolve(spec + '.js'), path.join(PATHS.strategies, spec), path.join(PATHS.strategies, spec + '.js')];
    file = cands.find(f => fs.existsSync(f) && fs.statSync(f).isFile());
    if (!file) throw new Error('Strategy not found: ' + spec);
    mod = require(file);
  }
  if (typeof mod === 'function') mod = { create: mod };
  if (mod && !mod.create && typeof mod.onDay === 'function') { const f = mod.onDay; mod = Object.assign({}, mod, { create: () => ({ onDay: f }) }); }
  if (!mod || typeof mod.create !== 'function') throw new Error('A strategy must export create(params, env) returning { onDay(ctx) }');
  return Object.assign({ name: mod.name || (file ? path.basename(file, '.js') : 'strategy'), defaults: mod.defaults || {}, file }, { create: mod.create, description: mod.description });
}

// ---------------------------------------------------------------- safety filter (Dip Radar's rules on CURRENT fundamentals)
let engineSafety = null;
function engineSafetyFn() {
  if (engineSafety === null) { try { engineSafety = require(PATHS.engine).safety; } catch (e) { engineSafety = false; } }
  return engineSafety || null;
}
// Profit / interest-cover / debt checks of engine.js on today's fundamentals, with or without its size check.
function safetyVerdicts(data, cfg) {
  const key = 'safety:' + JSON.stringify(cfg);
  if (data.dayCache.has(key)) return data.dayCache.get(key);
  const infoS = data.infoRaw || {};
  const fn = engineSafetyFn();
  let out = {};
  if (fn) { const s = fn({ s: infoS }, cfg); for (const t in s) if (t !== 'cut') out[t] = s[t].status === 'safe'; }
  else {
    const caps = Object.values(infoS).filter(x => !x.gone).map(x => x.cap).filter(v => v != null).sort((a, b) => a - b);
    const cut = caps.length >= 50 && cfg.smallPct ? caps[Math.min(caps.length - 1, Math.floor(caps.length * cfg.smallPct / 100))] : null;
    for (const t in infoS) {
      const x = infoS[t];
      const ch = [!x.gone, x.cap == null ? null : cut == null ? true : x.cap >= cut, !cfg.needProfit ? true : x.pm == null ? null : x.pm > 0,
        cfg.maxDE == null ? true : x.de == null ? null : (x.de >= 0 && x.de <= cfg.maxDE),
        FIN.test(x.ind || '') ? true : (x.cov == null || x.cov < 0) ? (x.pm == null ? null : x.pm > 0) : x.cov >= (x.ind === 'Utilities' && cfg.minCovUtility != null ? cfg.minCovUtility : cfg.minCov)];
      out[t] = !ch.some(v => v === false) && !ch.some(v => v === null);
    }
  }
  data.dayCache.set(key, out);
  return out;
}

// ---------------------------------------------------------------- the backtest
function resolveRange(data, opts) {
  let from = opts.from, to = opts.to;
  const sp = opts.split && typeof opts.split === 'string' ? SPLITS[opts.split] : opts.split;
  if (opts.split && !sp) throw new Error('Unknown split: ' + opts.split);
  if (sp) { from = from || sp.from; to = to || sp.to; }
  from = from || data.dates[0]; to = to || data.dates[data.n - 1];
  let S = data.dates.findIndex(d => d >= from), E = -1;
  for (let i = data.n - 1; i >= 0; i--) if (data.dates[i] <= to) { E = i; break; }
  if (S < 0 || E < 0 || E < S) throw new Error('No trading days between ' + from + ' and ' + to);
  return { S, E, s0: S > 0 ? S - 1 : S };
}

function universeOf(data, u) {
  let list;
  if (Array.isArray(u)) list = u.slice();
  else if (u === 'sp500' || u == null) list = data.members.slice();
  else if (u === 'sectors') list = SECTOR_FUNDS.concat(['SPY']);
  else if (typeof u === 'string') list = u.split(',').map(s => s.trim()).filter(Boolean);
  else throw new Error('Unknown universe: ' + u);
  for (const t of list) if (!data.sym[t]) throw new Error('Unknown symbol in universe: ' + t);
  return list.filter(t => t !== '^VIX');
}

/* Runs one backtest. strategy: path, strategy name in research/strategies, or module object.
   opts: { data, split: 'train'|'test'|'full'|{from,to}, from, to, params, costs, fill, universe, startCash,
           creditPct | creditValue, cashPolicy, park, delistDays, keepSignals (default true) } */
function run(strategy, opts) {
  opts = Object.assign({}, DEFAULTS, opts || {});
  const data = opts.data || loadData();
  const strat = loadStrategy(strategy);
  const params = Object.freeze(Object.assign({}, strat.defaults, opts.params || {}));
  const { S, E, s0 } = resolveRange(data, opts);
  const fill = opts.fill, costs = +opts.costs, startCash = +opts.startCash;
  if (!['open', 'close', 'sameclose'].includes(fill)) throw new Error('fill must be open, close or sameclose');
  if (!(costs >= 0 && costs < 0.5)) throw new Error('bad costs');
  const credit = opts.creditValue != null ? +opts.creditValue : startCash * opts.creditPct / 100;
  const park = opts.park ? String(opts.park).toUpperCase() : null;
  if (park && park !== 'SPY') throw new Error('park must be SPY');
  if (park && !data.sym.SPY) throw new Error('park needs SPY data');
  const universe = Object.freeze(universeOf(data, opts.universe));
  const uniKey = Array.isArray(opts.universe) ? universe.join(',') : String(opts.universe);
  const tradable = new Set(universe); if (data.sym.SPY) tradable.add('SPY');
  const { dates, sym } = data;
  const isFund = t => NON_STOCKS.has(t);
  const industryOf = t => isFund(t) ? t : (data.sectors[t] || (data.info[t] && data.info[t].ind) || null);
  const groups = Object.create(null), groupPos = new Map();
  for (const t of universe) { const g = industryOf(t); if (g) { (groups[g] = groups[g] || []).push(t); groupPos.set(t, groups[g].length - 1); } }

  // ----- portfolio state
  let cash = startCash, parkSh = 0, totalFees = 0;
  const pos = new Map();
  const fills = [], skips = [], alerts = [], signals = [], roundTrips = [];
  let lastExec = { fills: [], skips: [] };
  const L = E - s0 + 1;
  const eq = new Float64Array(L), cashA = new Float64Array(L), posA = new Float64Array(L), parkA = new Float64Array(L), nPosA = new Int32Array(L);
  const px = (t, f, i) => { const v = sym[t][f][i]; return v === v ? v : null; };

  function record(list, o, i, extra) {
    const e = Object.assign({ date: dates[i], sigDate: o && o.sigDate, t: o.t, type: o.type, why: o.why || null, tag: o.tag === undefined ? null : o.tag }, extra);
    list.push(e); return e;
  }
  function buyDollars(t, dollars, ref, i, o, kind) {
    const fpx = ref * (1 + costs), sh = dollars / fpx, fee = dollars - sh * ref;
    cash -= dollars; if (cash < 0) { if (cash > -1e-6) cash = 0; else throw new Error('internal: negative cash'); }
    totalFees += fee;
    if (kind === 'park') parkSh += sh;
    else {
      let p = pos.get(t);
      if (!p) { p = { t, shares: 0, cost: 0, invested: 0, proceeds: 0, firstIdx: i, nBuys: 0, nSells: 0, lastBuyIdx: i, lastBuyPx: fpx, lowBuyPx: fpx, lastPrice: ref, missing: 0, fees: 0 }; pos.set(t, p); }
      p.shares += sh; p.cost += dollars; p.invested += dollars; p.nBuys++; p.lastBuyIdx = i; p.lastBuyPx = fpx; p.lowBuyPx = Math.min(p.lowBuyPx, fpx); p.fees += fee;
    }
    const f = record(fills, o, i, { side: 'buy', kind, shares: sh, price: fpx, ref, dollars, fee });
    lastExec.fills.push(f);
  }
  function sellShares(p, sh, ref, i, o, kind) {
    const fpx = ref * (1 - costs), dollars = sh * fpx, fee = sh * ref - dollars;
    cash += dollars; totalFees += fee;
    let f;
    if (kind === 'park') { parkSh -= sh; if (parkSh < 1e-12) parkSh = 0; f = record(fills, o, i, { side: 'sell', kind, shares: sh, price: fpx, ref, dollars, fee }); }
    else {
      const frac = Math.min(1, sh / p.shares);
      p.cost -= p.cost * frac; p.shares -= sh; p.proceeds += dollars; p.nSells++; p.fees += fee;
      const closed = p.shares <= 1e-12 || frac >= 1 - 1e-12;
      f = record(fills, o, i, { side: 'sell', kind, shares: sh, price: fpx, ref, dollars, fee, closed });
      if (closed) {
        pos.delete(p.t);
        roundTrips.push({ t: p.t, open: dates[p.firstIdx], close: dates[i], days: i - p.firstIdx, invested: p.invested, proceeds: p.proceeds,
          pnl: p.proceeds - p.invested, ret: p.proceeds / p.invested - 1, buys: p.nBuys, sells: p.nSells, exit: kind === 'delist' ? 'delisted' : (o.why || 'sell') });
      }
    }
    lastExec.fills.push(f);
  }
  function skip(o, i, reason) { lastExec.skips.push(record(skips, o, i, { reason })); }

  function execute(orders, i, field) {
    const sells = [], buys = [];
    for (const o of orders) (o.type === 'sell' ? sells : buys).push(o);
    for (const o of sells) {
      const p = pos.get(o.t);
      if (!p) { skip(o, i, 'nothing to sell'); continue; }
      const ref = px(o.t, field, i);
      if (ref == null) { skip(o, i, 'no price'); continue; }
      let sh = o.all ? p.shares : o.fraction != null ? p.shares * o.fraction : o.dollars / (ref * (1 - costs));
      if (sh >= p.shares * (1 - 1e-9) || (p.shares - sh) * ref < opts.minOrder) sh = p.shares;
      if (sh * ref < opts.minOrder && sh < p.shares) { skip(o, i, 'too small'); continue; }
      sellShares(p, sh, ref, i, o, 'order');
    }
    if (park && parkSh > 0) {
      let need = -cash;
      for (const o of buys) if (!o.allCash && px(o.t, field, i) != null) need += o.dollars;
      if (need > 1e-9) {
        const ref = px('SPY', field, i);
        if (ref != null) { const sh = Math.min(parkSh, need / (ref * (1 - costs)) * (1 + 1e-12)); sellShares(null, sh, ref, i, { t: 'SPY', type: 'sell', sigDate: null, why: 'pay for buys' }, 'park'); }
      }
    }
    for (const o of buys) {
      const ref = px(o.t, field, i);
      if (ref == null) { skip(o, i, 'no price'); continue; }
      let dollars = o.allCash ? cash : o.dollars;
      if (dollars > cash + 1e-9) {
        if (opts.cashPolicy === 'partial' && cash >= opts.minOrder) dollars = cash;
        else { skip(o, i, 'not enough cash'); continue; }
      }
      dollars = Math.min(dollars, cash);
      if (dollars < opts.minOrder) { skip(o, i, o.allCash ? 'no cash' : 'too small'); continue; }
      buyDollars(o.t, dollars, ref, i, o, 'order');
    }
    if (park && cash >= opts.minOrder) {
      const ref = px('SPY', field, i);
      if (ref != null) buyDollars('SPY', cash, ref, i, { t: 'SPY', type: 'buy', sigDate: null, why: 'park idle cash' }, 'park');
    }
  }

  function mark(i) {
    let v = 0, n = 0;
    for (const p of pos.values()) {
      const c = px(p.t, 'c', i);
      if (c != null) { p.lastPrice = c; p.missing = 0; } else p.missing++;
      v += p.shares * p.lastPrice; n++;
    }
    const spy = park ? px('SPY', 'c', i) : null;
    const pv = parkSh > 0 ? parkSh * (spy != null ? spy : 0) : 0;
    const k = i - s0;
    eq[k] = cash + v + pv; cashA[k] = cash; posA[k] = v; parkA[k] = pv; nPosA[k] = n;
  }
  function delistCheck(i) {
    for (const p of [...pos.values()]) {
      const c = px(p.t, 'c', i);
      if (c == null && p.missing + 1 >= opts.delistDays)
        sellShares(p, p.shares, p.lastPrice, i, { t: p.t, type: 'sell', sigDate: null, why: 'no price for ' + opts.delistDays + ' days (delisted): sold at last price' }, 'delist');
    }
  }

  // ----- order checking
  function normalize(out, i) {
    if (out == null) return [];
    const list = Array.isArray(out) ? out : [out], res = [];
    for (const o of list) {
      if (!o || typeof o !== 'object') throw new Error(dates[i] + ': an order must be an object');
      const base = { type: o.type, t: o.t, sigDate: dates[i], why: o.why != null ? String(o.why) : null, tag: o.tag === undefined ? null : o.tag };
      if (o.type === 'alert') { alerts.push({ date: dates[i], t: o.t || null, msg: String(o.msg || o.why || ''), tag: base.tag }); continue; }
      if (o.type !== 'buy' && o.type !== 'sell') throw new Error(dates[i] + ': order type must be buy, sell or alert (got ' + o.type + ')');
      if (!tradable.has(o.t)) throw new Error(dates[i] + ': ' + o.type + ' ' + o.t + ': not tradable in this universe');
      if (park && o.t === 'SPY') throw new Error(dates[i] + ': with park=SPY the backtester manages SPY itself; do not trade it');
      const num = (v, k) => { if (!(typeof v === 'number' && v > 0 && isFinite(v))) throw new Error(dates[i] + ': ' + o.type + ' ' + o.t + ': ' + k + ' must be a positive number'); return v; };
      if (o.type === 'buy') {
        if (o.allCash) base.allCash = true;
        else if (o.credits != null) { base.credits = num(o.credits, 'credits'); base.dollars = o.credits * credit; }
        else if (o.dollars != null) base.dollars = num(o.dollars, 'dollars');
        else throw new Error(dates[i] + ': buy ' + o.t + ' needs credits, dollars or allCash');
      } else {
        if (o.all || o.fraction === 'all' || (o.fraction == null && o.credits == null && o.dollars == null)) base.all = true;
        else if (o.fraction != null) { const f = num(o.fraction, 'fraction'); if (f >= 1) base.all = true; else base.fraction = f; }
        else if (o.credits != null) { base.credits = num(o.credits, 'credits'); base.dollars = o.credits * credit; }
        else base.dollars = num(o.dollars, 'dollars');
      }
      res.push(Object.freeze(base));
    }
    return res;
  }

  // ----- the read-only context for day i
  const bad = (name, ago) => new LookAheadError(name + ': ago must be a whole number >= 0 (got ' + ago + '): data after the current close is not available');
  const S_ = t => { const s = sym[t]; if (!s) throw new Error('Unknown symbol: ' + t); return s; };
  const nOk = (name, n) => { if (!(Number.isInteger(n) && n >= 1)) throw new Error(name + ': n must be a whole number >= 1'); return n; };
  const cached = (s, key, make) => s.cache[key] || (s.cache[key] = make());
  let uniCache = { i: -1, u: null }, capCache = { i: -1, m: null }; // one-day caches (strategies only ask about the current day)

  function makeCtx(i, k) {
    const idx = (name, ago) => {
      if (ago === undefined) return i;
      if (!(Number.isInteger(ago) && ago >= 0)) throw bad(name, ago);
      return i - ago;
    };
    const val = (arr, j) => { if (j < 0) return null; const v = arr[j]; return v === v ? v : null; };
    const close = (t, ago) => val(S_(t).c, idx('close', ago));
    const highestClose = (t, n, ago) => { const s = S_(t); nOk('highestClose', n); return val(cached(s, 'hi' + n, () => rollExt(s.c, n, true)), idx('highestClose', ago)); };
    const lowestClose = (t, n, ago) => { const s = S_(t); nOk('lowestClose', n); return val(cached(s, 'lo' + n, () => rollExt(s.c, n, false)), idx('lowestClose', ago)); };
    const lowestLow = (t, n, ago) => { const s = S_(t); nOk('lowestLow', n); return val(cached(s, 'll' + n, () => rollExt(s.l, n, false)), idx('lowestLow', ago)); };
    const sma = (t, n, ago) => { const s = S_(t); nOk('sma', n); return val(cached(s, 'sma' + n, () => smaOf(s.c, n)), idx('sma', ago)); };
    const rsi = (t, n, ago) => { const s = S_(t); nOk('rsi', n); return val(cached(s, 'rsi' + n, () => rsiOf(s.c, n)), idx('rsi', ago)); };
    const vol = (t, n, ago) => { const s = S_(t); nOk('vol', n); return val(cached(s, 'vol' + n, () => volOf(s.c, n)), idx('vol', ago)); };
    const ret = (t, n, ago) => { const s = S_(t); nOk('ret', n); const j = idx('ret', ago); const a = val(s.c, j), b = val(s.c, j - n); return a == null || b == null ? null : a / b - 1; };
    const dropFromHigh = (t, n, ago) => { const j = idx('dropFromHigh', ago); const c = val(S_(t).c, j); if (c == null || j < 1) return null; const h = highestClose(t, n, i - j + 1); return h == null ? null : c / h - 1; };
    const drawdown = (t, n, ago) => { const j = idx('drawdown', ago); const c = val(S_(t).c, j); const h = highestClose(t, n || 252, i - j); return c == null || h == null ? null : c / h - 1; };
    const capEst = (t, ago) => { const s = S_(t), f = data.info[t]; const r = val(s.r, idx('capEst', ago)); return r == null || !f || !f.shares ? null : r * f.shares / 1e9; };
    const IND = { close, open: (t, ago) => val(S_(t).o, idx('open', ago)), low: (t, ago) => val(S_(t).l, idx('low', ago)), rawClose: (t, ago) => val(S_(t).r, idx('rawClose', ago)),
      sma, highestClose, lowestClose, lowestLow, rsi, vol, ret, dropFromHigh, drawdown, capEst };
    const todayUniverse = () => {
      if (uniCache.i !== i) uniCache = { i, u: Object.freeze(universe.filter(t => sym[t].c[i] === sym[t].c[i])) };
      return uniCache.u;
    };
    const capRanks = () => {
      if (capCache.i !== i) {
        const v = []; for (const t of universe) if (!isFund(t)) { const c = capEst(t); if (c != null) v.push([t, c]); }
        v.sort((a, b) => a[1] - b[1]); const m = new Map(v.map((x, r) => [x[0], r])); m.n = v.length; capCache = { i, m };
      }
      return capCache.m;
    };
    const peerMemo = new Map(); // industry|indicator|args -> today's value of every member (and the sorted values)
    const peerData = (t, name, args) => {
      const f = IND[name]; if (!f) throw new Error('peer values: unknown indicator ' + name);
      const own = f(t, ...args); // also checks the arguments (and look-ahead) when the result is memoised
      const ind = industryOf(t), g = groups[ind] || [], key = ind + '|' + name + '|' + args.join(',');
      let m = peerMemo.get(key);
      if (!m) { const vals = g.map(u => f(u, ...args)); m = { vals, sorted: vals.filter(v => v != null).sort((x, y) => x - y) }; peerMemo.set(key, m); }
      return { g, m, own: groupPos.has(t) && g[groupPos.get(t)] === t ? m.vals[groupPos.get(t)] : null, inGroup: groupPos.has(t) && g[groupPos.get(t)] === t };
    };
    const peerValues = (t, name, ...args) => {
      const { g, m } = peerData(t, name, args), out = [];
      for (let q = 0; q < g.length; q++) if (g[q] !== t && m.vals[q] != null) out.push(m.vals[q]);
      return out;
    };
    // Median of the peers' values (t itself excluded), from the day's sorted list in O(log n).
    const industryMedian = (t, name, ...args) => {
      const { m, own, inGroup } = peerData(t, name, args), s = m.sorted;
      let p = -1;
      if (inGroup && own != null) { let lo = 0, hi = s.length; while (lo < hi) { const md = (lo + hi) >> 1; if (s[md] < own) lo = md + 1; else hi = md; } p = lo; }
      const M = p >= 0 ? s.length - 1 : s.length;
      if (M < 2) return null;
      const el = k => s[p >= 0 && k >= p ? k + 1 : k];
      return M % 2 ? el(M >> 1) : (el(M / 2 - 1) + el(M / 2)) / 2;
    };
    let snap = null;
    const portfolio = () => {
      if (snap) return snap;
      const positions = {};
      for (const p of pos.values()) positions[p.t] = Object.freeze({ t: p.t, shares: p.shares, cost: p.cost, avgPrice: p.cost / p.shares, price: p.lastPrice, value: p.shares * p.lastPrice,
        invested: p.invested, proceeds: p.proceeds, firstDate: dates[p.firstIdx], firstIndex: p.firstIdx, buys: p.nBuys, sells: p.nSells,
        lastBuyDate: dates[p.lastBuyIdx], lastBuyPrice: p.lastBuyPx, lowestBuyPrice: p.lowBuyPx, daysHeld: i - p.firstIdx });
      return (snap = Object.freeze({ cash: cashA[k], parked: parkA[k], buyingPower: cashA[k] + parkA[k], invested: posA[k], equity: eq[k], count: pos.size, positions: Object.freeze(positions) }));
    };
    const ctx = Object.assign({
      date: dates[i], index: i, runDay: k, weekday: data.weekday[i], isFirstDay: i === s0, isLastDay: i === E,
      credit, costs, fill, startCash,
      params,
      get universe() { return todayUniverse(); },
      get portfolio() { return portfolio(); },
      position: t => portfolio().positions[t] || null,
      recentFills: Object.freeze(lastExec.fills.map(Object.freeze)),
      recentSkips: Object.freeze(lastExec.skips.map(Object.freeze)),
      has: t => !!sym[t],
      isStock: t => !!sym[t] && !isFund(t),
      industry: industryOf,
      peers: t => Object.freeze((groups[industryOf(t)] || []).filter(u => u !== t)),
      peerValues,
      industryMedian,
      // Today's fundamentals from data/info.json (LOOK-AHEAD on past dates).
      fundamentals: t => data.info[t] || null,
      capPercentile: t => { const m = capRanks(); const r = m.get(t); return r == null || m.n < 2 ? null : r / (m.n - 1); },
      // Dip Radar's safety filter. mode 'current': today's fundamentals incl. today's market caps (most look-ahead);
      // 'est': today's profit/interest numbers, size judged by the estimated market cap on this day; 'off': everything passes.
      safe: (t, o) => {
        o = o || {}; const mode = o.mode || 'current';
        if (mode === 'off' || isFund(t)) return true;
        const cfg = { smallPct: mode === 'current' ? (o.smallPct == null ? 20 : o.smallPct) : 0, needProfit: o.needProfit !== false, maxDE: o.maxDE == null ? null : o.maxDE,
          minCov: o.minCov == null ? 3 : o.minCov, minCovUtility: o.minCovUtility == null ? 2 : o.minCovUtility };
        if (!safetyVerdicts(data, cfg)[t]) return false;
        if (mode === 'est') {
          const pct = o.smallPct == null ? 20 : o.smallPct, m = capRanks(), r = m.get(t);
          if (r == null) return false;
          return r >= Math.floor(m.n * pct / 100);
        }
        return true;
      },
      regime: () => {
        if (!sym.SPY) return null;
        const spy = close('SPY'), s200 = sma('SPY', 200);
        return Object.freeze({ spy, spySma200: s200, spyAbove200: spy == null || s200 == null ? null : spy > s200, spyDrawdown: drawdown('SPY', 252),
          spyRet20: ret('SPY', 20), vix: sym['^VIX'] ? close('^VIX') : null });
      },
      median
    }, IND);
    return Object.freeze(ctx);
  }

  // ----- main loop
  const inst = strat.create(params, Object.freeze({ credit, costs, fill, startCash, universe: uniKey, park, from: dates[S], to: dates[E] }));
  if (!inst || typeof inst.onDay !== 'function') throw new Error('create() must return an object with onDay(ctx)');
  let pending = [], pendingAtEnd = [];
  const keepSignals = opts.keepSignals !== false;
  for (let i = s0; i <= E; i++) {
    const k = i - s0;
    if (i > s0 && fill !== 'sameclose') { lastExec = { fills: [], skips: [] }; if (pending.length || park) execute(pending, i, fill === 'open' ? 'o' : 'c'); }
    pending = [];
    delistCheck(i);
    mark(i);
    const ctx = makeCtx(i, k);
    lastExec = { fills: [], skips: [] };
    const orders = normalize(inst.onDay(ctx), i);
    if (keepSignals && orders.length) signals.push({ date: dates[i], orders });
    if (i === E) { pendingAtEnd = orders; break; }
    if (fill === 'sameclose') { if (orders.length || park) { execute(orders, i, 'c'); mark(i); } }
    else pending = orders;
  }

  const openPositions = [...pos.values()].map(p => ({ t: p.t, since: dates[p.firstIdx], shares: p.shares, cost: p.cost, value: p.shares * p.lastPrice,
    invested: p.invested, proceeds: p.proceeds, ret: (p.proceeds + p.shares * p.lastPrice) / p.invested - 1, days: E - p.firstIdx }));
  const res = {
    strategy: strat.name, params, split: typeof opts.split === 'string' ? opts.split : null, from: dates[S], to: dates[E], startDate: dates[s0],
    fill, costs, universe: uniKey, universeSize: universe.length, park: park || null, startCash, credit, cashPolicy: opts.cashPolicy,
    dates: dates.slice(s0, E + 1), equity: Array.from(eq), cash: Array.from(cashA), invested: Array.from(posA), parked: Array.from(parkA), positions: Array.from(nPosA),
    fills, skips, alerts, signals, roundTrips, openPositions, pending: pendingAtEnd, totalFees,
    s0, S, E
  };
  res.metrics = computeMetrics(res, data);
  res.benchmark = sym.SPY ? curveStats(res.dates, Array.from(sym.SPY.c.subarray(s0, E + 1)), data) : null;
  res.years = yearTable(res, data);
  return res;
}

// ---------------------------------------------------------------- metrics
function curveStats(dts, v, data) {
  const n = v.length, start = v[0], end = v[n - 1];
  const yrs = (dayNum(dts[n - 1]) - dayNum(dts[0])) / 365.25;
  let peak = v[0], pi = 0, mdd = 0, mp = 0, mt = 0;
  for (let k = 1; k < n; k++) { if (v[k] > peak) { peak = v[k]; pi = k; } const dd = v[k] / peak - 1; if (dd < mdd) { mdd = dd; mp = pi; mt = k; } }
  let rec = null; if (mdd < 0) for (let k = mt + 1; k < n; k++) if (v[k] >= v[mp]) { rec = dts[k]; break; }
  let s = 0, s2 = 0; const m = n - 1;
  for (let k = 1; k < n; k++) { const r = v[k] / v[k - 1] - 1; s += r; s2 += r * r; }
  const mean = m ? s / m : 0, sd = m > 1 ? Math.sqrt(Math.max(0, (s2 - m * mean * mean) / (m - 1))) : 0;
  // calendar years: return from the last close of the previous year (or the start) to the year's last close
  const years = [];
  let base = v[0], baseK = 0, ypeak = v[0], ydd = 0;
  for (let k = 1; k < n; k++) {
    const y = dts[k].slice(0, 4);
    if (v[k] > ypeak) ypeak = v[k];
    ydd = Math.min(ydd, v[k] / ypeak - 1);
    if (k === n - 1 || dts[k + 1].slice(0, 4) !== y) {
      const firstOfYear = dts[baseK].slice(0, 4) !== y;
      const di = data ? data.index.get(dts[k]) : null;
      const partial = !firstOfYear || (k === n - 1 && di != null && di + 1 < data.n && data.year[di + 1] === y) || (data == null && k === n - 1);
      years.push({ year: y, ret: v[k] / base - 1, maxDD: ydd, partial: !!partial });
      base = v[k]; baseK = k; ypeak = v[k]; ydd = 0;
    }
  }
  let worst = null; for (const y of years) if (!worst || y.ret < worst.ret) worst = y;
  return { start, end, totalReturn: end / start - 1, cagr: yrs > 0 ? Math.pow(end / start, 1 / yrs) - 1 : 0, years: yrs,
    maxDD: mdd, ddPeak: dts[mp], ddTrough: dts[mt], ddRecovered: rec, vol: sd * Math.sqrt(252), sharpe: sd > 0 ? mean / sd * Math.sqrt(252) : 0,
    worstYear: worst ? worst.ret : null, worstYearLabel: worst ? worst.year + (worst.partial ? '*' : '') : null, byYear: years };
}

function computeMetrics(res, data) {
  const c = curveStats(res.dates, res.equity, data), L = res.equity.length;
  let expo = 0, stockExpo = 0, daysIn = 0, maxPos = 0, minCash = Infinity;
  for (let k = 0; k < L; k++) {
    const e = res.equity[k];
    if (e > 0) { expo += (e - res.cash[k]) / e; stockExpo += res.invested[k] / e; }
    if (res.positions[k] > 0) daysIn++;
    if (res.positions[k] > maxPos) maxPos = res.positions[k];
    if (res.cash[k] < minCash) minCash = res.cash[k];
  }
  // orders per calendar week (every fill is one order the owner places, including SPY parking)
  const weekOf = d => data && data.index.has(d) ? data.week[data.index.get(d)] : d;
  const weeks = new Set(res.dates.slice(1).map(weekOf)), perWeek = new Map(), perWeekStrat = new Map();
  for (const f of res.fills) { const w = weekOf(f.date); perWeek.set(w, (perWeek.get(w) || 0) + 1); if (f.kind !== 'park') perWeekStrat.set(w, (perWeekStrat.get(w) || 0) + 1); }
  const nW = Math.max(1, weeks.size);
  let busiest = 0, busiestWeek = null; for (const [w, x] of perWeek) if (x > busiest) { busiest = x; busiestWeek = w; }
  const rt = res.roundTrips, rets = rt.map(r => r.ret), days = rt.map(r => r.days);
  let worst = null, best = null; for (const r of rt) { if (!worst || r.ret < worst.ret) worst = r; if (!best || r.ret > best.ret) best = r; }
  const fillsStrat = res.fills.filter(f => f.kind !== 'park');
  const sum = a => a.reduce((x, y) => x + y, 0);
  return Object.assign({}, c, {
    exposure: expo / L, stockExposure: stockExpo / L, daysInvested: daysIn / L, maxPositions: maxPos, minCash,
    fills: res.fills.length, fillsStrategy: fillsStrat.length, buys: fillsStrat.filter(f => f.side === 'buy').length, sells: fillsStrat.filter(f => f.side === 'sell').length,
    parkFills: res.fills.length - fillsStrat.length, skippedBuys: res.skips.filter(s => s.type === 'buy').length, skippedSells: res.skips.filter(s => s.type === 'sell').length,
    weeks: nW, tradesPerWeek: res.fills.length / nW, tradesPerWeekStrategy: fillsStrat.length / nW, busiestWeek: busiest, busiestWeekOf: busiestWeek,
    busiestWeekStrategy: Math.max(0, ...perWeekStrat.values()), signalDays: res.signals.length,
    roundTrips: rt.length, winRate: rt.length ? rets.filter(r => r > 0).length / rt.length : null,
    avgTradeReturn: rt.length ? sum(rets) / rt.length : null, medianTradeReturn: median(rets),
    avgHoldDays: rt.length ? sum(days) / rt.length : null, medianHoldDays: median(days),
    worstTrade: worst ? { t: worst.t, ret: worst.ret, open: worst.open, close: worst.close } : null,
    bestTrade: best ? { t: best.t, ret: best.ret, open: best.open, close: best.close } : null,
    openAtEnd: res.openPositions.length, openAtEndValue: sum(res.openPositions.map(p => p.value)),
    worstOpen: res.openPositions.length ? res.openPositions.reduce((a, b) => (b.ret < a.ret ? b : a)) : null,
    // Closed trades only flatter a strategy that never sells its losers: the same stats with every
    // position still open at the end counted as a trade, marked at the last close.
    winRateAll: rt.length + res.openPositions.length ? (rets.filter(r => r > 0).length + res.openPositions.filter(p => p.ret > 0).length) / (rt.length + res.openPositions.length) : null,
    worstTradeAll: (() => { let w = worst ? { t: worst.t, ret: worst.ret, open: worst.open, close: worst.close } : null;
      for (const p of res.openPositions) if (!w || p.ret < w.ret) w = { t: p.t, ret: p.ret, open: p.since, close: null, stillOpen: true }; return w; })(),
    alerts: res.alerts.length, fees: res.totalFees
  });
}

function yearTable(res, data) {
  const s = res.metrics.byYear, b = res.benchmark ? res.benchmark.byYear : [];
  const fillsBy = {}; for (const f of res.fills) { const y = f.date.slice(0, 4); fillsBy[y] = (fillsBy[y] || 0) + 1; }
  return s.map((y, k) => ({ year: y.year, partial: y.partial, ret: y.ret, maxDD: y.maxDD, spy: b[k] ? b[k].ret : null, spyMaxDD: b[k] ? b[k].maxDD : null, fills: fillsBy[y.year] || 0 }));
}

// Runs the strategy on several splits (default TRAIN, TEST, FULL). Data is loaded and indicators cached once.
function runSplits(strategy, opts, splits) {
  const out = {};
  for (const sp of splits || ['train', 'test', 'full']) out[sp] = run(strategy, Object.assign({}, opts, { split: sp }));
  return out;
}

// A compact, JSON-friendly summary of a run (no daily arrays).
function summarize(r) {
  const m = r.metrics, b = r.benchmark;
  const pick = (o, ks) => { const x = {}; for (const k of ks) x[k] = o[k]; return x; };
  return {
    strategy: r.strategy, params: r.params, split: r.split, from: r.from, to: r.to, startDate: r.startDate, fill: r.fill, costs: r.costs, universe: r.universe, park: r.park,
    metrics: pick(m, ['start', 'end', 'totalReturn', 'cagr', 'maxDD', 'ddPeak', 'ddTrough', 'ddRecovered', 'worstYear', 'worstYearLabel', 'vol', 'sharpe', 'exposure', 'stockExposure', 'daysInvested',
      'fills', 'fillsStrategy', 'buys', 'sells', 'parkFills', 'skippedBuys', 'tradesPerWeek', 'tradesPerWeekStrategy', 'busiestWeek', 'busiestWeekOf', 'roundTrips', 'winRate',
      'avgTradeReturn', 'medianTradeReturn', 'avgHoldDays', 'medianHoldDays', 'worstTrade', 'bestTrade', 'winRateAll', 'worstTradeAll', 'openAtEnd', 'openAtEndValue', 'maxPositions', 'minCash', 'alerts', 'fees']),
    spy: b ? pick(b, ['totalReturn', 'cagr', 'maxDD', 'ddPeak', 'ddTrough', 'worstYear', 'worstYearLabel', 'vol', 'sharpe']) : null,
    years: r.years, pending: r.pending
  };
}

// ---------------------------------------------------------------- text output
const pc = (x, d = 1, sign = false) => x == null || !isFinite(x) ? '-' : (sign && x > 0 ? '+' : '') + (x * 100).toFixed(d) + '%';
const pad = (s, n, left) => { s = String(s); return left ? s.padEnd(n) : s.padStart(n); };
function summaryTable(rows) {
  const H = [['SPLIT', 6, 1], ['PERIOD', 22, 1], ['TOTAL', 8], ['CAGR', 7], ['MAXDD', 7], ['WORSTYR', 13], ['VOL', 6], ['SHARPE', 6], ['INVEST', 6], ['FILLS', 6], ['/WK', 4], ['MAXWK', 5],
    ['WIN cl/all', 10], ['HOLD avg/med', 12], ['WORST TRADE (incl open)', 23], ['|', 1], ['SPY TOTAL', 9], ['SPY CAGR', 8], ['SPY DD', 7]];
  const lines = [H.map(([h, w, l]) => pad(h, w, l)).join(' ')];
  for (const { label, r } of rows) {
    const m = r.metrics, b = r.benchmark || {};
    const cells = [label, r.startDate + '..' + r.to, pc(m.totalReturn, 1, true), pc(m.cagr), pc(m.maxDD), (pc(m.worstYear) + ' ' + (m.worstYearLabel || '')).trim(), pc(m.vol), m.sharpe.toFixed(2),
      pc(m.exposure, 0), m.fills, m.tradesPerWeek.toFixed(1), m.busiestWeek,
      (m.winRate == null ? '-' : (m.winRate * 100).toFixed(0)) + '/' + (m.winRateAll == null ? '-' : (m.winRateAll * 100).toFixed(0)) + '%',
      m.avgHoldDays == null ? '-' : m.avgHoldDays.toFixed(0) + '/' + m.medianHoldDays.toFixed(0) + 'd',
      m.worstTradeAll ? pc(m.worstTradeAll.ret, 0) + ' ' + m.worstTradeAll.t + ' ' + m.worstTradeAll.open.slice(0, 7) + (m.worstTradeAll.stillOpen ? ' open' : '') : '-', '|',
      pc(b.totalReturn, 1, true), pc(b.cagr), pc(b.maxDD)];
    lines.push(cells.map((c, j) => pad(c, H[j][1], H[j][2])).join(' '));
  }
  return lines.join('\n');
}
function yearsText(r) {
  const lines = ['YEAR   ' + ['STRATEGY', 'MAXDD', 'SPY', 'SPY DD', 'FILLS'].map(h => pad(h, 9)).join('')];
  for (const y of r.years) lines.push(pad(y.year + (y.partial ? '*' : ''), 7, true) + [pc(y.ret, 1, true), pc(y.maxDD), pc(y.spy, 1, true), pc(y.spyMaxDD), y.fills].map(c => pad(c, 9)).join(''));
  return lines.join('\n');
}
function extrasText(r) {
  const m = r.metrics;
  return ['  ' + r.metrics.roundTrips + ' closed trades (win ' + pc(m.winRate, 0) + ', avg ' + pc(m.avgTradeReturn, 1, true) + ', median ' + pc(m.medianTradeReturn, 1, true) + ', best ' + (m.bestTrade ? pc(m.bestTrade.ret, 0, true) + ' ' + m.bestTrade.t : '-') + ', worst ' + (m.worstTrade ? pc(m.worstTrade.ret, 1) + ' ' + m.worstTrade.t : '-') + ')' +
    ', ' + m.openAtEnd + ' open at end ($' + m.openAtEndValue.toFixed(0) + (m.worstOpen ? ', worst ' + pc(m.worstOpen.ret, 0) + ' ' + m.worstOpen.t : '') + ')',
  '  fills ' + m.fills + ' (strategy ' + m.fillsStrategy + ': ' + m.buys + ' buys, ' + m.sells + ' sells; SPY parking ' + m.parkFills + '), skipped buys ' + m.skippedBuys + ', busiest week ' + m.busiestWeek + ' (' + (m.busiestWeekOf || '-') + ')' +
    ', time in stocks ' + pc(m.stockExposure, 0) + ' of money / ' + pc(m.daysInvested, 0) + ' of days, max ' + m.maxPositions + ' positions, costs $' + m.fees.toFixed(0) + ', alerts ' + m.alerts,
  '  max drawdown ' + pc(m.maxDD) + ' from ' + m.ddPeak + ' to ' + m.ddTrough + (m.ddRecovered ? ', recovered ' + m.ddRecovered : ', not recovered') + '; Sharpe ' + m.sharpe.toFixed(2) + ' vs SPY ' + (r.benchmark ? r.benchmark.sharpe.toFixed(2) : '-')
  ].join('\n');
}

// ---------------------------------------------------------------- CLI
function parseArgs(argv) {
  const a = { _: [] };
  for (let k = 0; k < argv.length; k++) {
    const x = argv[k];
    if (x.startsWith('--')) {
      const [key, inline] = x.slice(2).split(/=(.*)/s);
      const flag = ['json', 'trades', 'signals', 'stress', 'curve', 'years', 'no-years', 'help', 'fills'].includes(key);
      a[key] = inline !== undefined ? inline : flag ? true : argv[++k];
    } else a._.push(x);
  }
  return a;
}
const HELP = `Usage: node research/backtest.js <strategy> [options]
  <strategy>            a file (research/strategies/current.js) or a name in research/strategies (current, spy)
  --split S             train | test | full | all (default all = train, test and full)
  --from D --to D       custom period (YYYY-MM-DD), instead of --split
  --costs X             cost per trade side as a fraction (default 0.0005 = 0.05%)
  --fill M              open (default: next day's open) | close (next day's close) | sameclose (diagnostic)
  --stress              shortcut for --fill close --costs 0.002
  --universe U          sp500 (default) | sectors (11 sector funds + SPY) | SYM,SYM,...
  --params JSON         strategy parameters, e.g. '{"sellGain":15}'
  --park P              none (default) | spy (idle cash kept in SPY) | both (print both rows)
  --cash P              skip (default) | partial: what to do with a buy bigger than the cash
  --start-cash N        starting money (default 10000; 1 credit = 0.1% of it)
  --json                print JSON (summaries) instead of the table
  --trades              print every closed trade (and open positions) of each run
  --fills               print every fill (order) of each run
  --signals             print the orders the strategy gives at the last close (tomorrow's alert)
  --curve               with --json, include the daily equity curve`;

function main(argv) {
  const a = parseArgs(argv);
  if (a.help || !a._[0]) { console.log(HELP); return a.help ? 0 : 1; }
  const t0 = Date.now();
  const data = loadData();
  const tLoad = Date.now() - t0;
  const strat = loadStrategy(a._[0]);
  const base = { data, costs: a.costs != null ? +a.costs : DEFAULTS.costs, fill: a.fill || DEFAULTS.fill, universe: a.universe || 'sp500', cashPolicy: a.cash || 'skip' };
  if (a.stress) { base.fill = 'close'; if (a.costs == null) base.costs = 0.002; }
  if (a['start-cash']) base.startCash = +a['start-cash'];
  if (a.params) base.params = JSON.parse(a.params);
  if (a.from || a.to) { base.from = a.from; base.to = a.to; }
  const splits = a.from || a.to ? ['custom'] : !a.split || a.split === 'all' ? ['train', 'test', 'full'] : [a.split];
  const parks = !a.park || a.park === 'none' ? [false] : a.park === 'both' ? [false, 'SPY'] : ['SPY'];
  const rows = [];
  for (const sp of splits) for (const pk of parks) {
    const t1 = Date.now();
    const r = run(strat, Object.assign({}, base, sp === 'custom' ? {} : { split: sp }, { park: pk }));
    rows.push({ label: (sp === 'custom' ? 'custom' : sp) + (pk ? '+spy' : ''), r, ms: Date.now() - t1 });
  }
  const ms = Date.now() - t0;
  if (a.json) {
    const out = { strategy: strat.name, params: rows[0].r.params, fill: base.fill, costs: base.costs, universe: base.universe, dataEnd: data.dates[data.n - 1], droppedLastDay: data.source && data.source.droppedLastDay, runMs: ms, runs: {} };
    for (const { label, r } of rows) {
      const s = summarize(r);
      if (a.curve) s.curve = { dates: r.dates, equity: r.equity, cash: r.cash, invested: r.invested, parked: r.parked };
      if (a.trades) { s.roundTrips = r.roundTrips; s.openPositions = r.openPositions; }
      if (a.fills) s.fills = r.fills;
      if (a.signals) s.signals = r.pending;
      out.runs[label] = s;
    }
    console.log(JSON.stringify(out, null, 1));
    return 0;
  }
  const r0 = rows[0].r;
  console.log(strat.name + ' ' + JSON.stringify(r0.params));
  console.log('fill=' + r0.fill + ' costs=' + (r0.costs * 100).toFixed(2) + '% universe=' + r0.universe + ' (' + r0.universeSize + ') start=$' + r0.startCash + ' credit=$' + r0.credit +
    ' cash=' + r0.cashPolicy + ' | data to ' + data.dates[data.n - 1] + (data.source && data.source.droppedLastDay ? ' (dropped incomplete ' + data.source.droppedLastDay + ')' : '') +
    ' | load ' + tLoad + 'ms, runs ' + rows.map(x => x.ms + 'ms').join('/'));
  console.log(summaryTable(rows));
  for (const { label, r } of rows) { console.log(label + ':'); console.log(extrasText(r)); }
  if (!a['no-years']) {
    const w = rows.find(x => x.r.split === 'full') || rows[rows.length - 1];
    console.log('\nPer calendar year (' + w.label + ' run; * = partial year):');
    console.log(yearsText(w.r));
  }
  for (const { label, r } of rows) {
    if (a.trades) {
      console.log('\nClosed trades (' + label + '): open close symbol ret days invested exit');
      for (const t of r.roundTrips) console.log([t.open, t.close, t.t, pc(t.ret, 1, true), t.days, t.invested.toFixed(2), t.exit].join(' '));
      for (const p of r.openPositions) console.log([p.since, 'open', p.t, pc(p.ret, 1, true), p.days, p.invested.toFixed(2), 'still held'].join(' '));
    }
    if (a.fills) {
      console.log('\nFills (' + label + '): date signal side symbol $ price why');
      for (const f of r.fills) console.log([f.date, f.sigDate || '-', f.side, f.t, f.dollars.toFixed(2), f.price.toFixed(4), f.kind === 'order' ? (f.why || '') : f.kind + ': ' + (f.why || '')].join(' '));
    }
  }
  if (a.signals) {
    const r = rows[rows.length - 1].r;
    console.log('\nOrders from the close of ' + r.to + ' (to place for the next open):');
    if (!r.pending.length) console.log('  none');
    for (const o of r.pending) console.log('  ' + (o.type === 'buy' ? 'Buy ' + (o.credits != null ? o.credits + ' credits' : o.allCash ? 'with all cash' : '$' + o.dollars.toFixed(2)) + ' of ' + o.t
      : 'Sell ' + (o.all ? 'all' : o.fraction != null ? (o.fraction * 100).toFixed(0) + '%' : o.credits != null ? o.credits + ' credits' : '$' + o.dollars.toFixed(2)) + ' of ' + o.t) + (o.why ? '  (' + o.why + ')' : ''));
    for (const x of r.alerts.filter(x => x.date === r.to)) console.log('  Alert: ' + (x.t ? x.t + ': ' : '') + x.msg);
  }
  return 0;
}

module.exports = { loadData, makeData, truncateData, run, runSplits, summarize, computeMetrics, curveStats, loadStrategy, summaryTable, yearsText, median,
  LookAheadError, SPLITS, DEFAULTS, SECTOR_FUNDS, NON_STOCKS, _ind: { rollExt, smaOf, rsiOf, volOf } };

if (require.main === module) {
  try { process.exitCode = main(process.argv.slice(2)); }
  catch (e) { console.error((e && e.name === 'LookAheadError' ? 'LOOK-AHEAD: ' : 'Error: ') + (e && e.message)); process.exitCode = 2; }
}
