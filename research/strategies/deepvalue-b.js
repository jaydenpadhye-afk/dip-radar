/* Family C candidate B, "Deep Dip staged" (balanced). deepvalue-lab.js with fixed settings, chosen on TRAIN only.
   Works with idle cash in SPY (--park spy, recommended for an aggressive owner) or as cash only.
   Plain rules (decided on each day's close, orders placed for the next open):
   - Same qualifying test as A: not among the smallest 30% by market value that day, close at least as high as
     2 years ago, close 30% or more below its highest close of the past year (the "old high").
   - First buy: 5% of the account (50 credits x account / starting money) in the deepest-down qualifying stocks,
     up to 10 stocks at a time. Extra buy (once): another 5% if it closes a further 10% below the first buy's close.
   - Sell all when the close is back to 95% of the old high; or after 378 trading days (~18 months); or, once the
     extra buy is done, when the close is 30% below the average price paid (stop). 21 trading days' wait after a sale. */
'use strict';
const lab = require('./deepvalue-lab');
module.exports = Object.assign({}, lab, {
  name: 'deepvalue-b',
  description: 'Deep Dip staged: as A but 5% + 5% (extra buy 10% lower) and a 30% stop after the extra buy.',
  defaults: Object.assign({}, lab.defaults, {
    capMin: 30, ltMin: 0, ltDays: 504, ddMin: 30, hiDays: 252, safety: 'off',
    maxPos: 10, entryCredits: 50, maxAdds: 1, addStep: 10, addCredits: 50, sizing: 'equity', rank: 'deep',
    tgtFrac: 0.95, gain: null, maxDays: 378, stop: 30, stopAfterAdds: true, cool: 21
  })
});
