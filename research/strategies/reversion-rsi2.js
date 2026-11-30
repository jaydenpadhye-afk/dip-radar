/* Family B reference (NOT a candidate): the textbook RSI(2) recipe, to show what it does under this model.
   - BUY when a stock closes above its 200-day average with RSI(2) <= 10 (lowest RSI first, max 10 held,
     1/10 of the account each).
   - SELL ALL when the close is above its 5-day average, or after 10 trading days.
   Implementation: reversion-lab.js. */
'use strict';
const lab = require('./reversion-lab');
module.exports = {
  name: 'reversion-rsi2',
  description: 'Textbook RSI(2) < 10 above the 200-day average; sell above the 5-day average (reference).',
  defaults: Object.assign({}, lab.defaults, {
    trendDays: 200, rsiMax: 10, dropDays: 0, dropMin: 0, rank: 'rsi', slots: 10, maxNew: null,
    exitSma: 5, exitGain: null, maxDays: 10, stopLoss: null, regime: 'none'
  }),
  create: lab.create
};
