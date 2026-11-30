/* Family C candidate A, "Deep Dip 10" (aggressive). deepvalue-lab.js with fixed settings, chosen on TRAIN only.
   Designed to run with idle cash kept in SPY:  node research/backtest.js deepvalue-a --park spy
   Plain rules (decided on each day's close, orders placed for the next open):
   - A stock qualifies when (1) it is not among the smallest 30% of S&P 500 members by market value that day,
     (2) its close is at least as high as 2 years (504 trading days) ago, and (3) its close is 30% or more below its
     highest close of the past year (252 trading days), the "old high".
   - Buy 10% of the account (100 credits x account / starting money) in the deepest-down qualifying stocks,
     up to 10 stocks at a time. Idle money sits in SPY: sell SPY to pay for buys, put leftover cash back in SPY.
   - Sell all of a stock when its close is back to 95% of its old high, or after 378 trading days (~18 months).
     After a sale it waits 21 trading days before it can be bought again. */
'use strict';
const lab = require('./deepvalue-lab');
module.exports = Object.assign({}, lab, {
  name: 'deepvalue-a',
  description: 'Deep Dip 10: 30% below the 1-year high, long-run uptrend, top-70% size; 10 x 10%; sell at 95% of the old high or 18 months; idle cash in SPY.',
  defaults: Object.assign({}, lab.defaults, {
    capMin: 30, ltMin: 0, ltDays: 504, ddMin: 30, hiDays: 252, safety: 'off',
    maxPos: 10, entryCredits: 100, maxAdds: 0, sizing: 'equity', rank: 'deep',
    tgtFrac: 0.95, gain: null, maxDays: 378, stop: null, cool: 21
  })
});
