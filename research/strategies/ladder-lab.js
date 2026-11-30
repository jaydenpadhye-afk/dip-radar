/* Family A research strategy: "dip from a recent high, with laddered extra buys" (the current Mega Dip idea),
   with every rule a parameter so it can be tuned on TRAIN. The candidate files ladder-a.js, ladder-b.js, ...
   are this file with fixed defaults.

   Decisions use the day's CLOSING prices; orders fill at the next open (or the next close in stress mode).

   Per stock:
   - FIRST BUY (entryCredits): the stock closes >= entryDrop% below its highest close of the previous `window`
     trading days, and (optional) >= belowAvg% below its average close of the previous avgDays days. Skipped when
     (optional) SPY is >= mktMax% below its own `window`-day high, (optional) the median of the other stocks in
     its industry is >= indMax% below theirs, (optional) SPY is below its 200-day average (regime 'above200'),
     (optional) the stock fails the safety filter, or (optional) we already hold maxPos stocks.
     When there are more first buys than money or free slots, the deepest dips go first (rank 'drop').
   - EXTRA BUYS (stepCredits): each further `step`% fall below the last buy's close, up to maxSteps.
   - BUY-BACK (reCredits, optional): after rising `recover`% above the lowest buy, falling back to it.
   - After maxSteps extra buys: "Generational" alert, no more automatic buys (sell rules still apply).
   - SELL ALL when the first of these happens (each optional):
       sellGain: close >= sellGain% above the average price paid;
       sellPeak: close >= the old high the first buy was measured from, minus sellPeak% (0 = back at the old high);
       trail:    close <= trail% below the highest close since the first buy (only once the position was
                 trailAfter% up on the average price, if trailAfter is set);
       stopLoss: close <= stopLoss% below the average price paid;
       maxDays:  held maxDays trading days since the first buy.
     After a sale the stock waits `cooldown` trading days before a new first buy.
   - Idle cash in SPY is a RUN option of the backtester (--park spy / park:'SPY'); `park` here only records
     what a candidate was designed for.
   - sizing 'fixed': credits are credits of the starting money ($10 each). 'equity': the credit counts are
     multiplied by (account value / starting money) and rounded, so positions grow with the account.
   Ladder prices ("last buy", "lowest buy") are the decision closes, as in the live engine. */
'use strict';
const DEFAULTS = {
  window: 7, entryDrop: 10, avgDays: 30, belowAvg: 5,
  mktMax: 2, indMax: 5, regime: null, vixMax: null,
  entryCredits: 5, step: 5, stepCredits: 8, maxSteps: 4,
  buyback: true, recover: 10, reCredits: 10, reStepCredits: 15,
  sellGain: 15, sellPeak: null, trail: null, trailAfter: null, stopLoss: null, maxDays: null,
  cooldown: null, maxPos: null, rank: 'drop', sizing: 'fixed', confirm: false,
  safety: 'current', smallPct: 20, needProfit: true, minCov: 3, minCovUtility: 2, maxDE: null,
  sellHaircut: 0.98, genAlert: true,
  park: null // documentation only: 'SPY' = this rule set is meant to run with idle cash in SPY (--park spy)
};
module.exports = {
  name: 'ladder-lab',
  description: 'Family A: dip from a recent high + laddered extra buys, fully parameterised (research).',
  defaults: DEFAULTS,
  create(p, env) {
    if (p.park && env && !env.park && !process.env.LADDER_QUIET) process.stderr.write('note: these rules are designed to keep idle cash in ' + p.park + ' (run with --park spy)\n');
    const st = Object.create(null);
    const cooldown = p.cooldown == null ? p.window : p.cooldown;
    const safeOpts = { mode: p.safety, smallPct: p.smallPct, needProfit: p.needProfit, minCov: p.minCov, minCovUtility: p.minCovUtility, maxDE: p.maxDE };
    const EPS = 1e-6;
    return {
      onDay(ctx) {
        const i = ctx.index, pf = ctx.portfolio;
        const mult = p.sizing === 'equity' ? pf.equity / ctx.startCash : 1;
        const cr = c => Math.max(1, Math.round(c * mult));
        const sells = [], steps = [], entries = [], alerts = [];
        let cash = pf.buyingPower, held = 0;
        for (const t in st) {
          const x = st[t];
          if (x.ph === 'idle') continue;
          // The first buy was skipped (no money / no price) or the stock was delisted: forget it.
          if (i > x.ordIdx && !ctx.position(t)) { st[t] = { ph: 'idle', coolUntil: x.coolUntil }; continue; }
          held++;
        }
        // ----- sells and ladder steps for what we hold
        for (const t in st) {
          const x = st[t];
          if (x.ph === 'idle') continue;
          const q = ctx.position(t), price = ctx.close(t);
          if (!q || price == null) continue;
          if (price > x.hi) x.hi = price;
          let why = null;
          const avg = q.avgPrice;
          if (p.stopLoss != null && price <= avg * (1 - p.stopLoss / 100) + EPS) why = 'Sell: stop-loss, ' + p.stopLoss + '% below the average price paid';
          else if (p.sellGain != null && price >= avg * (1 + p.sellGain / 100) - EPS) why = 'Sell: ' + p.sellGain + '% above the average price paid';
          else if (p.sellPeak != null && price >= x.peak * (1 - p.sellPeak / 100) - EPS) why = p.sellPeak ? 'Sell: within ' + p.sellPeak + '% of its old high' : 'Sell: back at its old high';
          else if (p.trail != null && (p.trailAfter == null || x.hi >= avg * (1 + p.trailAfter / 100)) && price <= x.hi * (1 - p.trail / 100) + EPS) why = 'Sell: ' + p.trail + '% below its highest close since the first buy';
          else if (p.maxDays != null && q.daysHeld >= p.maxDays) why = 'Sell: held ' + p.maxDays + ' trading days';
          if (why) {
            sells.push({ type: 'sell', t, all: true, why });
            cash += q.value * (1 - ctx.costs) * p.sellHaircut;
            st[t] = { ph: 'idle', coolUntil: i + cooldown };
            held--;
            continue;
          }
          if (x.ph !== 'active' || i <= x.ordIdx) continue;
          if (price >= x.low * (1 + p.recover / 100) - EPS) x.armed = true;
          if (x.steps < p.maxSteps && price <= x.last * (1 - p.step / 100) + EPS) {
            steps.push({ type: 'buy', t, credits: cr(x.re ? p.reStepCredits : p.stepCredits), why: 'Extra buy ' + (x.steps + 1) + ' of ' + p.maxSteps + ': ' + p.step + '% below the last buy' });
            x.last = price; x.low = Math.min(x.low, price); x.steps++; x.armed = false;
            if (x.steps >= p.maxSteps) {
              x.ph = 'gen';
              if (p.genAlert) alerts.push({ type: 'alert', t, msg: 'Generational dip: ' + p.maxSteps + ' extra buys done, ' + ((price / x.peak - 1) * 100).toFixed(1) + '% below its old high. Manual decision.' });
            }
          } else if (p.buyback && x.armed && price <= x.low + EPS) {
            steps.push({ type: 'buy', t, credits: cr(p.reCredits), why: 'Buy-back: back at its lowest buy price' });
            x.re = true; x.armed = false; x.last = price; x.low = price;
          }
        }
        // ----- market-wide filters for first buys
        let mktOk = true;
        if (p.mktMax != null) { const m = ctx.dropFromHigh('SPY', p.window); if (m != null && m * 100 <= -p.mktMax + EPS) mktOk = false; }
        if (mktOk && (p.regime || p.vixMax != null)) {
          const rg = ctx.regime();
          if (p.regime === 'above200' && rg.spyAbove200 === false) mktOk = false;
          if (p.regime === 'below200' && rg.spyAbove200 === true) mktOk = false;
          if (p.vixMax != null && rg.vix != null && rg.vix > p.vixMax) mktOk = false;
        }
        const cands = [];
        if (mktOk && (p.maxPos == null || held < p.maxPos)) {
          for (const t of ctx.universe) {
            const x = st[t];
            if (x && x.ph !== 'idle') continue;
            if (x && x.coolUntil != null && i < x.coolUntil) continue;
            const d = ctx.dropFromHigh(t, p.window);
            if (d == null || d * 100 > -p.entryDrop + EPS) continue;
            const price = ctx.close(t);
            if (p.confirm) { const y = ctx.close(t, 1); if (y == null || price <= y) continue; }
            if (p.belowAvg != null) { const a = ctx.sma(t, p.avgDays, 1); if (a == null || price > a * (1 - p.belowAvg / 100) + EPS) continue; }
            if (!ctx.safe(t, safeOpts)) continue;
            if (p.indMax != null) { const pm = ctx.industryMedian(t, 'dropFromHigh', p.window); if (pm != null && pm * 100 <= -p.indMax + EPS) continue; }
            cands.push({ t, d, price, cap: p.rank === 'cap' ? (ctx.capEst(t) || 0) : 0 });
          }
          if (p.rank === 'drop') cands.sort((a, b) => a.d - b.d || (a.t < b.t ? -1 : 1));
          else if (p.rank === 'cap') cands.sort((a, b) => b.cap - a.cap);
        }
        // ----- pay for steps first, then the first buys in rank order
        const buys = [];
        for (const o of steps) { const $ = o.credits * ctx.credit; if (cash >= $ - 1e-9) { cash -= $; buys.push(o); } }
        let slots = p.maxPos == null ? Infinity : p.maxPos - held;
        for (const c of cands) {
          if (slots <= 0) break;
          const credits = cr(p.entryCredits), $ = credits * ctx.credit;
          if (cash < $ - 1e-9) continue;
          cash -= $; slots--;
          buys.push({ type: 'buy', t: c.t, credits, why: 'First buy: ' + (-c.d * 100).toFixed(1) + '% below its ' + p.window + '-day high' });
          st[c.t] = { ph: 'active', ordIdx: i, last: c.price, low: c.price, hi: c.price, steps: 0, re: false, armed: false, peak: c.price / (1 + c.d) };
        }
        return sells.concat(buys, alerts);
      }
    };
  }
};
