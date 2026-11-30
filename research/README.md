# Dip Radar research backtester

Research only. Nothing on the site or in the scans reads this folder. Plain Node (22+), no dependencies.

| File | What it is |
|---|---|
| `backtest.js` | The shared backtester: data loading, indicators, the daily simulation, metrics and the CLI |
| `strategies/current.js` | Reference strategy: today's Mega Dip rules (engine.js + config.json as of 2026-11-30) in the daily model, with an optional sell rule |
| `strategies/spy.js` | Benchmark: buy SPY with everything on day 1 and hold |
| `test-backtest.js` | Checks that prove the backtester is honest (see "Tests") |
| `legacy-engine.js`, `legacy-config.json`, `info-2026-11-29.json` | Frozen copies of the old Mega Dip engine, its config and the 2026-11-29 fundamentals, so `current.js`, the safety filter and the tests still reproduce (the live `engine.js` now runs Pullback Bounce) |
| `history.json.gz` | 10 years of daily prices (not in git; made by `scripts/research-data.js`) |

## Quick start

```sh
node research/backtest.js current                                  # TRAIN, TEST and FULL, current rules, never sell
node research/backtest.js current --params '{"sellGain":15}'       # same with "sell everything at +15% above the average price paid"
node research/backtest.js current --params '{"sellGain":15}' --stress          # fill at the next CLOSE, 0.20% costs
node research/backtest.js current --params '{"sellGain":15}' --park both       # also "idle cash kept in SPY"
node research/backtest.js current --universe sectors               # the 11 sector funds + SPY (no survivorship bias)
node research/backtest.js spy --split test                         # SPY buy-and-hold
node research/backtest.js current --split full --json > out.json   # machine-readable summary
node research/test-backtest.js                                     # the checks (about 6 s)
```

Speed: loading the data takes about 0.8 s; one run of `current.js` over the FULL period (10 years x 503 stocks) about 0.5-1.5 s.
Inside one process the data and indicator caches are shared, so parameter sweeps cost only the run time.

## The model (identical for everyone)

- **Decision at the close, fill at the next open.** `onDay(ctx)` is called once per trading day after the close and
  sees data up to and including that close. Its orders fill at the next trading day's **open** (`--fill open`, default).
  Stress mode: `--fill close` fills at the next day's **close** (the owner was late). `--fill sameclose` fills at the
  decision close itself: idealised, only used to check this file against `engine.js`.
- **Costs** are slippage on the fill price: a buy fills at `price x (1 + costs)`, a sell at `price x (1 - costs)`.
  Default 0.05% per side (`--costs 0.0005`); stress 0.20% (`--stress` = `--fill close --costs 0.002`).
- **Credits.** 1 credit = 0.1% of the starting money, fixed for the whole run ($10 of $10,000; 1,000 credits = everything).
  A buy of N credits spends exactly N x $10 of cash (the cost comes out of the shares you get). Fractional shares.
- **Splits.** TRAIN 2016-12-01..2021-12-31 (tune here only), TEST 2022-01-03..2026-11-27 (never tune on it), FULL
  2016-12-01..2026-11-27. A run starts fresh: $10,000 cash at the close of the trading day *before* `from` (shown as the
  first date of PERIOD), the first decision is made at that close, the first orders fill at `from`'s open. So a split's
  daily returns are exactly the returns of its own days. Indicators may use any earlier history for warm-up (the data
  starts 2016-11-30, so in TRAIN/FULL a rule that needs 30 days of history cannot fire before mid-January 2017).
  The orders from the last close of a run are not filled; they are reported as `pending` (`--signals` prints them: that
  is "tomorrow's alert").
- **Order of a fill.** All sells first (in the order given), then buys. A buy bigger than the cash is skipped
  (`--cash skip`, default, like the live engine) or reduced to the cash left (`--cash partial`). Cash never goes negative.
  No interest on cash, no leverage, no shorting, no taxes, no dividends paid out (prices are dividend-adjusted, so returns
  include dividends).
- **Missing prices.** An order for a stock with no price on the fill day is skipped (listed in `skips`). Positions are
  valued at their last known close. A held stock with no price for 10 trading days in a row (delisted, e.g. KVUE in
  Nov 2026) is sold at its last price.
- **Idle cash in SPY** (`--park spy`, or `park: 'SPY'` in code): at every fill, SPY is sold first if the buys need the
  money, and all leftover cash is put into SPY. The strategy then must not trade SPY itself, and should size its buys
  with `ctx.portfolio.buyingPower` (cash + SPY). For the hand copier these are "Sell N credits of SPY" / "Buy SPY with
  the rest" orders; they are counted as orders (fills) like any other.

## Writing a strategy

```js
// research/strategies/mine.js
module.exports = {
  name: 'mine',
  defaults: { drop: 10, credits: 5 },          // overridable with --params '{"drop":12}'
  create(params, env) {                        // called once per run: keep your state here
    const held = new Set();
    return {
      onDay(ctx) {                             // after each close; return an order, an array of orders, or nothing
        const orders = [];
        for (const t of ctx.universe) {        // stocks with a price today
          const d = ctx.dropFromHigh(t, 7);    // today's close vs the highest close of the 7 days before (fraction)
          if (d != null && d <= -params.drop / 100 && !ctx.position(t))
            orders.push({ type: 'buy', t, credits: params.credits, why: 'dip' });
        }
        return orders;
      }
    };
  }
};
```

Orders (anything else throws):

| Order | Meaning for the hand copier |
|---|---|
| `{ type: 'buy', t, credits: N }` / `{ type: 'buy', t, dollars: X }` | Buy N credits / $X of t |
| `{ type: 'buy', t, allCash: true }` | Buy t with all the cash left |
| `{ type: 'sell', t, all: true }` (also `fraction: 'all'`, or no amount) | Sell all of t |
| `{ type: 'sell', t, fraction: 0.5 }` / `credits: N` / `dollars: X` | Sell half / N credits / $X of t |
| `{ type: 'alert', t, msg }` | A note only (e.g. a Generational dip for a manual decision) |

Optional on any order: `why` (text, kept in the trade log) and `tag` (any value, returned in `ctx.recentFills` /
`ctx.recentSkips` so the strategy can tell which of its orders were filled or skipped).

### The context `ctx` (read-only, frozen)

Every price or indicator function takes an optional last argument `ago` (0 = today's close, 1 = yesterday, ...). A
negative or fractional `ago` throws `LookAheadError`. Values that do not exist (before a listing, inside a gap, not
enough history) are `null`, so always check `== null`. Prices are adjusted for splits and dividends. Fractions, not
percents: `-0.1` means 10% down.

| Member | Value |
|---|---|
| `date`, `index`, `runDay`, `weekday`, `isFirstDay`, `isLastDay` | The day being decided (`runDay` 0 = the run's first decision) |
| `params`, `credit`, `costs`, `fill`, `startCash` | Run settings (`credit` = $ per credit) |
| `universe` | Symbols of the run's universe that have a close today |
| `portfolio` | `{ cash, parked, buyingPower, invested, equity, count, positions }` at today's close |
| `position(t)` | `{ shares, cost, avgPrice, price, value, invested, proceeds, firstDate, daysHeld, buys, sells, lastBuyDate, lastBuyPrice, lowestBuyPrice }` or null. Prices paid include costs |
| `recentFills`, `recentSkips` | What happened to your previous orders (filled, or skipped with a `reason`) |
| `close(t, ago)`, `open`, `low`, `rawClose` | Daily values (`rawClose` = split-adjusted only) |
| `sma(t, n, ago)` | Average of the n closes ending at that day |
| `highestClose(t, n, ago)`, `lowestClose`, `lowestLow` | Rolling extremes over n days ending at that day (52-week high = `highestClose(t, 252)`) |
| `dropFromHigh(t, n, ago)` | Close vs the highest close of the n days *before* it (the Mega Dip measure) |
| `drawdown(t, n = 252, ago)` | Close vs the highest close of the n days ending at it |
| `ret(t, n, ago)` | n-day return |
| `rsi(t, n, ago)` | Wilder RSI, e.g. `rsi(t, 2)`, `rsi(t, 14)` |
| `vol(t, n, ago)` | Standard deviation of the last n daily returns (not annualised) |
| `industry(t)`, `peers(t)` | Industry (today's classification); the other universe members in it |
| `industryMedian(t, name, ...args)` | Median of indicator `name` over t's peers (t excluded), null if fewer than 2 have a value. `peerValues` gives the list |
| `regime()` | `{ spy, spySma200, spyAbove200, spyDrawdown, spyRet20, vix }` |
| `fundamentals(t)` | **Today's** `{ name, ind, cap, pm, de, cov }` from data/info.json: look-ahead on past dates |
| `capEst(t, ago)`, `capPercentile(t)` | Estimated market cap on that day ($bn = today's share count x that day's price) and its rank among the universe (0 = smallest) |
| `safe(t, { mode })` | Dip Radar's safety filter: `'current'` = engine.js on today's fundamentals and caps (most look-ahead); `'est'` = today's profit/interest-cover numbers, size by `capEst` on that day; `'off'` = always true. Funds are always safe |
| `has(t)`, `isStock(t)`, `median(list)` | Helpers |

All indicators are causal (the value at day j uses days <= j only) and computed once per symbol, then cached.
`SPY` and `^VIX` are always readable; `SPY` is always tradable.

## Outputs

The table shows, per run: total return, CAGR, max drawdown, worst calendar year (`*` = partial year), annualised
volatility, Sharpe (rf 0, daily), average share of the money invested (INVEST, SPY parking included), number of fills
(= orders the owner would place), fills per week (average and busiest week), win rate of closed trades / of all trades
with the positions still open at the end counted at their last close, average/median holding time in trading days,
the worst single trade including open positions, and SPY buy-and-hold over the same dates (close of the day before
`from` to the close of `to`, no costs). Below it: trade details, time in stocks, skipped buys, max positions, costs
paid, alerts, drawdown dates, and a per-calendar-year table (strategy vs SPY, from the FULL run).

`--json` prints the same as data (`--trades`, `--fills`, `--curve`, `--signals` add the trade list, every fill, the daily
equity curve and the pending orders).

In code:

```js
const bt = require('./research/backtest');
const data = bt.loadData();                                   // once
for (const g of [10, 15, 20]) {
  const r = bt.run('current', { data, split: 'train', params: { sellGain: g } });   // also: costs, fill, universe, park, cashPolicy, from, to
  console.log(g, r.metrics.cagr, r.metrics.maxDD, r.benchmark.cagr);
}
// r has: metrics, benchmark (SPY), years, dates/equity/cash/invested/parked (daily), fills, skips, roundTrips,
// openPositions, alerts, signals (every order list with its decision date), pending. bt.summarize(r) drops the daily arrays.
```

## Tests (`node research/test-backtest.js`)

- **No look-ahead:** every accessor throws on a negative or fractional `ago`; a strategy that reads tomorrow stops the
  run; the context is frozen and exposes no price arrays; running on the data cut at a date gives exactly the same
  orders, fills, alerts and indicator values up to that date as running on the full data (current.js with two safety
  modes and an indicator probe that touches every indicator, at two cut dates).
- **Fills** happen at the next open (or next close in stress mode); **costs** are charged on both sides; **cash never
  goes negative** (a greedy random strategy, both cash policies, both fill modes; cash rebuilt from the fills matches).
- A **synthetic series** gives the hand-computed equity curve, trade result and metrics, with and without costs.
- **SPY buy-and-hold** matches SPY's own adjusted prices read straight from the file, on TRAIN, TEST and FULL.
- **current.js equals engine.js:** with idealised same-close fills and no costs, on real closes from 2018-03 to 2020-12
  (with the cash running out in the 2020 crash), the backtester and the live `engine.js` make the same 930 trades, the
  same Generational alerts and the same final value. The engine's ladder cases (tests/engine.test.js) also pass.
- Park mode, delisting, the per-year table, trades per week, and speed.

## Data and biases: read before trusting a number

- **Survivorship bias.** The universe is the 503 stocks in the S&P 500 *today*. Companies that collapsed, were bought
  cheaply or were dropped from the index are missing, and stocks that were added after big gains are present for their
  whole history. Dip buying is exactly the strategy this flatters most (the dips that never recovered are missing).
  Treat any result on `sp500` as optimistic; confirm on `--universe sectors` (11 sector funds + SPY, no survivorship).
- **Current fundamentals.** data/info.json holds today's market caps, margins and interest cover. `safe(t, {mode:'current'})`
  (current.js default) uses them for every past date: a strong look-ahead, because today's big profitable companies are
  largely the past winners. `mode:'est'` removes most of the size look-ahead (cap estimated from that day's price);
  `mode:'off'` removes all of it. Report results with the filter off or 'est' alongside.
- **Industries** are today's classification. **Adjusted prices**: the trade log's prices are dividend-adjusted, so they
  differ from what the owner sees in the brokerage; the returns are right.
- **Data quirks:** KVUE has one day of data; SNDK has no prices from 2026-11-20; XLC starts 2018-06-19. The last day in
  the file (today, incomplete) is dropped.
- **Honest process:** tune on TRAIN only, prefer parameter plateaus over peaks, look at TEST once, run finalists on
  `sectors` and with `--stress`.

## Reference results: current.js vs SPY (fill next open, 0.05% costs, safety filter on today's fundamentals)

| Variant | Split | Total | CAGR | Max DD | Sharpe | Fills (avg/wk, busiest wk) | SPY total / CAGR / max DD |
|---|---|---|---|---|---|---|---|
| Never sell | TRAIN | +227.5% | 26.3% | -36.5% | 1.18 | 145 (0.5, 10) | +136.9% / 18.5% / -33.7% |
| Never sell | TEST | +146.0% | 20.1% | -37.6% | 0.77 | 139 (0.5, 28) | +63.4% / 10.5% / -24.5% |
| Never sell | FULL | +640.1% | 22.2% | -36.5% | 0.97 | 145 (0.3, 10) | +287.0% / 14.5% / -33.7% |
| Sell at +15% | TRAIN | +108.5% | 15.5% | -40.6% | 0.79 | 1,652 (6.2, 42) | +136.9% / 18.5% / -33.7% |
| Sell at +15% | TEST | +118.6% | 17.3% | -29.5% | 0.86 | 2,067 (8.1, 38) | +63.4% / 10.5% / -24.5% |
| Sell at +15% | FULL | +309.7% | 15.2% | -40.6% | 0.79 | 4,364 (8.4, 67) | +287.0% / 14.5% / -33.7% |

"Never sell" spends all the money within a few weeks of the start (all 145 buys of the FULL run are in 2017) and then
just holds about 70 of today's survivors, so its lead over SPY is mostly survivorship bias, not dip timing.
With "+15%", every closed trade is a winner by construction; the losers stay open (worst open position -75%).
With the size filter judged on that day's estimated cap instead of today's (`safety: 'est'`), "+15%" falls to 12.1% CAGR
FULL and 10.4% TEST, about SPY or below. Run `node research/backtest.js current --params '{"sellGain":15}'` for the full table.
