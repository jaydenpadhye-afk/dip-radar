/* Family D candidate C: "One buy per dip + SPY core" (overlay-lab.js with fixed settings). The simplest rules:
   - Buy 3% of the account value (shown as N credits) when a safe stock closes >= 10% below its highest close
     of the previous 7 trading days and >= 5% below its average close of the previous 30 days, unless SPY is
     also >= 2% below its own 7-day high or the median other stock of its industry is >= 5% below theirs.
     No extra buys, no buy-backs.
   - Sell all when the close is 15% above the price paid, or 252 trading days (about a year) after the buy.
   - At most 40 stocks at once (deepest dips first when there is not enough money or room).
   - Money that is not in dip stocks is kept in SPY ("Sell N credits of SPY" to pay for buys,
     "Buy SPY with the cash left" when at least 1% of the account is in cash).
   Tuned on TRAIN only. Run WITHOUT --park: it trades SPY itself. */
'use strict';
const lab = require('./overlay-lab');
module.exports = {
  name: 'overlay-c',
  description: 'Family D C: one buy of 3% of the account per dip, sell at +15% or after 1 year, max 40 stocks, idle money in SPY.',
  defaults: Object.assign({}, lab.defaults, { park: 'spy', parkMin: 1, sizing: 'pct', unitPct: 3, maxSteps: 0, buyback: false, maxPos: 40, rank: 'drop', maxDays: 252 }),
  create: lab.create
};
