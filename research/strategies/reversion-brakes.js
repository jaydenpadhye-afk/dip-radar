/* Family B candidate 2: "Pullback +5 with brakes" = candidate 1 plus two safety brakes.
   Decided on each day's CLOSE, orders fill at the next open.
   - BUY when a stock (current S&P 500 member, no fundamentals filter) closes above its 200-day average
     AND at least 5% below its highest close of the previous 5 trading days,
     EXCEPT on days when SPY closes 2% or more below its highest close of the previous 7 trading days
     (the market brake of today's Dip Radar). Biggest 5-day fall first; at most 10 stocks held and at most
     3 new buys a day. Each buy = 1/10 of the account's value at that close (shown as N credits).
   - SELL ALL when the close is at least 5% above the average price paid, or 15% or more below it (stop),
     or after 20 trading days.
   Tuned on TRAIN only (2017-2021). Implementation: reversion-lab.js. */
'use strict';
const lab = require('./reversion-lab');
module.exports = {
  name: 'reversion-brakes',
  description: 'Pullback +5 with brakes: no buys when SPY is 2% off its 7-day high; stop at -15%.',
  defaults: Object.assign({}, lab.defaults, {
    trendDays: 200, rsiMax: null, dropDays: 5, dropMin: 5, rank: 'drop', rankDays: 5,
    slots: 10, maxNew: 3, exitSma: 0, exitGain: 5, maxDays: 20, stopLoss: 15, regime: 'spyDown', mktMax: 2
  }),
  create: lab.create
};
