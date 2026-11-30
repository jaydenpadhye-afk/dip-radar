/* FROZEN COPY of the old live engine (Mega Dip ladder + Generational + safety filter), kept only so
   research/backtest.js (safety filter) and research/test-backtest.js (current.js parity) still run.
   The live site and jobs use ../engine.js (Pullback Bounce). */
/* Dip Radar rules engine.
   Used by both the website (to show the portfolios) and the GitHub jobs (to buy and alert),
   so both always agree. It replays every price check from config.startDate, in order:
   each trading day's market-hours checks (data/intraday.json), then that day's close.
   - Mega Dip: automatic buys on a "ladder" when a safe company drops.
   - Generational: only buys/sells the person makes by hand (passed in as `events`).
   Everything that decides a past trade is stored with its date (prices, safety verdicts, news
   pauses, the person's decisions with the check they were made at), so replaying always gives
   the same history. */
(function (root) {
  const median = a => { a = a.filter(v => v != null).sort((x, y) => x - y); if (!a.length) return null; const m = Math.floor(a.length / 2); return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };
  // Check times sort as text: '09:45' < '15:52' < 'close' < '~' (end of day).
  const tmOf = v => (v == null || v === '' ? '~' : String(v));

  // Safety filter: which companies the Mega Dip is allowed to buy. Aim: big, profitable companies
  // that can easily pay their debts. Debt vs. net worth is optional (cfg.maxDE), because share
  // buybacks make it misleading; interest cover measures ability to pay directly. Banks, insurers and
  // other financial firms skip interest cover, since borrowing and lending is their business.
  // Regulated utilities normally run lower cover, so they get their own bar (cfg.minCovUtility).
  const FIN = /^(Banking|Financial Services|Insurance)$/;
  function safety(info, cfg) {
    const s = (info && info.s) || {};
    const caps = Object.values(s).filter(x => !x.gone).map(x => x.cap).filter(v => v != null).sort((a, b) => a - b);
    const cut = caps.length >= 50 && cfg.smallPct ? caps[Math.min(caps.length - 1, Math.floor(caps.length * cfg.smallPct / 100))] : null;
    const out = { cut };
    for (const t in s) {
      const x = s[t];
      const checks = [
        { k: 'Index', ok: !x.gone },
        { k: 'Size', ok: x.cap == null ? null : (cut == null ? true : x.cap >= cut) },
        { k: 'Profit', ok: !cfg.needProfit ? true : x.pm == null ? null : x.pm > 0 },
        { k: 'Debt', ok: cfg.maxDE == null ? true : x.de == null ? null : (x.de >= 0 && x.de <= cfg.maxDE) },
        // Negative cover on a profitable company means it earns more interest than it pays.
        // Missing cover on a profitable company usually means little or no debt (or a bank).
        { k: 'Interest', ok: FIN.test(x.ind || '') ? true : (x.cov == null || x.cov < 0) ? (x.pm == null ? null : x.pm > 0) : x.cov >= (x.ind === 'Utilities' && cfg.minCovUtility != null ? cfg.minCovUtility : cfg.minCov) }
      ];
      const status = checks.some(c => c.ok === false) ? 'out' : checks.some(c => c.ok === null) ? 'unk' : 'safe';
      out[t] = { status, checks };
    }
    return out;
  }
  // The space-separated list of safe tickers, as saved in info.verdicts by the evening scan.
  const safeList = (info, cfg) => { const s = safety(info, cfg); return Object.keys(s).filter(t => t !== 'cut' && s[t].status === 'safe').sort().join(' '); };

  // Highest close in the `w` trading days before close index i (i itself is not included).
  function highBefore(arr, i, w) {
    if (!arr) return null;
    let h = null;
    for (let j = Math.max(0, i - w); j < Math.min(i, arr.length); j++) if (arr[j] != null) h = h == null ? arr[j] : Math.max(h, arr[j]);
    return h;
  }
  // Does a move from `prev` to `now` look like a stock split (e.g. exactly half, a third, or 2/3)?
  // Returns the ratio (now/prev) if so. The rules ignore such a price; the evening scan only rescales
  // history once the split is confirmed.
  const SPLITS = [2, 3, 4, 5, 6, 8, 10, 15, 20, 25, 30, 40, 50, 1.5];
  function splitRatio(prev, now) {
    if (!(prev > 0) || !(now > 0)) return null;
    const r = now / prev;
    if (r > 0.7 && r < 1.4) return null;
    for (const n of SPLITS) for (const x of [1 / n, n]) if (Math.abs(r / x - 1) < 0.015) return x;
    return null;
  }
  // Last saved close before close index i.
  function prevClose(arr, i) {
    if (!arr) return null;
    for (let j = Math.min(i, arr.length) - 1; j >= 0; j--) if (arr[j] != null) return arr[j];
    return null;
  }
  // Average close over the `n` trading days before close index i, or null if there are fewer than `min`.
  function avgBefore(arr, i, n, min) {
    if (!arr) return null;
    let sum = 0, k = 0;
    for (let j = Math.max(0, i - n); j < Math.min(i, arr.length); j++) if (arr[j] != null) { sum += arr[j]; k++; }
    return k >= (min || 1) ? sum / k : null;
  }
  // % change of `price` from that high. dropFromHigh(arr, i, w) with no price uses arr[i].
  function dropFromHigh(arr, i, w, price) {
    const p = price === undefined ? (arr ? arr[i] : null) : price;
    if (p == null) return null;
    const h = highBefore(arr, i, w);
    return h == null ? null : (p / h - 1) * 100;
  }

  // Danger words in a stock's news pause automatic buys: from the check they were found at, until `until`.
  // flags[t] is a list of such pauses (an older file may hold a single one).
  function flagged(flags, t, day, tm) {
    const f = flags && flags[t];
    const list = Array.isArray(f) ? f : f ? [f] : [];
    let hit = null;
    for (const w of list) {
      if (!w || !w.day) continue;
      if (day < w.day || (day === w.day && tmOf(tm) < tmOf(w.tm))) continue;
      if (w.until && day > w.until) continue;
      if (!hit || w.day > hit.day) hit = w;
    }
    return hit;
  }

  function run(prices, info, cfg, events, intraday, flags) {
    const D = (prices && prices.dates) || [], C0 = (prices && prices.c) || {}, ID = intraday || {};
    // Confirmed stock splits (prices.splits[t] = [{day, ratio}]): prices from before a split are scaled
    // by its ratio, so a 2-for-1 split does not look like a 50% crash. Saved prices are never rewritten.
    const SPL = (prices && prices.splits) || {};
    const adj = (t, d) => { let f = 1; for (const x of SPL[t] || []) if (x && x.day > d && x.ratio > 0) f *= x.ratio; return f; };
    const C = {};
    for (const t in C0) C[t] = SPL[t] ? C0[t].map((v, j) => v == null ? null : v * adj(t, D[j])) : C0[t];
    const saf = safety(info, cfg), s = (info && info.s) || {};
    const P = { mega: { cash: cfg.startCash.mega, pos: {}, log: [] }, gen: { cash: cfg.startCash.gen, pos: {}, log: [] } };
    const st = {}, alerts = [], blocked = [], quiet = new Set();
    let ladderId = 0;

    // Every day with a saved close or with market-hours checks, in order. A day whose evening scan
    // failed still keeps its market-hours checks.
    const closeIdx = new Map(D.map((d, i) => [d, i]));
    const days = [...new Set([...D, ...Object.keys(ID).filter(d => Array.isArray(ID[d]) && ID[d].length)])].sort();
    // Number of saved closes before a day: the "previous N trading days" windows end there.
    const closesBefore = d => { let lo = 0, hi = D.length; while (lo < hi) { const m = (lo + hi) >> 1; if (D[m] < d) lo = m + 1; else hi = m; } return lo; };

    const tset = new Set(Object.keys(C));
    for (const d in ID) for (const pt of ID[d] || []) for (const t in ((pt && pt.p) || {})) tset.add(t);
    tset.delete('SPY');
    const tickers = [...tset];
    const groups = {};
    for (const t of tickers) { const ind = s[t] && s[t].ind; if (ind) (groups[ind] = groups[ind] || []).push(t); }

    // Safety verdicts in force over time (saved by the evening scan). Without any, today's numbers are used.
    const VS = ((info && Array.isArray(info.verdicts)) ? info.verdicts : []).filter(v => v && v.day && typeof v.safe === 'string')
      .map(v => ({ day: v.day, tm: tmOf(v.tm || 'close'), set: new Set(v.safe.split(/\s+/).filter(Boolean)) }))
      .sort((a, b) => a.day < b.day ? -1 : a.day > b.day ? 1 : a.tm < b.tm ? -1 : 1);
    const verdictAt = (day, tm) => { if (!VS.length) return null; let cur = VS[0]; for (const v of VS) { if (v.day < day || (v.day === day && v.tm <= tmOf(tm))) cur = v; else break; } return cur.set; };

    const evs = (events || []).filter(v => v && v.day && v.t).slice().sort((a, b) => a.day < b.day ? -1 : a.day > b.day ? 1 : tmOf(a.tm) < tmOf(b.tm) ? -1 : tmOf(a.tm) > tmOf(b.tm) ? 1 : (a.n || 0) - (b.n || 0));
    let start = cfg.startDate ? days.findIndex(d => d >= cfg.startDate) : -1;
    if (start < 0) start = days.length; // not started yet
    const lastI = days.length - 1;

    // Checks on day i: market-hours checks in time order, then the close (if saved).
    // p = prices the rules use; v = extra prices kept only for showing values during the day.
    const pointsOf = i => {
      const d = days[i], ci = closeIdx.get(d);
      const pts = (ID[d] || []).filter(p => p && p.p && p.tm && p.tm !== 'close').slice().sort((a, b) => a.tm < b.tm ? -1 : a.tm > b.tm ? 1 : 0)
        .map(p => ({ tm: p.tm, get: t => p.p[t] == null ? null : p.p[t] * adj(t, d), view: t => (p.p[t] != null ? p.p[t] : (p.v && p.v[t] != null ? p.v[t] : null)) == null ? null : (p.p[t] != null ? p.p[t] : p.v[t]) * adj(t, d) }));
      if (ci != null) { const get = t => C[t] ? (C[t][ci] == null ? null : C[t][ci]) : null; pts.push({ tm: 'close', get, view: get }); }
      return pts;
    };
    // Latest known price of t on day i, as of check time `tm` (default: end of day).
    const priceAt = (t, i, tm) => {
      const d = days[i], ci = closeIdx.get(d), upto = tmOf(tm);
      if (ci != null && upto >= 'close' && C[t] && C[t][ci] != null) return C[t][ci];
      let best = null, bt = '';
      for (const p of ID[d] || []) {
        if (!p || !p.p || !p.tm || p.tm > upto) continue;
        const v = p.p[t] != null ? p.p[t] : (p.v && p.v[t] != null ? p.v[t] : null);
        if (v != null && p.tm >= bt) { best = v; bt = p.tm; }
      }
      if (best != null) return best * adj(t, d);
      return prevClose(C[t], ci != null ? ci : closesBefore(d));
    };

    function buy(p, t, credits, price, day, tm, why, quietKey) {
      const cost = credits * cfg.credit, pf = P[p];
      if (!(price > 0) || !(credits > 0)) return false;
      if (pf.cash < cost - 1e-9) {
        // Log a skipped buy once, not at every check.
        if (!quietKey || !quiet.has(quietKey)) { if (quietKey) quiet.add(quietKey); pf.log.push({ day, tm, t, type: 'skip', credits, amount: cost, price, why: why + ' (not enough cash)' }); }
        return false;
      }
      pf.cash -= cost;
      const q = pf.pos[t] || (pf.pos[t] = { sh: 0, cost: 0, first: day });
      q.sh += cost / price; q.cost += cost;
      pf.log.push({ day, tm, t, type: 'buy', credits, amount: cost, price, why });
      return true;
    }
    function sell(p, t, price, day, tm, why) {
      const q = P[p].pos[t]; if (!q || !(price > 0)) return;
      const value = q.sh * price;
      P[p].cash += value;
      P[p].log.push({ day, tm, t, type: 'sell', amount: value, cost: q.cost, price, gain: (value / q.cost - 1) * 100, why: why || 'Sold by you', auto: !!why });
      delete P[p].pos[t];
    }

    // The person's own decisions. Each is applied right after the check it was made at, at the price
    // they saw (stored with the decision). Older decisions without a time count at the end of their day.
    let e = 0;
    function applyEvents(i, beforeTm) {
      const day = days[i];
      while (e < evs.length) {
        const v = evs[e];
        const due = v.day < day || (v.day === day && (beforeTm == null || tmOf(v.tm) < beforeTm)) || (beforeTm == null && i === lastI);
        if (!due) break;
        e++;
        const at = v.day <= day ? v.day : day;
        const price = v.price > 0 ? v.price * adj(v.t, v.day) : priceAt(v.t, i, v.day === day ? v.tm : undefined);
        if (price == null) continue;
        if (v.type === 'buy' && (v.p === 'gen' || v.p === 'mega')) buy(v.p, v.t, v.credits, price, at, v.tm || 'you', 'Bought by you');
        // Selling restarts the stock's ladder, after a cooling-off period (cfg.window trading days)
        // so a stock you just sold is not bought straight back.
        else if (v.type === 'sell') { sell(v.p, v.t, price, at, v.tm); if (v.p === 'mega') st[v.t] = { ph: 'idle', coolUntil: i + (cfg.window || 0) }; }
      }
    }

    for (let i = start; i < days.length; i++) {
      const day = days[i], pts = pointsOf(i), wi = closeIdx.has(day) ? closeIdx.get(day) : closesBefore(day);
      const dropAt = (t, price) => dropFromHigh(C[t], wi, cfg.window, price);
      pts.forEach((pt, k) => {
        applyEvents(i, pt.tm);
        const final = i === lastI && k === pts.length - 1, tm = pt.tm;
        const mkt = dropAt('SPY', pt.get('SPY'));
        const vset = verdictAt(day, tm);
        const isSafe = t => vset ? vset.has(t) : !!(saf[t] && saf[t].status === 'safe');
        for (const t of tickers) {
          const price = pt.get(t);
          if (price == null) continue;
          const x = st[t] || (st[t] = { ph: 'idle' });
          // Automatic sell (cfg.sell): sell the whole Mega Dip position once the dip has recovered.
          //   { peak: true }  -> back at the 7-day high it fell from when it was first bought
          //   { gain: N }     -> N% above the average price paid
          const q = cfg.sell && P.mega.pos[t];
          if (q && x.peak && (x.ph === 'active' || x.ph === 'gen') && !(prevClose(C[t], wi) && splitRatio(prevClose(C[t], wi), price))) {
            const avgPaid = q.cost / q.sh;
            const target = cfg.sell.peak ? x.peak : cfg.sell.gain != null ? avgPaid * (1 + cfg.sell.gain / 100) : null;
            if (target != null && price >= target - 1e-6) {
              sell('mega', t, price, day, tm, cfg.sell.peak ? 'Sold: back at its old high' : 'Sold: ' + cfg.sell.gain + '% above the average price paid');
              st[t] = { ph: 'idle', coolUntil: i + (cfg.window || 0) };
              continue;
            }
          }
          if (x.ph === 'gen') continue;
          const d = dropAt(t, price);
          const wouldAct = x.ph === 'active' ? (price <= x.last * (1 - cfg.step / 100) + 1e-6 || (x.armed && price <= x.low + 1e-6)) : (isSafe(t) && d != null && d <= -cfg.entryDrop + 1e-6);
          // Looks like a stock split that has not been adjusted for yet: ignore this price.
          const pc = prevClose(C[t], wi);
          if (splitRatio(pc, price)) { if (final && wouldAct && price < pc) blocked.push({ t, d, kind: 'split', why: 'The price moved like a stock split, so it is ignored for now' }); continue; }
          const fl = flagged(flags, t, day, tm);
          if (fl) { if (final && wouldAct) blocked.push({ t, d, kind: 'news', flag: fl, why: 'A headline mentions "' + fl.word + '". Automatic buys paused until ' + fl.until }); continue; }
          if (x.ph === 'idle') {
            if (!wouldAct) continue;
            if (x.coolUntil != null && i < x.coolUntil) continue; // recently sold by you
            // Spike check: a fall back to normal after a jump is not a dip. Must also be below the longer average.
            const avg = cfg.avgDays ? avgBefore(C[t], wi, cfg.avgDays, 1) : null;
            if (avg != null && price > avg * (1 - (cfg.belowAvg || 0) / 100) + 1e-6) { if (final) blocked.push({ t, d, kind: 'spike', why: 'Still close to its ' + cfg.avgDays + '-day average, so it looks like it is giving back a recent jump' }); continue; }
            const g = (s[t] && groups[s[t].ind]) || [];
            const pd = g.filter(u => u !== t).map(u => dropAt(u, pt.get(u)));
            const peer = median(pd), peerN = pd.filter(v => v != null).length;
            if (mkt != null && mkt <= -cfg.mktMax + 1e-6) { if (final) blocked.push({ t, d, kind: 'market', val: -mkt, why: 'The whole market fell ' + (-mkt).toFixed(1) + '% too' }); continue; }
            if (peerN >= 2 && peer <= -cfg.indMax + 1e-6) { if (final) blocked.push({ t, d, kind: 'industry', ind: s[t].ind, val: -peer, why: 'Most ' + (s[t].ind || 'industry') + ' stocks fell ' + (-peer).toFixed(1) + '% too' }); continue; }
            const id = ++ladderId;
            if (buy('mega', t, cfg.entryCredits, price, day, tm, 'First buy: ' + (-d).toFixed(1) + '% below its ' + cfg.window + '-day high', t + ':entry:' + day))
              st[t] = { ph: 'active', id, last: price, low: price, steps: 0, re: false, armed: false, entryDay: day, peak: price / (1 + d / 100) };
          } else if (x.ph === 'active') {
            if (price >= x.low * (1 + cfg.recover / 100) - 1e-6) x.armed = true;
            if (x.steps < cfg.maxSteps && price <= x.last * (1 - cfg.step / 100) + 1e-6) {
              const cr = x.re ? cfg.reStepCredits : cfg.stepCredits;
              const paid = buy('mega', t, cr, price, day, tm, 'Extra buy ' + (x.steps + 1) + ' of ' + cfg.maxSteps + ': ' + cfg.step + '% below the last buy', t + ':step:' + x.id + ':' + x.steps);
              // The step counts even when cash ran out, so the ladder (and the Generational alert) still moves on.
              x.last = price; x.low = Math.min(x.low, price); x.steps++; x.armed = false;
              if (x.steps >= cfg.maxSteps) { x.ph = 'gen'; x.genDay = day; x.genTm = tm; x.genPrice = price; alerts.push({ t, day, tm, price, paid, drop: (price / x.peak - 1) * 100 }); }
            } else if (x.armed && price <= x.low + 1e-6) {
              buy('mega', t, cfg.reCredits, price, day, tm, 'Buy-back: back at its lowest buy price', t + ':re:' + x.id + ':' + x.low);
              x.re = true; x.armed = false; x.last = price; x.low = price;
            }
          }
        }
      });
      applyEvents(i, null);
    }
    const now = t => lastI < 0 ? null : priceAt(t, lastI);
    const value = p => P[p].cash + Object.entries(P[p].pos).reduce((a, [t, q]) => a + q.sh * (now(t) || 0), 0);
    const lastPts = lastI < 0 ? [] : pointsOf(lastI);
    const lastDay = days[lastI] || null, lastWi = lastDay ? (closeIdx.has(lastDay) ? closeIdx.get(lastDay) : closesBefore(lastDay)) : 0;
    return {
      P, st, alerts, blocked, saf, days,
      last: lastDay, lastTm: lastPts.length ? lastPts[lastPts.length - 1].tm : null, started: start < days.length,
      value, priceOn: now,
      dropFromHigh: t => lastI < 0 ? null : dropFromHigh(C[t], lastWi, cfg.window, now(t)),
      safeNow: t => { const v = verdictAt(lastDay || '', '~'); return v ? v.has(t) : !!(saf[t] && saf[t].status === 'safe'); }
    };
  }

  const api = { run, safety, safeList, dropFromHigh, highBefore, avgBefore, median, flagged, splitRatio, prevClose };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.DipEngine = api;
})(this);
