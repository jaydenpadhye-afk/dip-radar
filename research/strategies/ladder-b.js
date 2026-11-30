/* Candidate B, "Quick Bounce, cash when idle" (Family A: dip from a recent high with laddered extra buys).
   Runs WITHOUT idle cash in SPY:   node research/backtest.js ladder-b
   Plain rules (decided on closing prices, orders placed for the next open):
   1. Watch the S&P 500 stocks that pass the safety filter (not the smallest 20%, profitable, interest cover).
   2. FIRST BUY 100 credits (10% of the account) of a stock that closes 12% or more below its highest close of
      the previous 10 trading days, unless SPY itself is 3% or more below its own 10-day high. If there are
      more such stocks than money, the biggest drops go first.
   3. EXTRA BUY 100 credits each time it closes another 10% below the last buy (at most 2 extra buys).
   4. SELL ALL when it closes 5% above the average price paid, or after 10 trading days, whichever comes first.
      After a sale the stock is ignored for 10 trading days.
   5. Money not in these stocks stays in cash.
   Credits grow with the account: N credits = N x 0.1% of the account value at the decision close.
   Tuned on TRAIN only (2016-12..2021-12). */
'use strict';
const lab = require('./ladder-lab');
module.exports = {
  name: 'ladder-b',
  description: 'Quick Bounce, cash when idle: buy 12% dips from the 10-day high (market not down 3%), up to 2 extra buys at -10%, sell at +5% or after 10 days.',
  defaults: Object.assign({}, lab.defaults, {
    window: 10, entryDrop: 12, belowAvg: null, mktMax: 3, indMax: null, regime: null,
    entryCredits: 100, step: 10, stepCredits: 100, maxSteps: 2, buyback: false,
    sellGain: 5, maxDays: 10, sellPeak: null, trail: null, stopLoss: null, cooldown: 10,
    maxPos: null, rank: 'drop', sizing: 'equity', safety: 'est', park: null
  }),
  create: lab.create
};
