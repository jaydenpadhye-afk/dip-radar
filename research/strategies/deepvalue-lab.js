/* Family C research strategy: "deep drawdowns in solid companies", fully parameterised so it can be tuned
   on TRAIN. The candidate files deepvalue-a.js, deepvalue-b.js, ... are this file with fixed defaults.

   Decisions use the day's CLOSING prices; orders fill at the next open (or the next close in stress mode).

   Per stock:
   - FIRST BUY (entryCredits): the close is >= ddMin% below its highest close of the past hiDays trading days
     (the "old high"), and (optional) not more than ddMax% below it. Until a stock has hiDays of history the
     high of the history it has is used, once it has at least `warm` days.
     Optional quality checks, price only unless `safety` is set:
       ltMin:    the close is >= ltMin% above (or, if negative, not more than -ltMin% below) the close
                 ltDays trading days ago ("still in a long-run uptrend");
       volMax:   the stock's usual yearly swing (annualised volatility of the volDays daily returns that end
                 volAgo days before today) is <= volMax%;
       capMin:   its estimated market cap on the day ranks in the top (100-capMin)% of the universe;
       safety:   Dip Radar's safety filter ('current' / 'est': TODAY's fundamentals, look-ahead; 'off').
     Optional market / industry checks:
       mkt:      'any' | 'above200' (SPY above its 200-day average) | 'below200';
       spyDDMin: SPY itself >= spyDDMin% below its 52-week high (buy only in market sell-offs);
       spyDDMax: skip if SPY is >= spyDDMax% below its 52-week high;
       indDDMax: skip if the median of the other stocks in its industry is >= indDDMax% below their 52-week highs.
     Optional turn confirmation (turn): null | 'up' (closed up on the day) | 'bounce' (>= bounce% above its
       lowest close of the past 10 days) | 'sma5' (close above its 5-day average).
     When there are more candidates than money or free slots (maxPos), `rank` picks: 'deep' (deepest first),
     'shallow', 'lt' (strongest long-run trend first), 'vol' (calmest first), 'cap' (largest first).
   - EXTRA BUYS (addCredits): each further addStep% fall below the last buy's close, up to maxAdds.
   - SELL ALL when the first of these happens (each optional):
       tgtFrac:  close >= tgtFrac x the old high measured at the first buy (e.g. 0.9 = back to 90% of it);
       gain:     close >= gain% above the average price paid;
       maxDays:  held maxDays trading days since the first buy;
       stop:     close <= stop% below the average price paid (only after all extra buys if stopAfterAdds);
       trail:    close <= trail% below the highest close since the first buy, once that peak was trailAfter% above
                 the average price paid.
     After a sale the stock waits `cool` trading days before a new first buy.
   - sizing 'fixed': credits are credits of the starting money ($10 each). 'equity': the credit counts are
     multiplied by (account value / starting money) and rounded, so positions grow with the account.
   Ladder prices ("last buy") are the decision closes. Idle cash can be kept in SPY with the backtester's
   park option (park: 'SPY'); the strategy then sizes with buyingPower (cash + SPY, with a small haircut). */
'use strict';
const DEFAULTS = {
  hiDays: 252, warm: 60, ddMin: 30, ddMax: null,
  ltDays: 504, ltMin: null, volDays: 252, volAgo: 0, volMax: null, capMin: null,
  safety: 'off', smallPct: 20,
  mkt: 'any', spyDDMin: null, spyDDMax: null, indDDMax: null,
  turn: null, bounce: 3,
  entryCredits: 50, addCredits: 50, addStep: 10, maxAdds: 0,
  maxPos: 20, rank: 'deep', sizing: 'fixed',
  tgtFrac: 0.9, gain: null, maxDays: null, stop: null, stopAfterAdds: false, trail: null, trailAfter: 0,
  cool: 21, parkHaircut: 0.98
};
module.exports = {
  name: 'deepvalue-lab',
  description: 'Family C: deep drawdowns from the 52-week high, staged entries, recovery exits (research).',
  defaults: DEFAULTS,
  create(p, env) {
    const st = Object.create(null);
    const parkSpy = !!(env && env.park);
    const EPS = 1e-9;
    const safeOpts = { mode: p.safety, smallPct: p.smallPct };
    // The old high: the highest close of the past hiDays days, or of the history there is (>= warm days).
    const highOf = (ctx, t) => {
      const h = ctx.highestClose(t, p.hiDays);
      if (h != null) return h;
      if (!p.warm) return null;
      let m = null, k = 0;
      for (let a = 0; a < p.hiDays && a <= ctx.index; a++) { const c = ctx.close(t, a); if (c == null) break; k++; if (m == null || c > m) m = c; }
      return k >= p.warm ? m : null;
    };
    const annVol = (ctx, t) => { const v = ctx.vol(t, p.volDays, p.volAgo); return v == null ? null : v * Math.sqrt(252); };
    return {
      onDay(ctx) {
        const i = ctx.index, pf = ctx.portfolio;
        const mult = p.sizing === 'equity' ? pf.equity / ctx.startCash : 1;
        const cr = c => Math.max(1, Math.round(c * mult));
        let cash = pf.cash + pf.parked * p.parkHaircut;
        const sells = [], buys = [];
        let held = 0;
        // ---- held stocks: forget skipped first buys, then exits, then extra buys
        for (const t in st) {
          const x = st[t];
          if (x.ph !== 'held') continue;
          const q = ctx.position(t);
          if (i > x.ordIdx && !q) { st[t] = { ph: 'idle', coolUntil: i + p.cool }; continue; }
          if (!q) { held++; continue; } // first buy ordered today or still unfilled: counts as a slot
          const c = ctx.close(t);
          if (c == null) { held++; continue; }
          if (c > x.peak) x.peak = c;
          const days = i - q.firstIndex;
          let why = null;
          if (p.tgtFrac != null && c >= x.ref * p.tgtFrac - EPS) why = 'Sell: back to ' + Math.round(p.tgtFrac * 100) + '% of its old high';
          else if (p.gain != null && c >= q.avgPrice * (1 + p.gain / 100) - EPS) why = 'Sell: ' + p.gain + '% above the average price paid';
          else if (p.maxDays != null && days >= p.maxDays) why = 'Sell: time limit (' + p.maxDays + ' trading days)';
          else if (p.stop != null && (!p.stopAfterAdds || x.adds >= p.maxAdds) && c <= q.avgPrice * (1 - p.stop / 100) + EPS) why = 'Sell: stop, ' + p.stop + '% below the average price paid';
          else if (p.trail != null && x.peak >= q.avgPrice * (1 + p.trailAfter / 100) && c <= x.peak * (1 - p.trail / 100) + EPS) why = 'Sell: ' + p.trail + '% below its highest close since buying';
          if (why) {
            sells.push({ type: 'sell', t, all: true, why });
            cash += q.shares * c * (1 - ctx.costs) * 0.98;
            st[t] = { ph: 'idle', coolUntil: i + p.cool };
            continue;
          }
          held++;
          if (x.adds < p.maxAdds && c <= x.last * (1 - p.addStep / 100) + EPS) {
            const n = cr(p.addCredits), d = n * ctx.credit;
            x.adds++; x.last = c; // a step that cannot be paid still counts (like the live engine)
            if (cash >= d - EPS) { cash -= d; buys.push({ type: 'buy', t, credits: n, why: 'Extra buy ' + x.adds + ' of ' + p.maxAdds + ': ' + p.addStep + '% below the last buy' }); }
          }
        }
        // ---- first buys
        const slots = p.maxPos == null ? Infinity : p.maxPos - held;
        if (slots > 0) {
          let mktOk = true;
          if (p.mkt !== 'any' || p.spyDDMin != null || p.spyDDMax != null) {
            const r = ctx.regime();
            if (p.mkt === 'above200' && r.spyAbove200 === false) mktOk = false;
            if (p.mkt === 'below200' && r.spyAbove200 !== false) mktOk = false;
            const sdd = r.spyDrawdown == null ? 0 : r.spyDrawdown * 100;
            if (p.spyDDMin != null && sdd > -p.spyDDMin + EPS) mktOk = false;
            if (p.spyDDMax != null && sdd <= -p.spyDDMax + EPS) mktOk = false;
          }
          const cands = [];
          if (mktOk) for (const t of ctx.universe) {
            if (t === 'SPY' && parkSpy) continue;
            const x = st[t];
            if (x && x.ph === 'held') continue;
            if (x && x.coolUntil != null && i < x.coolUntil) continue;
            const c = ctx.close(t);
            const h = highOf(ctx, t);
            if (c == null || h == null) continue;
            const dd = (c / h - 1) * 100;
            if (dd > -p.ddMin + EPS) continue;
            if (p.ddMax != null && dd <= -p.ddMax) continue;
            let lt = null;
            if (p.ltMin != null || p.rank === 'lt') {
              const r = ctx.ret(t, p.ltDays);
              if (r == null) { if (p.ltMin != null) continue; } else lt = r * 100;
              if (p.ltMin != null && lt < p.ltMin - EPS) continue;
            }
            let v = null;
            if (p.volMax != null || p.rank === 'vol') {
              v = annVol(ctx, t);
              if (v == null) { if (p.volMax != null) continue; } else if (p.volMax != null && v * 100 > p.volMax + EPS) continue;
            }
            if (p.capMin != null && ctx.isStock(t)) { const cp = ctx.capPercentile(t); if (cp == null || cp * 100 < p.capMin) continue; }
            if (p.safety !== 'off' && !ctx.safe(t, safeOpts)) continue;
            if (p.indDDMax != null && ctx.isStock(t)) { const m = ctx.industryMedian(t, 'drawdown', 252); if (m != null && m * 100 <= -p.indDDMax + EPS) continue; }
            if (p.turn === 'up') { const y = ctx.close(t, 1); if (y == null || c <= y) continue; }
            else if (p.turn === 'bounce') { const lo = ctx.lowestClose(t, 10); if (lo == null || c < lo * (1 + p.bounce / 100) - EPS) continue; }
            else if (p.turn === 'sma5') { const s5 = ctx.sma(t, 5); if (s5 == null || c <= s5) continue; }
            const key = p.rank === 'deep' ? dd : p.rank === 'shallow' ? -dd : p.rank === 'lt' ? -(lt == null ? -1e9 : lt) : p.rank === 'vol' ? (v == null ? 1e9 : v) : p.rank === 'cap' ? -(ctx.capEst(t) || 0) : dd;
            cands.push({ t, c, h, dd, key });
          }
          cands.sort((a, b) => a.key - b.key || (a.t < b.t ? -1 : 1));
          let free = slots;
          for (const k of cands) {
            if (free <= 0) break;
            const n = cr(p.entryCredits), d = n * ctx.credit;
            if (cash < d - EPS) break;
            cash -= d; free--;
            buys.push({ type: 'buy', t: k.t, credits: n, why: 'First buy: ' + (-k.dd).toFixed(1) + '% below its 1-year high' });
            st[k.t] = { ph: 'held', ordIdx: i, ref: k.h, last: k.c, adds: 0, peak: k.c };
          }
        }
        return sells.concat(buys);
      }
    };
  }
};
