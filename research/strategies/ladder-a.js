/* Candidate A, "Quick Bounce + SPY" (Family A: dip from a recent high with laddered extra buys), AGGRESSIVE.
   Designed to run with idle cash kept in SPY:   node research/backtest.js ladder-a --park spy
   Plain rules (decided on closing prices, orders placed for the next open):
   1. Watch the S&P 500 stocks that pass the safety filter (not the smallest 20%, profitable, interest cover).
   2. FIRST BUY 100 credits (10% of the account) of a stock that closes 15% or more below its highest close of
      the previous 10 trading days, unless SPY itself is 2% or more below its own 10-day high (a market-wide
      selloff). If there are more such stocks than money, the biggest drops go first.
   3. EXTRA BUY 100 credits each time it closes another 10% below the last buy (at most 2 extra buys).
   4. SELL ALL when it closes 3% above the average price paid, or after 10 trading days, whichever comes first.
      After a sale the stock is ignored for 10 trading days.
   5. All money not in these stocks sits in SPY ("Sell N credits of SPY" to pay for buys, "Buy SPY with the rest").
   Credits grow with the account: N credits = N x 0.1% of the account value at the decision close.
   Tuned on TRAIN only (2016-12..2021-12); see the research notes for the grid and plateau. */
'use strict';
const lab = require('./ladder-lab');
module.exports = {
  name: 'ladder-a',
  description: 'Quick Bounce + SPY: buy 15% dips from the 10-day high (calm market), up to 2 extra buys at -10%, sell at +3% or after 10 days; idle cash in SPY.',
  defaults: Object.assign({}, lab.defaults, {
    window: 10, entryDrop: 15, belowAvg: null, mktMax: 2, indMax: null, regime: null,
    entryCredits: 100, step: 10, stepCredits: 100, maxSteps: 2, buyback: false,
    sellGain: 3, maxDays: 10, sellPeak: null, trail: null, stopLoss: null, cooldown: 10,
    maxPos: null, rank: 'drop', sizing: 'equity', safety: 'est', park: 'SPY'
  }),
  create: lab.create
};
