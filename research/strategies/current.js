/* Reference strategy: the CURRENT Dip Radar "Mega Dip" rules (engine.js + config.json as of 2026-11-30),
   translated to the daily research model: every decision uses that day's CLOSING prices and the orders
   fill at the next day's open. News filters are not modelled (decisions are numbers only).

   Per stock, a ladder:
   - First buy (entryCredits = 5): the stock is "safe" (see `safety`), closes >= 10% below its highest close
     of the previous 7 trading days AND >= 5% below its average close of the previous 30 days, unless SPY is
     also >= 2% below its own 7-day high, or the median of the other stocks in its industry is >= 5% below theirs.
   - Extra buys (stepCredits = 8; 15 after a buy-back): each further 5% drop below the last buy's close, up to 4.
   - Buy-back (reCredits = 10): after rising 10% above the lowest buy, falling back to it.
   - After 4 extra buys the stock becomes a "Generational" manual alert: no more automatic buys.
   - Optional sell rule (off by default, like config.json): sellGain = N sells everything once the close is
     N% above the average price paid; sellPeak = true sells once the close is back at the 7-day high the
     first buy was measured from. After a sell, the stock waits `cooldown` (default 7) trading days.
   Ladder prices (the "last buy" and "lowest buy") are the decision closes, as in the live engine, which buys
   at the price it saw. A buy is only ordered if the money is there (cash, plus SPY when parking, minus the
   buys already ordered that day, plus the expected value of that day's sells); like the live engine, an
   extra buy that cannot be paid still counts as a step, while a first buy that cannot be paid leaves the
   stock untouched.

   safety: 'current' = the live filter on TODAY's fundamentals and market caps (look-ahead, optimistic),
           'est' = today's profit / interest numbers but size judged by the estimated market cap on the day,
           'off' = no filter. */
'use strict';
module.exports = {
  name: 'current',
  description: 'Current Mega Dip ladder rules (close signals, next-open fills).',
  defaults: {
    window: 7, entryDrop: 10, avgDays: 30, belowAvg: 5, entryCredits: 5,
    step: 5, stepCredits: 8, reCredits: 10, reStepCredits: 15, maxSteps: 4, recover: 10,
    mktMax: 2, indMax: 5,
    safety: 'current', smallPct: 20, needProfit: true, minCov: 3, minCovUtility: 2, maxDE: null,
    sellGain: null, sellPeak: false, cooldown: null
  },
  create(p) {
    const st = Object.create(null);
    const cooldown = p.cooldown == null ? p.window : p.cooldown;
    const sellOn = p.sellGain != null || p.sellPeak;
    const safeOpts = { mode: p.safety, smallPct: p.smallPct, needProfit: p.needProfit, minCov: p.minCov, minCovUtility: p.minCovUtility, maxDE: p.maxDE };
    let nextId = 0;
    return {
      onDay(ctx) {
        // A first buy that could not be filled after all: forget it, like the live engine's failed first buy.
        for (const s of ctx.recentSkips) {
          const x = st[s.t];
          if (s.type === 'buy' && s.tag && s.tag.kind === 'entry' && x && x.id === s.tag.id && !ctx.position(s.t)) st[s.t] = { ph: 'idle' };
        }
        const orders = [], i = ctx.index;
        let cash = ctx.portfolio.buyingPower;
        const pct = v => v == null ? null : v * 100;
        const mkt = pct(ctx.dropFromHigh('SPY', p.window));
        const buy = (t, credits, why, tag) => {
          const dollars = credits * ctx.credit;
          if (cash < dollars - 1e-9) return false;
          cash -= dollars;
          orders.push({ type: 'buy', t, credits, why, tag });
          return true;
        };
        for (const t of ctx.universe) {
          const price = ctx.close(t);
          const x = st[t] || (st[t] = { ph: 'idle' });
          const q = ctx.position(t);
          if (sellOn && q && x.peak && (x.ph === 'active' || x.ph === 'gen')) {
            const target = p.sellPeak ? x.peak : q.avgPrice * (1 + p.sellGain / 100);
            if (price >= target - 1e-6) {
              orders.push({ type: 'sell', t, all: true, why: p.sellPeak ? 'Sell: back at its old high' : 'Sell: ' + p.sellGain + '% above the average price paid' });
              cash += q.shares * price * (1 - ctx.costs);
              st[t] = { ph: 'idle', coolUntil: i + cooldown };
              continue;
            }
          }
          if (x.ph === 'gen') continue;
          const d = pct(ctx.dropFromHigh(t, p.window));
          if (x.ph === 'idle') {
            if (!(d != null && d <= -p.entryDrop + 1e-6)) continue;
            if (!ctx.safe(t, safeOpts)) continue;
            if (x.coolUntil != null && i < x.coolUntil) continue;
            const avg = ctx.sma(t, p.avgDays, 1); // average of the 30 closes before today
            if (avg == null || price > avg * (1 - p.belowAvg / 100) + 1e-6) continue;
            if (mkt != null && mkt <= -p.mktMax + 1e-6) continue;
            const peer = ctx.industryMedian(t, 'dropFromHigh', p.window);
            if (peer != null && peer * 100 <= -p.indMax + 1e-6) continue;
            const id = ++nextId;
            if (buy(t, p.entryCredits, 'First buy: ' + (-d).toFixed(1) + '% below its ' + p.window + '-day high', { kind: 'entry', id }))
              st[t] = { ph: 'active', id, last: price, low: price, steps: 0, re: false, armed: false, peak: price / (1 + d / 100) };
          } else if (x.ph === 'active') {
            if (price >= x.low * (1 + p.recover / 100) - 1e-6) x.armed = true;
            if (x.steps < p.maxSteps && price <= x.last * (1 - p.step / 100) + 1e-6) {
              buy(t, x.re ? p.reStepCredits : p.stepCredits, 'Extra buy ' + (x.steps + 1) + ' of ' + p.maxSteps + ': ' + p.step + '% below the last buy', { kind: 'step', id: x.id });
              x.last = price; x.low = Math.min(x.low, price); x.steps++; x.armed = false;
              if (x.steps >= p.maxSteps) { x.ph = 'gen'; orders.push({ type: 'alert', t, msg: 'Generational dip: 4 extra buys done, ' + ((price / x.peak - 1) * 100).toFixed(1) + '% below its old high. Manual decision.' }); }
            } else if (x.armed && price <= x.low + 1e-6) {
              buy(t, p.reCredits, 'Buy-back: back at its lowest buy price', { kind: 're', id: x.id });
              x.re = true; x.armed = false; x.last = price; x.low = price;
            }
          }
        }
        return orders;
      }
    };
  }
};
