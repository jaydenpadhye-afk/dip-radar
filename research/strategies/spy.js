/* Benchmark: buy SPY with all the money at the first chance (the first open of the period) and hold. */
'use strict';
module.exports = {
  name: 'spy',
  description: 'Buy SPY with everything on day 1 and hold.',
  defaults: {},
  create() {
    let done = false;
    return {
      onDay(ctx) {
        if (done) return null;
        done = true;
        return [{ type: 'buy', t: 'SPY', allCash: true, why: 'Buy SPY with everything' }];
      }
    };
  }
};
