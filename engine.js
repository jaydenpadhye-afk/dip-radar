/* Dip Radar rules engine.
   Used by both the website (to show the portfolios) and the daily GitHub job (to send alerts),
   so both always agree. It replays every trading day from config.startDate:
   - Mega Dip: automatic buys on a "ladder" when a safe company drops.
   - Generational: only buys/sells the person makes by hand (passed in as `events`). */
(function (root) {
  const median = a => { a = a.filter(v => v != null).sort((x, y) => x - y); if (!a.length) return null; const m = Math.floor(a.length / 2); return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };

  // Safety filter: which companies the Mega Dip is allowed to buy.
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
        { k: 'Debt', ok: x.de == null ? null : (x.de >= 0 && x.de <= cfg.maxDE) },
        { k: 'Interest', ok: x.cov == null ? null : x.cov >= cfg.minCov }
      ];
      const status = checks.some(c => c.ok === false) ? 'out' : checks.some(c => c.ok === null) ? 'unk' : 'safe';
      out[t] = { status, checks };
    }
    return out;
  }

  // % change from the highest close in the previous `w` trading days to day i.
  function dropFromHigh(arr, i, w) {
    if (!arr || arr[i] == null) return null;
    let h = null;
    for (let j = Math.max(0, i - w); j < i; j++) if (arr[j] != null) h = h == null ? arr[j] : Math.max(h, arr[j]);
    return h == null ? null : (arr[i] / h - 1) * 100;
  }

  function run(prices, info, cfg, events) {
    const D = (prices && prices.dates) || [], C = (prices && prices.c) || {};
    const saf = safety(info, cfg), s = (info && info.s) || {};
    const P = { mega: { cash: cfg.startCash.mega, pos: {}, log: [] }, gen: { cash: cfg.startCash.gen, pos: {}, log: [] } };
    const st = {}, alerts = [], blocked = [];
    const tickers = Object.keys(C).filter(t => t !== 'SPY');
    const groups = {};
    for (const t of tickers) { const ind = s[t] && s[t].ind; if (ind) (groups[ind] = groups[ind] || []).push(t); }
    const evs = (events || []).slice().sort((a, b) => a.day < b.day ? -1 : a.day > b.day ? 1 : a.n - b.n);
    let start = cfg.startDate ? D.findIndex(d => d >= cfg.startDate) : -1;
    if (start < 0) start = D.length; // not started yet
    const lastI = D.length - 1;

    function buy(p, t, credits, price, day, why) {
      const cost = credits * cfg.credit, pf = P[p];
      if (pf.cash < cost - 1e-9) { pf.log.push({ day, t, type: 'skip', credits, price, why: why + ' (not enough cash)' }); return false; }
      pf.cash -= cost;
      const q = pf.pos[t] || (pf.pos[t] = { sh: 0, cost: 0, first: day });
      q.sh += cost / price; q.cost += cost;
      pf.log.push({ day, t, type: 'buy', credits, amount: cost, price, why });
      return true;
    }
    function sell(p, t, price, day) {
      const q = P[p].pos[t]; if (!q) return;
      const value = q.sh * price;
      P[p].cash += value;
      P[p].log.push({ day, t, type: 'sell', amount: value, price, gain: (value / q.cost - 1) * 100, why: 'Sold by you' });
      delete P[p].pos[t];
    }
    const priceOn = (t, i) => { const a = C[t]; if (!a) return null; for (let j = i; j >= 0; j--) if (a[j] != null) return a[j]; return null; };

    let e = 0;
    for (let i = start; i < D.length; i++) {
      const day = D[i];
      const mkt = dropFromHigh(C.SPY, i, cfg.window);
      for (const t of tickers) {
        const price = C[t][i];
        if (price == null) continue;
        const x = st[t] || (st[t] = { ph: 'idle' });
        if (x.ph === 'idle') {
          if (!saf[t] || saf[t].status !== 'safe') continue;
          const d = dropFromHigh(C[t], i, cfg.window);
          if (d == null || d > -cfg.entryDrop + 1e-6) continue;
          const g = (s[t] && groups[s[t].ind]) || [];
          const peer = median(g.filter(u => u !== t).map(u => dropFromHigh(C[u], i, cfg.window)));
          const peerN = g.filter(u => u !== t && dropFromHigh(C[u], i, cfg.window) != null).length;
          if (mkt != null && mkt <= -cfg.mktMax + 1e-6) { if (i === lastI) blocked.push({ t, d, why: 'whole market down ' + mkt.toFixed(1) + '%' }); continue; }
          if (peerN >= 2 && peer <= -cfg.indMax + 1e-6) { if (i === lastI) blocked.push({ t, d, why: (s[t].ind || 'industry') + ' peers down ' + peer.toFixed(1) + '%' }); continue; }
          if (buy('mega', t, cfg.entryCredits, price, day, 'Entry: down ' + (-d).toFixed(1) + '% from its ' + cfg.window + '-day high'))
            st[t] = { ph: 'active', last: price, low: price, steps: 0, re: false, armed: false, entryDay: day, peak: price / (1 + d / 100) };
        } else if (x.ph === 'active') {
          if (price >= x.low * (1 + cfg.recover / 100) - 1e-6) x.armed = true;
          if (x.steps < cfg.maxSteps && price <= x.last * (1 - cfg.step / 100) + 1e-6) {
            const cr = x.re ? cfg.reStepCredits : cfg.stepCredits;
            if (buy('mega', t, cr, price, day, 'Add-on ' + (x.steps + 1) + ' of ' + cfg.maxSteps + ': down ' + cfg.step + '% from last buy')) {
              x.last = price; x.low = Math.min(x.low, price); x.steps++;
              if (x.steps >= cfg.maxSteps) { x.ph = 'gen'; x.genDay = day; x.genPrice = price; alerts.push({ t, day, price, drop: (price / x.peak - 1) * 100 }); }
            }
          } else if (x.armed && price <= x.low + 1e-6) {
            if (buy('mega', t, cfg.reCredits, price, day, 'Back at its lowest buy price (threshold)')) { x.re = true; x.armed = false; x.last = price; x.low = price; }
          }
        }
      }
      // The person's own buys and sells, applied at that day's closing price.
      while (e < evs.length && (evs[e].day <= day || i === lastI)) {
        const v = evs[e++], price = priceOn(v.t, i);
        if (price == null) continue;
        if (v.type === 'buy') buy(v.p, v.t, v.credits, price, day, 'Bought by you');
        else if (v.type === 'sell') { sell(v.p, v.t, price, day); if (v.p === 'mega') st[v.t] = { ph: 'idle' }; }
      }
    }
    const value = p => P[p].cash + Object.entries(P[p].pos).reduce((a, [t, q]) => a + q.sh * (priceOn(t, lastI) || 0), 0);
    return { P, st, alerts, blocked, saf, last: D[lastI] || null, started: start < D.length, value, priceOn: t => priceOn(t, lastI), dropFromHigh: t => dropFromHigh(C[t], lastI, cfg.window) };
  }

  const api = { run, safety, dropFromHigh, median };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.DipEngine = api;
})(this);
