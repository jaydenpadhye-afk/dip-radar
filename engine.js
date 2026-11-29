/* Dip Radar rules engine.
   Used by both the website (to show the portfolios) and the GitHub jobs (to buy and alert),
   so both always agree. It replays every price check from config.startDate, in order:
   each trading day's market-hours checks (data/intraday.json), then that day's close.
   - Mega Dip: automatic buys on a "ladder" when a safe company drops.
   - Generational: only buys/sells the person makes by hand (passed in as `events`). */
(function (root) {
  const median = a => { a = a.filter(v => v != null).sort((x, y) => x - y); if (!a.length) return null; const m = Math.floor(a.length / 2); return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };

  // Safety filter: which companies the Mega Dip is allowed to buy. Aim: big, profitable companies
  // that can easily pay their debts. Debt vs. net worth is optional (cfg.maxDE), because share
  // buybacks make it misleading; interest cover measures ability to pay directly. Banks, insurers and
  // other financial firms skip interest cover, since borrowing and lending is their business.
  // Regulated utilities normally run lower cover, so they get their own bar (cfg.minCovUtility).
  const FIN = /^(Banking|Financial Services|Insurance)$/;
  function safety(info, cfg) {
    const s = (info && info.s) || {};
    const caps = Object.values(s).map(x => x.cap).filter(v => v != null).sort((a, b) => a - b);
    const cut = caps.length >= 50 && cfg.smallPct ? caps[Math.min(caps.length - 1, Math.floor(caps.length * cfg.smallPct / 100))] : null;
    const out = { cut };
    for (const t in s) {
      const x = s[t];
      const checks = [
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

  // Highest close in the `w` trading days before day i (day i itself is not included).
  function highBefore(arr, i, w) {
    if (!arr) return null;
    let h = null;
    for (let j = Math.max(0, i - w); j < Math.min(i, arr.length); j++) if (arr[j] != null) h = h == null ? arr[j] : Math.max(h, arr[j]);
    return h;
  }
  // Does a move from `prev` to `now` look like a stock split (e.g. exactly half, a third, or 2/3)?
  // Returns the ratio (now/prev) if so. Real crashes almost never land within 1.5% of these.
  const SPLITS = [2, 3, 4, 5, 6, 8, 10, 15, 20, 25, 30, 40, 50, 1.5];
  function splitRatio(prev, now) {
    if (!(prev > 0) || !(now > 0)) return null;
    const r = now / prev;
    if (r > 0.7 && r < 1.4) return null;
    for (const n of SPLITS) for (const x of [1 / n, n]) if (Math.abs(r / x - 1) < 0.015) return x;
    return null;
  }
  // Last saved close before day i.
  function prevClose(arr, i) {
    if (!arr) return null;
    for (let j = Math.min(i, arr.length) - 1; j >= 0; j--) if (arr[j] != null) return arr[j];
    return null;
  }
  // Average close over the `n` trading days before day i, or null if there are fewer than `min`.
  function avgBefore(arr, i, n, min) {
    if (!arr) return null;
    let sum = 0, k = 0;
    for (let j = Math.max(0, i - n); j < Math.min(i, arr.length); j++) if (arr[j] != null) { sum += arr[j]; k++; }
    return k >= (min || 1) ? sum / k : null;
  }
  // % change of `price` from that high. Kept for older callers: dropFromHigh(arr, i, w) uses arr[i].
  function dropFromHigh(arr, i, w, price) {
    const p = price === undefined ? (arr ? arr[i] : null) : price;
    if (p == null) return null;
    const h = highBefore(arr, i, w);
    return h == null ? null : (p / h - 1) * 100;
  }

  // A stock is paused if danger words were found in its news: from that check, for cfg.flagDays calendar days.
  function flagged(flags, t, day, tm) {
    const f = flags && flags[t];
    if (!f || !f.day) return null;
    if (day < f.day || (day === f.day && String(tm) < String(f.tm || ''))) return null;
    if (f.until && day > f.until) return null;
    return f;
  }

  function run(prices, info, cfg, events, intraday, flags) {
    const D = (prices && prices.dates) || [], C = (prices && prices.c) || {}, ID = intraday || {};
    const saf = safety(info, cfg), s = (info && info.s) || {};
    const P = { mega: { cash: cfg.startCash.mega, pos: {}, log: [] }, gen: { cash: cfg.startCash.gen, pos: {}, log: [] } };
    const st = {}, alerts = [], blocked = [];
    // Days with a saved close, then any later day that so far only has market-hours checks.
    const days = D.slice();
    Object.keys(ID).filter(d => d > (D[D.length - 1] || '')).sort().forEach(d => days.push(d));
    const tset = new Set(Object.keys(C));
    for (const d in ID) for (const pt of ID[d] || []) for (const t in (pt.p || {})) tset.add(t);
    tset.delete('SPY');
    const tickers = [...tset];
    const groups = {};
    for (const t of tickers) { const ind = s[t] && s[t].ind; if (ind) (groups[ind] = groups[ind] || []).push(t); }
    const evs = (events || []).slice().sort((a, b) => a.day < b.day ? -1 : a.day > b.day ? 1 : a.n - b.n);
    let start = cfg.startDate ? days.findIndex(d => d >= cfg.startDate) : -1;
    if (start < 0) start = days.length; // not started yet
    const lastI = days.length - 1;
    const pointsOf = i => {
      const pts = (ID[days[i]] || []).filter(p => p && p.p && p.tm).slice().sort((a, b) => a.tm < b.tm ? -1 : 1).map(p => ({ tm: p.tm, get: t => p.p[t] == null ? null : p.p[t] }));
      if (i < D.length) pts.push({ tm: 'close', get: t => C[t] ? (C[t][i] == null ? null : C[t][i]) : null });
      return pts;
    };
    const dropAt = (t, i, price) => dropFromHigh(C[t], i, cfg.window, price);
    // Latest known price of t on day i: its close if saved, else the last market-hours check, else an earlier close.
    const priceAt = (t, i) => {
      if (i < D.length && C[t] && C[t][i] != null) return C[t][i];
      if (i >= D.length) { const pts = ID[days[i]] || []; let best = null, tm = ''; for (const p of pts) if (p && p.p && p.p[t] != null && p.tm >= tm) { best = p.p[t]; tm = p.tm; } if (best != null) return best; }
      const a = C[t]; if (!a) return null;
      for (let j = Math.min(i, a.length - 1); j >= 0; j--) if (a[j] != null) return a[j];
      return null;
    };

    function buy(p, t, credits, price, day, tm, why) {
      const cost = credits * cfg.credit, pf = P[p];
      if (pf.cash < cost - 1e-9) { pf.log.push({ day, tm, t, type: 'skip', credits, price, why: why + ' (not enough cash)' }); return false; }
      pf.cash -= cost;
      const q = pf.pos[t] || (pf.pos[t] = { sh: 0, cost: 0, first: day });
      q.sh += cost / price; q.cost += cost;
      pf.log.push({ day, tm, t, type: 'buy', credits, amount: cost, price, why });
      return true;
    }
    function sell(p, t, price, day) {
      const q = P[p].pos[t]; if (!q) return;
      const value = q.sh * price;
      P[p].cash += value;
      P[p].log.push({ day, t, type: 'sell', amount: value, price, gain: (value / q.cost - 1) * 100, why: 'Sold by you' });
      delete P[p].pos[t];
    }

    let e = 0;
    for (let i = start; i < days.length; i++) {
      const day = days[i], pts = pointsOf(i);
      pts.forEach((pt, k) => {
        const final = i === lastI && k === pts.length - 1, tm = pt.tm;
        const mkt = dropAt('SPY', i, pt.get('SPY'));
        for (const t of tickers) {
          const price = pt.get(t);
          if (price == null) continue;
          const x = st[t] || (st[t] = { ph: 'idle' });
          // Looks like a stock split that the evening scan has not adjusted for yet: ignore this price.
          if (splitRatio(prevClose(C[t], i), price)) { if (final && (x.ph === 'active' || (x.ph === 'idle' && saf[t] && saf[t].status === 'safe'))) blocked.push({ t, d: dropAt(t, i, price), why: 'price moved like a stock split, so it is ignored until history is adjusted' }); continue; }
          const fl = x.ph !== 'gen' && flagged(flags, t, day, tm);
          if (fl) {
            const d = dropAt(t, i, price);
            if (final && (x.ph === 'active' || (d != null && d <= -cfg.entryDrop + 1e-6))) blocked.push({ t, d, why: 'danger words in its news ("' + fl.word + '"), automatic buys paused until ' + fl.until });
            continue;
          }
          if (x.ph === 'idle') {
            if (!saf[t] || saf[t].status !== 'safe') continue;
            const d = dropAt(t, i, price);
            if (d == null || d > -cfg.entryDrop + 1e-6) continue;
            // Spike check: a fall back to normal after a jump is not a dip. Must also be below the longer average.
            const avg = cfg.avgDays ? avgBefore(C[t], i, cfg.avgDays, 1) : null;
            if (avg != null && price > avg * (1 - (cfg.belowAvg || 0) / 100) + 1e-6) { if (final) blocked.push({ t, d, why: 'only ' + Math.max(0, (1 - price / avg) * 100).toFixed(1) + '% below its ' + cfg.avgDays + '-day average, so probably giving back a recent jump' }); continue; }
            const g = (s[t] && groups[s[t].ind]) || [];
            const pd = g.filter(u => u !== t).map(u => dropAt(u, i, pt.get(u)));
            const peer = median(pd), peerN = pd.filter(v => v != null).length;
            if (mkt != null && mkt <= -cfg.mktMax + 1e-6) { if (final) blocked.push({ t, d, why: 'whole market down ' + mkt.toFixed(1) + '%' }); continue; }
            if (peerN >= 2 && peer <= -cfg.indMax + 1e-6) { if (final) blocked.push({ t, d, why: (s[t].ind || 'industry') + ' peers down ' + peer.toFixed(1) + '%' }); continue; }
            if (buy('mega', t, cfg.entryCredits, price, day, tm, 'Entry: down ' + (-d).toFixed(1) + '% from its ' + cfg.window + '-day high'))
              st[t] = { ph: 'active', last: price, low: price, steps: 0, re: false, armed: false, entryDay: day, peak: price / (1 + d / 100) };
          } else if (x.ph === 'active') {
            if (price >= x.low * (1 + cfg.recover / 100) - 1e-6) x.armed = true;
            if (x.steps < cfg.maxSteps && price <= x.last * (1 - cfg.step / 100) + 1e-6) {
              const cr = x.re ? cfg.reStepCredits : cfg.stepCredits;
              if (buy('mega', t, cr, price, day, tm, 'Add-on ' + (x.steps + 1) + ' of ' + cfg.maxSteps + ': down ' + cfg.step + '% from last buy')) {
                x.last = price; x.low = Math.min(x.low, price); x.steps++;
                if (x.steps >= cfg.maxSteps) { x.ph = 'gen'; x.genDay = day; x.genPrice = price; alerts.push({ t, day, tm, price, drop: (price / x.peak - 1) * 100 }); }
              }
            } else if (x.armed && price <= x.low + 1e-6) {
              if (buy('mega', t, cfg.reCredits, price, day, tm, 'Back at its lowest buy price (threshold)')) { x.re = true; x.armed = false; x.last = price; x.low = price; }
            }
          }
        }
      });
      // The person's own buys and sells, applied at that day's latest price.
      while (e < evs.length && (evs[e].day <= day || i === lastI)) {
        const v = evs[e++], price = priceAt(v.t, i);
        if (price == null) continue;
        if (v.type === 'buy') buy(v.p, v.t, v.credits, price, day, 'you', 'Bought by you');
        else if (v.type === 'sell') { sell(v.p, v.t, price, day); if (v.p === 'mega') st[v.t] = { ph: 'idle' }; }
      }
    }
    const now = t => lastI < 0 ? null : priceAt(t, lastI);
    const value = p => P[p].cash + Object.entries(P[p].pos).reduce((a, [t, q]) => a + q.sh * (now(t) || 0), 0);
    const lastPts = lastI < 0 ? [] : pointsOf(lastI);
    return { P, st, alerts, blocked, saf, last: days[lastI] || null, lastTm: lastPts.length ? lastPts[lastPts.length - 1].tm : null, started: start < days.length, value, priceOn: now, dropFromHigh: t => lastI < 0 ? null : dropAt(t, lastI, now(t)) };
  }

  const api = { run, safety, dropFromHigh, highBefore, avgBefore, median, flagged, splitRatio, prevClose };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.DipEngine = api;
})(this);
