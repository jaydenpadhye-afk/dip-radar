/* Family B candidate 3: "Bounce with brakes" = candidate 2 with the classic quicker bounce exit.
   Decided on each day's CLOSE, orders fill at the next open.
   - BUY: same as reversion-brakes.js (above the 200-day average, >= 5% below the 5-day high, not when SPY is
     >= 2% below its 7-day high, biggest fall first, max 10 held, max 3 new a day, 1/10 of the account each).
   - SELL ALL when the close is above its 5-day average AND at least 2% above the average price paid,
     or 15% or more below the price paid (stop), or after 20 trading days.
   Tuned on TRAIN only (2017-2021). Implementation: reversion-lab.js. */
'use strict';
const lab = require('./reversion-lab');
module.exports = {
  name: 'reversion-bounce',
  description: 'Bounce with brakes: sell when the close is above its 5-day average and >= 2% up; stop -15%.',
  defaults: Object.assign({}, lab.defaults, {
    trendDays: 200, rsiMax: null, dropDays: 5, dropMin: 5, rank: 'drop', rankDays: 5,
    slots: 10, maxNew: 3, exitSma: 5, exitSmaMinGain: 2, exitGain: null, maxDays: 20, stopLoss: 15, regime: 'spyDown', mktMax: 2
  }),
  create: lab.create
};
