# Dip Radar

Practice-money tracker for one simple S&P 500 system, "Pullback Bounce". The code never places real trades:
it tells you the orders, and you copy them by hand in your own brokerage if you want to.
Site: https://jaydenpadhye-afk.github.io/dip-radar/

## The rules (all automatic, decided on closing prices)
Every trading day after the close (1 PM PT), using that day's closing prices:
1. **Sell all** of a stock when it closes **5% or more above the average price paid**, or once it has been held
   **20 trading days** (about 4 weeks), whichever comes first.
2. **Buy** an S&P 500 stock (not held, not sold today) when its close is **above its 200-day average** and
   **5% or more below its highest close of the 5 trading days before**. Biggest 5-day fall first.
3. Hold **at most 10 stocks**, at most **3 new buys a day**. Each buy is **one tenth of the account**, in credits
   (1 credit = $10 = 0.1% of the $10,000 practice start), rounded down.
4. Orders fill at the **next trading day's open** (6:30 AM PT), sells first. No stop-loss, no market filter, no news,
   no company-quality filter, no extra buys.

The exact spec is `research/strategies/pullback.js`; the numbers live in `config.json` (`rules`).
`engine.js` replays everything from `startDate` on every page load and every job run, so the site and the alerts
always agree. Its trades match the research backtester fill for fill (`tests/parity.test.js`).

## Honest test results (backtest, not a promise)
- On **today's** S&P 500 stocks: 2022 to Nov 2026 **+23.3% a year** vs SPY +10.5%; 10 years +29.3% vs +14.5%;
  worst drop -28% (SPY -34%). About 6-7 orders a week, typical hold 3 weeks, 2 of 3 trades win.
- **Corrected** for stocks that were not in the S&P 500 yet at the time: **about the same as SPY** (10.1% vs 10.5% a
  year for 2022-2026; over 10 years about 16% vs 14.5%, with a deeper worst drop, -37%). Random picks with the same
  exits did about as well.
- **Expect results roughly like the S&P 500 (SPY), with bigger swings. It is a disciplined system, not a proven edge.
  Practice first.** It still beat the old Mega Dip rules on equal terms, and every trade ends within about 4 weeks.

Details and corrections: `research/RESULTS.md` (read "Audit corrections" first).

## Alerts
One GitHub issue per trading day **with orders**, about **1:30 PM PT** (the GitHub iPhone app sends a push because
the issue @mentions you). Title like `Sell all of INTU · Buy 98 credits of AMD`. Place the orders **after 3 PM PT**
as market orders for the next open (6:30 AM PT). No orders: no issue. If more closing prices arrive later and the
orders change, one "Updated orders for ..." issue says what to cancel, what is new and what stays (sent once the
prices are complete, or on the last backup run). If every run of an evening failed to post, the next evening sends a
"Missed alert" issue for the orders the tracker filled anyway. Times are always Pacific (PT).

## What runs by itself
| Job | When | What it does |
|---|---|---|
| Market-hours scan (`live-scan.yml`) | About every 15 min while the market is open (6:30 AM to 1 PM PT); each check queues the next | Light: prices and today's opens of SPY, held stocks and stocks in pending orders (about 15 calls) to `data/live.json`, so the site shows today's fills and values. At 25 min after the close (16:25 New York time, 13:25 on early-close days) it starts the closing scan |
| Closing scan (`daily-scan.yml`) | Started by the chain about 1:25 PM PT; timers 21:30 UTC, backups 23:47 and 03:17 UTC | Saves every member's close **and open** (`data/prices.json`), confirms stock splits (Yahoo), runs the rules, posts the alert (`data/alerted.json` stops repeats). If under 90% of prices came in, the alert waits for a backup run; the last one sends it anyway with a note. Stops fetching after 50 min (the rest count as missing) |
| Update S&P 500 list | 25th of each month | Refreshes `sp500.txt` from Wikipedia |
| Download price history | Only when you run it by hand | Adds about a year of closes before the first saved day (keeps opens and splits) |

Scans pace themselves at about 46 Finnhub calls a minute (the free limit is 60), retry on errors, and only one scan
runs at a time.

## Data files
| File | What it holds |
|---|---|
| `data/prices.json` | `dates`, closes `c`, opens `o` (from the start date on), confirmed `splits` |
| `data/live.json` | Latest market-hours check: `day`, `tm` (New York time), `p` prices, `o` today's opens |
| `data/status.json` | Last closing scan (`close.day`, `close.filled`, `close.checked`, orders, alert) and last live check |
| `data/info.json` | Company names and industries |
| `data/alerted.json` | Which decision days were alerted, and with which orders |

## Setup
1. Add your Finnhub key as an Actions secret named `FINNHUB_KEY`.
2. Install the GitHub app and watch the repo (Custom → Issues) to get the order alerts.

## Tests
```sh
node tests/engine.test.js && node tests/notify.test.js && node tests/daily.test.js && node tests/parity.test.js
node research/test-backtest.js   # research backtester checks
```
`tests/parity.test.js` needs `research/history.json.gz` (not in git) and skips without it. `tests/daily.test.js`
runs the scans end to end against local fake Finnhub, Yahoo and GitHub servers.
