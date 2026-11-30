/* Family D candidate B: "Dip ladder sized by the account + SPY core" (overlay-lab.js with fixed settings).
   Same signals as today's Mega Dip rules (first buy, extra buys every further 5% down, buy-back, market and
   industry brakes, safety filter, sell all at +15% above the average price paid), with portfolio rules:
   - Size: a first buy is 1.5% of the account value at the close (shown as N credits); extra buys and
     buy-backs keep the current ratios to it (8/5, 10/5, 15/5 of a first buy).
   - Concentration: no buy may lift one stock above 5% of the account (the buy is cut to fit).
   - At most 40 stocks at once; when there are more first buys than money or room, the deepest dips go first.
   - A stock still held 252 trading days after its first buy is sold.
   - Money that is not in dip stocks is kept in SPY ("Sell N credits of SPY" to pay for buys,
     "Buy SPY with the cash left" when at least 1% of the account is in cash).
   Tuned on TRAIN only. Run WITHOUT --park: it trades SPY itself. */
'use strict';
const lab = require('./overlay-lab');
module.exports = {
  name: 'overlay-b',
  description: 'Family D B: Mega Dip ladder, 1.5% of the account per first buy, max 5% per stock, 40 stocks, sell after 1 year, idle money in SPY.',
  defaults: Object.assign({}, lab.defaults, { park: 'spy', parkMin: 1, sizing: 'pct', unitPct: 1.5, maxPosPct: 5, maxPos: 40, rank: 'drop', maxDays: 252 }),
  create: lab.create
};
