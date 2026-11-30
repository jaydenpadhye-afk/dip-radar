/* Family D candidate A: "Current rules + SPY core + 1-year time limit" (overlay-lab.js with fixed settings).
   The smallest change to today's Mega Dip rules (current.js with the +15% sell):
   - Same first buy (5 credits), extra buys (8 credits, each further 5% down, up to 4), buy-back (10 / 15
     credits), market and industry brakes, safety filter, and "sell all at +15% above the average price paid".
   - NEW: money that is not in dip stocks is kept in SPY. "Sell N credits of SPY" pays for the day's buys;
     "Buy SPY with the cash left" when at least 1% of the account is sitting in cash.
   - NEW: a stock still held 252 trading days (about a year) after its first buy is sold ("Sell all of X").
   Tuned on TRAIN only (see research/overlay-notes in the Family D report). Run WITHOUT --park: it trades SPY itself. */
'use strict';
const lab = require('./overlay-lab');
module.exports = {
  name: 'overlay-a',
  description: 'Family D A: current Mega Dip rules (+15% sell) + idle money in SPY + sell after 1 year.',
  defaults: Object.assign({}, lab.defaults, { park: 'spy', parkMin: 1, maxDays: 252 }),
  create: lab.create
};
