/* Family D research lab: portfolio construction and risk overlays on top of a dip-buying rule.
   The candidate files overlay-a.js, overlay-b.js, ... are this file with fixed defaults.

   Every decision uses that day's CLOSING prices; the orders fill at the next open (or the next close in
   stress mode). With every overlay off (the defaults) this is exactly current.js with sellGain 15.

   BASE DIP RULE (per stock; the current Mega Dip ladder by default)
   - First buy (entryCredits): the stock is "safe", closes >= entryDrop% below its highest close of the
     previous `window` days AND >= belowAvg% below its average close of the previous avgDays days; skipped
     when SPY is >= mktMax% below its own window-day high or the median other stock of its industry is
     >= indMax% below theirs. entry 'random' replaces the dip test by a coin flip (randomRate per safe stock
     per day): a CONTROL that measures how much of a result is "any S&P 500 survivor" rather than the dip.
   - Extra buys (stepCredits, reStepCredits after a buy-back): each further step% below the last buy, up to
     maxSteps; buy-back (reCredits) after recovering `recover`% above the lowest buy and falling back to it.
     After maxSteps extra buys: "Generational" alert, no more automatic buys.
   - Sell all at sellGain% above the average price paid; optional time stop (maxDays trading days since the
     first buy) and stop-loss (stopLoss% below the average price paid). Cooldown (default `window` days).

   OVERLAYS
   - park: where the money that is not in dip stocks waits.
       'none'  cash (like current.js);
       'spy'   always in SPY: "Sell N credits of SPY" pays for buys, "Buy SPY with the cash left" when idle
               cash reaches parkMin% of the account (the strategy trades SPY itself, so run WITHOUT --park);
       'trend' in SPY only while SPY closes above its 200-day average (leave when it closes trendBand% below
               it, come back when it closes trendBand% above it); otherwise cash.
   - sizing: 'fixed' = the credit counts above ($10 each); 'pct' = the first buy is unitPct% of the account
     value at the close (shown as N credits), extra buys and buy-backs keep their ratio to entryCredits.
   - maxPos: at most this many stocks held at once (new first buys only); rank decides who goes first when
     there are more first buys than slots or money: 'alpha' (A to Z, like current.js), 'drop' (deepest dip),
     'random'. maxNew: at most this many first buys per day. maxPerInd: at most this many stocks per industry.
   - maxPosPct: no buy that lifts one stock above maxPosPct% of the account value (the buy is cut to fit).
     maxInvestPct: no first buys while dip stocks are >= maxInvestPct% of the account value.
     trimPct: rebalance; a stock worth more than trimPct% of the account is cut back to maxPosPct% (or
     trimPct% if maxPosPct is off) with "Sell N credits of X".
   - regime: 'spy200' = while SPY closes below its 200-day average, first buys are multiplied by
     regimeScale (0 = paused); regimeSteps also applies it to extra buys and buy-backs.
     vixHi: while the VIX closes above vixHi, first buys are multiplied by vixScale (0 = paused, 2 = double).
   Ladder prices ("last buy", "lowest buy") are the decision closes, as in the live engine. */
'use strict';
function rng(seed) { let s = (seed >>> 0) || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }
const DEFAULTS = {
  entry: 'dip', randomRate: 0.002, seed: 1,
  window: 7, entryDrop: 10, avgDays: 30, belowAvg: 5, mktMax: 2, indMax: 5,
  entryCredits: 5, step: 5, stepCredits: 8, maxSteps: 4, buyback: true, recover: 10, reCredits: 10, reStepCredits: 15,
  sellGain: 15, maxDays: null, stopLoss: null, cooldown: null, sellHaircut: 1,
  safety: 'current', smallPct: 20, needProfit: true, minCov: 3, minCovUtility: 2, maxDE: null,
  sizing: 'fixed', unitPct: 0.5,
  maxPos: null, rank: 'alpha', maxNew: null, maxPerInd: null,
  maxPosPct: null, maxInvestPct: null, trimPct: null,
  regime: null, regimeScale: 0, regimeSteps: false, vixHi: null, vixScale: 0, vixSteps: false,
  park: 'none', parkMin: 1, trendDays: 200, trendBand: 0
};
const EPS = 1e-6;
module.exports = {
  name: 'overlay-lab',
  description: 'Family D: portfolio and risk overlays on the Mega Dip ladder (research).',
  defaults: DEFAULTS,
  create(p, env) {
    if (p.park !== 'none' && env && env.park) throw new Error('overlay-lab parks money itself (park ' + p.park + '): run it without --park');
    const st = Object.create(null);
    const cooldown = p.cooldown == null ? p.window : p.cooldown;
    const safeOpts = { mode: p.safety, smallPct: p.smallPct, needProfit: p.needProfit, minCov: p.minCov, minCovUtility: p.minCovUtility, maxDE: p.maxDE };
    const rand = rng(p.seed * 7919 + 17), rankRand = rng(p.seed * 104729 + 3);
    const ownPark = p.park === 'spy' || p.park === 'trend';
    let nextId = 0, inSpy = null;
    const diag = module.exports.diag = { days: 0, maxW: 0, maxWt: null, maxWdate: null, sumTopW: 0, sumStockW: 0, spyDays: 0 };
    return {
      onDay(ctx) {
        const i = ctx.index, pf = ctx.portfolio, E = pf.equity, credit = ctx.credit, c = ctx.costs;
        // A first buy that could not be filled: forget it (like the live engine's failed first buy).
        for (const s of ctx.recentSkips) {
          const x = st[s.t];
          if (s.type === 'buy' && s.tag && s.tag.kind === 'entry' && x && x.id === s.tag.id && !ctx.position(s.t)) st[s.t] = { ph: 'idle' };
        }
        // ----- sizing
        const f = p.sizing === 'pct' ? (p.unitPct / 100) * E / (p.entryCredits * credit) : 1;
        const cr = (n, m) => { const v = Math.round(n * f * (m == null ? 1 : m)); return v; };
        // ----- market state
        const rg = ctx.regime();
        let entryMult = 1, stepMult = 1;
        if (p.regime === 'spy200' && rg && rg.spyAbove200 === false) { entryMult *= p.regimeScale; if (p.regimeSteps) stepMult *= p.regimeScale; }
        if (p.vixHi != null && rg && rg.vix != null && rg.vix > p.vixHi) { entryMult *= p.vixScale; if (p.vixSteps) stepMult *= p.vixScale; }
        const pct = v => v == null ? null : v * 100;
        const mkt = pct(ctx.dropFromHigh('SPY', p.window));
        // ----- what we hold (SPY parking excluded)
        const positions = pf.positions;
        let held = 0, stockValue = 0;
        const perInd = Object.create(null);
        for (const t in positions) {
          if (t === 'SPY' && ownPark) continue;
          held++; stockValue += positions[t].value;
          const g = ctx.industry(t) || '?'; perInd[g] = (perInd[g] || 0) + 1;
        }
        const spyPos = ownPark ? ctx.position('SPY') : null, spyVal = spyPos ? spyPos.value : 0;
        { let top = 0, tt = null; for (const t in positions) { if (t === 'SPY' && ownPark) continue; const w = positions[t].value / E; if (w > top) { top = w; tt = t; } }
          diag.days++; diag.sumTopW += top; diag.sumStockW += stockValue / E; if (spyVal > 0) diag.spyDays++; if (top > diag.maxW) { diag.maxW = top; diag.maxWt = tt; diag.maxWdate = ctx.date; } }
        // Money for today's buys: cash (+ SPY parked by the backtester) + the day's sells (+ our own SPY).
        let cash = pf.buyingPower;
        let parkCash = ownPark ? spyVal * (1 - c) * 0.99 : 0;
        const sells = [], buys = [], alerts = [], seq = [];
        const capOk = (t, dollars, q) => {
          if (p.maxPosPct == null) return dollars;
          const room = p.maxPosPct / 100 * E - (q ? q.value : 0);
          return room >= dollars - EPS ? dollars : Math.floor(room / credit) * credit;
        };
        for (const t of ctx.universe) {
          if (t === 'SPY') continue;
          const price = ctx.close(t);
          let x = st[t] || (st[t] = { ph: 'idle' });
          const q = ctx.position(t);
          if (x.ph !== 'idle' && !q && x.ordIdx != null && i > x.ordIdx) { x = st[t] = { ph: 'idle', coolUntil: x.coolUntil }; } // delisted / never filled
          if (q && (x.ph === 'active' || x.ph === 'gen')) {
            let why = null;
            if (p.stopLoss != null && price <= q.avgPrice * (1 - p.stopLoss / 100) + EPS) why = 'Sell: stop-loss, ' + p.stopLoss + '% below the average price paid';
            else if (p.sellGain != null && price >= q.avgPrice * (1 + p.sellGain / 100) - EPS) why = 'Sell: ' + p.sellGain + '% above the average price paid';
            else if (p.maxDays != null && q.daysHeld >= p.maxDays) why = 'Sell: held ' + p.maxDays + ' trading days';
            if (why) {
              seq.push({ k: 'sell', o: { type: 'sell', t, all: true, why }, $: q.shares * price * (1 - c) * p.sellHaircut, t });
              st[t] = { ph: 'idle', coolUntil: i + cooldown };
              continue;
            }
            if (p.trimPct != null && q.value > p.trimPct / 100 * E) {
              const target = (p.maxPosPct != null ? p.maxPosPct : p.trimPct) / 100 * E;
              const n = Math.floor((q.value - target) / credit);
              if (n >= 1) seq.push({ k: 'sell', o: { type: 'sell', t, credits: n, why: 'Trim: worth more than ' + p.trimPct + '% of the account' }, $: n * credit * p.sellHaircut, t });
            }
          }
          if (x.ph === 'gen') continue;
          if (x.ph === 'idle') {
            if (entryMult <= 0) continue;
            if (x.coolUntil != null && i < x.coolUntil) continue;
            if (q) continue; // held for another reason (should not happen)
            let d = 0;
            if (p.entry === 'random') {
              if (!ctx.safe(t, safeOpts)) continue;
              if (!(rand() < p.randomRate)) continue;
            } else {
              d = pct(ctx.dropFromHigh(t, p.window));
              if (!(d != null && d <= -p.entryDrop + EPS)) continue;
              if (!ctx.safe(t, safeOpts)) continue;
              if (p.belowAvg != null) { const avg = ctx.sma(t, p.avgDays, 1); if (avg == null || price > avg * (1 - p.belowAvg / 100) + EPS) continue; }
              if (p.mktMax != null && mkt != null && mkt <= -p.mktMax + EPS) continue;
              if (p.indMax != null) { const peer = ctx.industryMedian(t, 'dropFromHigh', p.window); if (peer != null && peer * 100 <= -p.indMax + EPS) continue; }
            }
            seq.push({ k: 'entry', t, d, price, r: p.rank === 'random' ? rankRand() : 0 });
          } else if (x.ph === 'active') {
            if (i <= x.ordIdx) continue;
            if (price >= x.low * (1 + p.recover / 100) - EPS) x.armed = true;
            if (x.steps < p.maxSteps && price <= x.last * (1 - p.step / 100) + EPS) {
              const n = cr(x.re ? p.reStepCredits : p.stepCredits, stepMult);
              seq.push({ k: 'step', t, q, n, why: 'Extra buy ' + (x.steps + 1) + ' of ' + p.maxSteps + ': ' + p.step + '% below the last buy' });
              x.last = price; x.low = Math.min(x.low, price); x.steps++; x.armed = false;
              if (x.steps >= p.maxSteps) { x.ph = 'gen'; alerts.push({ type: 'alert', t, msg: 'Generational dip: ' + p.maxSteps + ' extra buys done, ' + ((price / x.peak - 1) * 100).toFixed(1) + '% below its old high. Manual decision.' }); }
            } else if (p.buyback && x.armed && price <= x.low + EPS) {
              const n = cr(p.reCredits, stepMult);
              seq.push({ k: 'step', t, q, n, why: 'Buy-back: back at its lowest buy price' });
              x.re = true; x.armed = false; x.last = price; x.low = price;
            }
          }
        }
        // ----- turn the events into orders, paying for them with the money there is
        let slots = p.maxPos == null ? Infinity : p.maxPos - held, newToday = 0;
        let investNow = stockValue;
        const payStep = e => {
          if (!(e.n >= 1)) return;
          let $ = capOk(e.t, e.n * credit, e.q);
          if ($ < credit - EPS) return;
          if (cash + parkCash < $ - 1e-9) return;
          cash -= $; investNow += $;
          buys.push({ type: 'buy', t: e.t, credits: Math.round($ / credit), why: e.why, tag: { kind: 'step' } });
        };
        const payEntry = e => {
          if (slots <= 0) return;
          if (p.maxNew != null && newToday >= p.maxNew) return;
          if (p.maxInvestPct != null && investNow >= p.maxInvestPct / 100 * E - EPS) return;
          const g = ctx.industry(e.t) || '?';
          if (p.maxPerInd != null && (perInd[g] || 0) >= p.maxPerInd) return;
          const n = cr(p.entryCredits, entryMult);
          if (!(n >= 1)) return;
          const $ = capOk(e.t, n * credit, null);
          if ($ < credit - EPS) return;
          if (cash + parkCash < $ - 1e-9) return;
          cash -= $; investNow += $; slots--; newToday++; perInd[g] = (perInd[g] || 0) + 1;
          const id = ++nextId;
          const why = p.entry === 'random' ? 'First buy (random control)' : 'First buy: ' + (-e.d).toFixed(1) + '% below its ' + p.window + '-day high';
          buys.push({ type: 'buy', t: e.t, credits: Math.round($ / credit), why, tag: { kind: 'entry', id } });
          st[e.t] = { ph: 'active', id, ordIdx: i, last: e.price, low: e.price, steps: 0, re: false, armed: false, peak: e.price / (1 + e.d / 100), coolUntil: null };
        };
        if (p.rank === 'alpha') {
          for (const e of seq) {
            if (e.k === 'sell') { sells.push(e.o); cash += e.$; if (e.o.all) { held--; const g = ctx.industry(e.t) || '?'; perInd[g]--; investNow -= positions[e.t] ? positions[e.t].value : 0; } else investNow -= e.$; slots = p.maxPos == null ? Infinity : slots + (e.o.all ? 1 : 0); }
            else if (e.k === 'step') payStep(e);
            else payEntry(e);
          }
        } else {
          for (const e of seq) if (e.k === 'sell') { sells.push(e.o); cash += e.$; if (e.o.all) { held--; slots++; const g = ctx.industry(e.t) || '?'; perInd[g]--; investNow -= positions[e.t] ? positions[e.t].value : 0; } else investNow -= e.$; }
          for (const e of seq) if (e.k === 'step') payStep(e);
          const ents = seq.filter(e => e.k === 'entry');
          if (p.rank === 'drop') ents.sort((a, b) => a.d - b.d || (a.t < b.t ? -1 : 1));
          else if (p.rank === 'random') ents.sort((a, b) => a.r - b.r);
          for (const e of ents) payEntry(e);
        }
        // ----- our own SPY parking
        const park = [];
        if (ownPark) {
          let want = true;
          if (p.park === 'trend') {
            const s = ctx.close('SPY'), m = ctx.sma('SPY', p.trendDays);
            if (s != null && m != null) {
              if (inSpy == null) inSpy = s > m;
              else if (inSpy && s < m * (1 - p.trendBand / 100) - EPS) inSpy = false;
              else if (!inSpy && s > m * (1 + p.trendBand / 100) + EPS) inSpy = true;
            }
            want = !!inSpy;
          }
          if (!want) {
            if (spyVal > 0) park.push({ type: 'sell', t: 'SPY', all: true, why: 'Market below its ' + p.trendDays + '-day average: money waits in cash' });
          } else {
            // here cash = buying power + estimated sells - today's buys (negative: the buys need some SPY)
            if (cash < -EPS) { // the buys need some of the parked SPY
              const short = -cash, n = Math.ceil((short * 1.02 + credit) / credit);
              if (spyVal > 0) park.push(n * credit >= spyVal * 0.97 ? { type: 'sell', t: 'SPY', all: true, why: 'Pay for the buys' } : { type: 'sell', t: 'SPY', credits: n, why: 'Pay for the buys' });
            } else if (cash >= Math.max(credit, p.parkMin / 100 * E)) {
              park.push({ type: 'buy', t: 'SPY', allCash: true, why: 'Park the idle cash in SPY' });
            }
          }
        }
        return sells.concat(park.filter(o => o.type === 'sell'), buys, park.filter(o => o.type === 'buy'), alerts);
      }
    };
  }
};
