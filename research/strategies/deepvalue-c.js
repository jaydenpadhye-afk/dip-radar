/* Family C candidate C, "Deep Dip 20" (diversified). deepvalue-lab.js with fixed settings, chosen on TRAIN only.
   B's rules with 20 slots of 2.5% + 2.5% instead of 10 of 5% + 5%: more trades, less riding on any one stock.
   Designed for idle cash in SPY (--park spy); also reported cash only. */
'use strict';
const b = require('./deepvalue-b');
module.exports = Object.assign({}, b, {
  name: 'deepvalue-c',
  description: 'Deep Dip 20: B with 20 slots of 2.5% + 2.5%.',
  defaults: Object.assign({}, b.defaults, { maxPos: 20, entryCredits: 25, addCredits: 25 })
});
