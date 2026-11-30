/* Candidate C, "Quick Bounce, simple" = candidate A WITHOUT extra buys (the control for "does the ladder help?",
   and the version least exposed to survivorship bias, since it never adds to a stock that keeps falling).
   Designed to run with idle cash kept in SPY:   node research/backtest.js ladder-c --park spy
   Plain rules: buy 100 credits of a safe S&P 500 stock that closes 15%+ below its 10-day high while SPY is
   less than 2% below its own 10-day high; sell all at +3% above the price paid or after 10 trading days;
   idle cash in SPY. Tuned on TRAIN only. */
'use strict';
const a = require('./ladder-a');
module.exports = {
  name: 'ladder-c',
  description: 'Quick Bounce simple: candidate A without extra buys (idle cash in SPY).',
  defaults: Object.assign({}, a.defaults, { maxSteps: 0 }),
  create: a.create
};
