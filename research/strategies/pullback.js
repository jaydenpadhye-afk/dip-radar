/* FINAL RECOMMENDATION (judge, 2026-11-30): "Pullback Bounce".
   Self-contained version of Family B candidate 1 (reversion-pullback.js); it makes exactly the same orders.
   Run:  node research/backtest.js pullback                 (TRAIN, TEST and FULL)
         node research/backtest.js pullback --stress        (fill at the next CLOSE, 0.20% costs)
         node research/backtest.js pullback --split full --signals   (tomorrow's orders from the last close)
   See research/RESULTS.md for the results, the biases and why this rule set was chosen.

   Plain rules (decided after each close, orders filled at the next open):
   1. SELL ALL of a stock you hold when its close is 5% or more above the average price paid,
      or when it has been held 20 trading days (counted from the day it was bought).
   2. BUY a stock (S&P 500 member, not held, not sold today) when its close is
        - above its 200-day average close, and
        - 5% or more below its highest close of the 5 trading days before today.
      Biggest fall over the last 5 days first. At most 10 stocks held, at most 3 new buys a day.
      Each buy = one tenth of the account value at today's close, shown as N credits (1 credit = $10 =
      0.1% of the $10,000 start), rounded down.

   Exact order of evaluation (for an engineer porting this to engine.js):
   a. equity E = cash + value of all holdings at today's close. slot = E / 10 dollars.
   b. Sells: for each held stock with a close today: if close >= avgPrice x (1 + 5/100) -> "Sell all of X" (why: bounce);
      else if daysHeld >= 20 -> "Sell all of X" (why: time). avgPrice = dollars paid (incl. costs) / shares.
      daysHeld = trading days since the day the buy was FILLED (the fill day counts as 0).
      Each sell adds close x shares x (1 - costs) x 0.97 to the money available for today's buys (3% margin for an
      opening gap).
   c. available A = cash (+ SPY value when idle cash is parked in SPY) + the step-b estimates.
   d. If fewer than 10 stocks remain after the sells: candidates = universe stocks with a close today, not held,
      not sold today, close > 200-day average (strict; needs 200 closes in a row), and close <= 0.95 x the highest
      close of the 5 days before today (needs 5 closes in a row). Sort by 5-day return ascending (ties: symbol A-Z).
   e. For each candidate in order, while held < 10 and new buys today < 3 (optional minSizePct: skip stocks whose
      market value that day ranks in the smallest minSizePct% of the universe):
        dollars = min(slot, 0.985 x A); if dollars < 0.5 x slot STOP buying today;
        credits = floor(dollars / $10); if credits < 1 stop; order "Buy <credits> credits of X"; A -= credits x $10.
   f. Missing data: no close today -> the stock is skipped (held stocks are neither sold nor counted as sellable
      that day); a buy whose stock has no price at the next open is skipped by the broker step (backtester).
      Splits: all prices are split- and dividend-adjusted; only percentages and averages are compared.
   No fundamentals filter (no look-ahead), no market filter, no stop-loss, no extra buys. */
'use strict';
module.exports = {
  name: 'pullback',
  description: 'Pullback Bounce: above the 200-day average and >= 5% below the 5-day high; sell at +5% or after 20 days; 10 slots, max 3 new a day.',
  defaults: {
    trendDays: 200,   // close must be above its average close of this many days
    dropDays: 5,      // look-back for the recent high (the days BEFORE today)
    dropMin: 5,       // % below that high
    rankDays: 5,      // rank: lowest return over this many days first
    slots: 10,        // max stocks held; each buy = account value / slots
    maxNew: 3,        // max new buys per day
    exitGain: 5,      // sell all at this % above the average price paid
    maxDays: 20,      // ... or after this many trading days held
    minFill: 0.5,     // a buy smaller than this share of a slot is not made (and buying stops for the day)
    sellMargin: 0.97, // share of today's value of a sale counted as money for today's buys
    buyMargin: 0.985, // share of the available money a single buy may use
    minSizePct: 0     // optional size check (0 = off): skip the smallest X% of the universe by market value that day
  },
  create(p) {
    return {
      onDay(ctx) {
        const orders = [];
        const pf = ctx.portfolio;
        let avail = pf.buyingPower;
        const held = Object.keys(pf.positions);
        let open = held.length;
        const selling = new Set();
        // ---- 1. sells
        for (const t of held) {
          const q = pf.positions[t], c = ctx.close(t);
          if (c == null) continue;
          let why = null;
          if (c >= q.avgPrice * (1 + p.exitGain / 100)) why = 'Sell: ' + p.exitGain + '% above the price paid';
          else if (q.daysHeld >= p.maxDays) why = 'Sell: held ' + p.maxDays + ' trading days';
          if (why) {
            orders.push({ type: 'sell', t, all: true, why });
            selling.add(t); open--;
            avail += q.shares * c * (1 - ctx.costs) * p.sellMargin;
          }
        }
        if (open >= p.slots) return orders;
        // ---- 2. buys
        const slotDollars = pf.equity / p.slots;
        const cands = [];
        for (const t of ctx.universe) {
          if (pf.positions[t] || selling.has(t)) continue;
          const c = ctx.close(t);
          if (c == null) continue;
          const avg = ctx.sma(t, p.trendDays);
          if (avg == null || !(c > avg)) continue;
          const d = ctx.dropFromHigh(t, p.dropDays);
          if (d == null || d * 100 > -p.dropMin) continue;
          if (p.minSizePct) { const q = ctx.capPercentile(t); if (q == null || q < p.minSizePct / 100) continue; }
          let score = ctx.ret(t, p.rankDays);
          if (score == null || score !== score) score = 1e9;
          cands.push([t, score, d]);
        }
        cands.sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1));
        let added = 0;
        for (const [t, , d] of cands) {
          if (open >= p.slots || added >= p.maxNew) break;
          const dollars = Math.min(slotDollars, avail * p.buyMargin);
          if (dollars < slotDollars * p.minFill) break;
          const credits = Math.floor(dollars / ctx.credit);
          if (credits < 1) break;
          avail -= credits * ctx.credit;
          orders.push({ type: 'buy', t, credits, why: 'Buy: ' + (-d * 100).toFixed(1) + '% below its ' + p.dropDays + '-day high, above its ' + p.trendDays + '-day average' });
          open++; added++;
        }
        return orders;
      }
    };
  }
};
