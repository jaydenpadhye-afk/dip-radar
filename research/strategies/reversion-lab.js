/* Family B research lab: short-term mean reversion ("buy a quick pullback in a strong stock, sell the bounce").
   One configurable rule set; the candidate files (reversion-pullback.js, reversion-brakes.js,
   reversion-bounce.js, and the textbook reference reversion-rsi2.js) only fix its parameters.

   Every decision uses that day's CLOSE; orders fill at the next open (or next close in stress mode).

   Each day after the close:
   1. SELL ALL of a held stock when its exit fires (any of the enabled ones):
      - exitSma = n: the close is above its n-day average (classic "close > 5-day average" bounce exit);
        with exitSmaMinGain = x only if the close is also x% above the average price paid
      - exitRsi = x: RSI(rsiN) of the close is above x
      - exitUp = true: the close is higher than the day before (first up close)
      - exitGain = x: the close is x% above the average price paid
      - maxDays = n: held for n trading days (time stop)
      - stopLoss = x: the close is x% below the average price paid
   2. BUY the best-ranked new pullbacks, while there are free slots (slots = max positions at once):
      - trend filter: close above its trendDays-day average (trendDays 0 = off); optional trend2Days (e.g. 50)
      - pullback (all enabled conditions):
          rsiMax = x       RSI(rsiN) at or below x
          streak = n       n lower closes in a row
          dropDays/dropMin the close is >= dropMin% below the highest close of the dropDays days before
          belowSma = n     the close is below its n-day average
          nearLow = x      the close is within x% of the day's low
      - market filter (regime): 'none' | 'spy200' (SPY above its 200-day average) | 'spyDown' (SPY not more
        than mktMax% below its 7-day high)
      - indMax = x: skip when the median other stock of its industry is also >= x% below its indDays-day high
      - capMinPct = x: (survivorship check) skip stocks in the smallest x% by estimated market cap ON THAT DAY
      - safety: 'off' (default, no look-ahead) | 'est' | 'current' (Dip Radar's filter, today's fundamentals)
      - rank: 'rsi' (lowest RSI first) | 'drop' (biggest dropDays drop) | 'vol' (most volatile) | 'trend'
        (furthest above the trend average) | 'random' (control: proves whether the ranking/signal matters)
      - size: sizing 'equity' = 1/slots of the account's value at the close (shown as N credits);
        'fixed' = slotCredits credits each. A buy is only ordered if the money is there (cash + SPY parking +
        estimated proceeds of the day's sells); a slightly smaller buy is allowed when the cash is a bit short.
      - maxNew = n: at most n new stocks per day (spreads the buys of a sell-off over several days)
      - addOn = x: (optional scale-in) one extra buy of the same size when a held stock closes x% below its
        last buy and the entry conditions still hold (max addMax extra buys).
*/
'use strict';
function rng(seed) { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }

module.exports = {
  name: 'reversion-lab',
  description: 'Mean reversion lab: pullback in an uptrend, sell the bounce (close signals, next-open fills).',
  defaults: {
    trendDays: 200, trend2Days: 0,
    rsiN: 2, rsiMax: 10, streak: 0, dropDays: 0, dropMin: 0, belowSma: 0, nearLow: null,
    regime: 'none', mktMax: 2, vixMin: null, indMax: null, indDays: 7,
    safety: 'off', capMinPct: null,
    rank: 'rsi', rankDays: 3, seed: 1,
    slots: 10, sizing: 'equity', slotCredits: 100, minFill: 0.5,
    exitSma: 5, exitSmaMinGain: null, exitRsi: null, exitUp: false, exitGain: null, maxDays: 10, stopLoss: null,
    maxNew: null,
    addOn: null, addMax: 1,
    minHist: 0
  },
  create(p) {
    const rand = rng(p.seed);
    const adds = Object.create(null); // t -> number of add-on buys done
    return {
      onDay(ctx) {
        const orders = [];
        const pf = ctx.portfolio;
        let avail = pf.buyingPower;
        const held = Object.keys(pf.positions);
        let open = held.length;
        const selling = new Set();
        // ---- exits
        for (const t of held) {
          const q = pf.positions[t], c = ctx.close(t);
          if (c == null) continue;
          let why = null;
          if (p.stopLoss != null && c <= q.avgPrice * (1 - p.stopLoss / 100)) why = 'stop: ' + p.stopLoss + '% below the price paid';
          else if (p.exitGain != null && c >= q.avgPrice * (1 + p.exitGain / 100)) why = 'bounce: +' + p.exitGain + '% above the price paid';
          else if (p.exitSma && ctx.sma(t, p.exitSma) != null && c > ctx.sma(t, p.exitSma) && (p.exitSmaMinGain == null || c >= q.avgPrice * (1 + p.exitSmaMinGain / 100))) why = 'bounce: closed above its ' + p.exitSma + '-day average';
          else if (p.exitRsi != null && ctx.rsi(t, p.rsiN) != null && ctx.rsi(t, p.rsiN) > p.exitRsi) why = 'bounce: RSI(' + p.rsiN + ') above ' + p.exitRsi;
          else if (p.exitUp && ctx.close(t, 1) != null && c > ctx.close(t, 1)) why = 'bounce: first up close';
          else if (p.maxDays != null && q.daysHeld >= p.maxDays) why = 'time: held ' + p.maxDays + ' days';
          if (why) {
            orders.push({ type: 'sell', t, all: true, why });
            selling.add(t); open--; delete adds[t];
            avail += q.shares * c * (1 - ctx.costs) * 0.97; // keep a margin for an opening gap
          }
        }
        for (const t in adds) if (!pf.positions[t]) delete adds[t];
        // ---- market filter
        let mktOk = true;
        if (p.regime === 'spy200') { const r = ctx.regime(); mktOk = !!(r && r.spyAbove200); }
        else if (p.regime === 'spyDown') { const d = ctx.dropFromHigh('SPY', 7); mktOk = !(d != null && d * 100 <= -p.mktMax); }
        if (p.vixMin != null) { const r = ctx.regime(); if (!(r && r.vix != null && r.vix >= p.vixMin)) mktOk = false; }
        const slotDollars = p.sizing === 'fixed' ? p.slotCredits * ctx.credit : pf.equity / p.slots;
        const ok = t => {
          const c = ctx.close(t);
          if (c == null) return false;
          if (p.trendDays) { const s = ctx.sma(t, p.trendDays); if (s == null || !(c > s)) return false; }
          if (p.trend2Days) { const s = ctx.sma(t, p.trend2Days); if (s == null || !(c > s)) return false; }
          if (p.rsiMax != null) { const r = ctx.rsi(t, p.rsiN); if (r == null || r > p.rsiMax) return false; }
          if (p.streak) { for (let k = 0; k < p.streak; k++) { const a = ctx.close(t, k), b = ctx.close(t, k + 1); if (a == null || b == null || !(a < b)) return false; } }
          if (p.dropDays && p.dropMin) { const d = ctx.dropFromHigh(t, p.dropDays); if (d == null || d * 100 > -p.dropMin) return false; }
          if (p.belowSma) { const s = ctx.sma(t, p.belowSma); if (s == null || !(c < s)) return false; }
          if (p.nearLow != null) { const l = ctx.low(t); if (l == null || c > l * (1 + p.nearLow / 100)) return false; }
          if (p.minHist && ctx.close(t, p.minHist) == null) return false;
          if (p.indMax != null) { const m = ctx.industryMedian(t, 'dropFromHigh', p.indDays); if (m != null && m * 100 <= -p.indMax) return false; }
          if (p.safety !== 'off' && !ctx.safe(t, { mode: p.safety })) return false;
          if (p.capMinPct != null) { const q = ctx.capPercentile(t); if (q == null || q < p.capMinPct / 100) return false; }
          return true;
        };
        const buy = (t, why) => {
          let dollars = Math.min(slotDollars, avail * 0.985);
          if (dollars < slotDollars * p.minFill) return false;
          const credits = Math.floor(dollars / ctx.credit);
          if (credits < 1) return false;
          avail -= credits * ctx.credit;
          orders.push({ type: 'buy', t, credits, why });
          return true;
        };
        // ---- add-ons (scale-in) on held stocks
        if (p.addOn != null && mktOk) {
          for (const t of held) {
            if (selling.has(t)) continue;
            const q = pf.positions[t], c = ctx.close(t);
            if ((adds[t] || 0) >= p.addMax || c == null) continue;
            if (c <= q.lastBuyPrice * (1 - p.addOn / 100) && ok(t)) { if (buy(t, 'add: ' + p.addOn + '% below the last buy')) adds[t] = (adds[t] || 0) + 1; }
          }
        }
        // ---- new entries
        if (mktOk && open < p.slots) {
          const cands = [];
          for (const t of ctx.universe) {
            if (pf.positions[t] || selling.has(t)) continue;
            if (!ok(t)) continue;
            let score;
            if (p.rank === 'rsi') score = ctx.rsi(t, p.rsiN);
            else if (p.rank === 'drop') score = ctx.ret(t, p.rankDays);
            else if (p.rank === 'vol') score = -ctx.vol(t, 20);
            else if (p.rank === 'trend') score = -(ctx.close(t) / ctx.sma(t, p.trendDays || 200));
            else if (p.rank === 'random') score = rand();
            else throw new Error('unknown rank ' + p.rank);
            if (score == null || score !== score) score = 1e9;
            cands.push([t, score]);
          }
          cands.sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1));
          let added = 0;
          for (const [t] of cands) {
            if (open >= p.slots || (p.maxNew != null && added >= p.maxNew)) break;
            const r = ctx.rsi(t, p.rsiN), d = p.dropDays ? ctx.dropFromHigh(t, p.dropDays) : null;
            const why = d != null ? 'Buy: ' + (-d * 100).toFixed(1) + '% below its ' + p.dropDays + '-day high' + (p.trendDays ? ', above its ' + p.trendDays + '-day average' : '')
              : 'Buy: pullback' + (r != null ? ', RSI(' + p.rsiN + ') ' + r.toFixed(1) : '') + (p.trendDays ? ', above its ' + p.trendDays + '-day average' : '');
            if (!buy(t, why)) break;
            open++; added++;
          }
        }
        return orders;
      }
    };
  }
};
