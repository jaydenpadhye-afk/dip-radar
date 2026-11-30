/* Family B candidate 1: "Pullback +5" (short-term mean reversion on strong stocks).
   Decided on each day's CLOSE, orders fill at the next open.
   - BUY when a stock (current S&P 500 member, no fundamentals filter) closes above its 200-day average
     AND at least 5% below its highest close of the previous 5 trading days.
     Biggest 5-day fall first; at most 10 stocks held and at most 3 new buys a day.
     Each buy = 1/10 of the account's value at that close (shown as N credits).
   - SELL ALL when the close is at least 5% above the average price paid, or after 20 trading days.
   Tuned on TRAIN only (2017-2021); see the research notes. Implementation: reversion-lab.js. */
'use strict';
const lab = require('./reversion-lab');
module.exports = {
  name: 'reversion-pullback',
  description: 'Pullback +5: 5-day fall >= 5% above the 200-day average; sell at +5% or after 20 days.',
  defaults: Object.assign({}, lab.defaults, {
    trendDays: 200, rsiMax: null, dropDays: 5, dropMin: 5, rank: 'drop', rankDays: 5,
    slots: 10, maxNew: 3, exitSma: 0, exitGain: 5, maxDays: 20, stopLoss: null, regime: 'none'
  }),
  create: lab.create
};
