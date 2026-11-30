# Dip Radar strategy research: final results

Judge's report, 30 November 2026. Every number below was re-run with the shared backtester (`research/backtest.js`)
under identical settings. Prices are adjusted for splits and dividends; the incomplete last day (2026-11-30) is dropped.

## Audit corrections (30 November 2026, read these first)

An audit of this report found mistakes. Where the text below disagrees with this section, this section wins.

- **The membership probe missed MRNA.** Moderna only joined the S&P 500 around 2021-07-21, but the probe let the
  rules buy it before that. With MRNA blocked before its join date, the 10-year probe result is **16.0% a year,
  worst drop -37%, Sharpe 0.77**, against SPY's **14.5%, -34%, 0.84**. So the line "over all 10 years it was still
  ahead of SPY (18.9% vs 14.5%)" is **withdrawn**: it earned a little more than SPY with deeper drops and a lower
  Sharpe ratio, which is not "ahead".
- **All of the TRAIN period's (2017-2021) lead over SPY came from 2020.**
- **Random picks did as well.** With the same exits (+5% or 20 days) and the same slots, picking candidates at random
  instead of "biggest 5-day fall first" made **10.7% +/- 3.5 a year** after the membership correction, about the
  same as the signal. The ranking is not shown to add anything.
- **"Every neighbour beats today's rules" is false for a few neighbouring settings.** Most do, not all.
- **Realistic expectation:** results like SPY or worse, with deeper drops. The rules are a disciplined way to trade
  (every trade ends within about 4 weeks, and they beat the old Mega Dip rules on equal terms), not a proven edge.
  Practice first.

---

## 1. For the owner: the short version

**The pick: "Pullback Bounce."** It buys good S&P 500 stocks after a short drop and sells them on the bounce.
It is the only rule set that clearly beat today's Dip Radar rules in the 2022-2026 test (the years we never tuned on).

**The rules (decided on closing prices, orders placed in the afternoon for the next morning's open):**

1. **Sell** all of a stock when it closes **5% or more above the price you paid**, or once you have held it for **20 trading days** (about 4 weeks), whichever comes first.
2. **Buy** an S&P 500 stock when both of these are true at the close:
   - it is **above its 200-day average** price (a stock that is doing well over the long run), and
   - it closed **5% or more below its highest close of the previous 5 trading days** (a short dip).
3. Each buy is **one tenth of your account** (100 credits at the start; the number grows or shrinks with the account).
4. Hold **at most 10 stocks**, and make **at most 3 new buys a day**. If more stocks qualify, buy the ones that fell most over the last 5 days.
5. No extra buys, no stop-loss, no market or industry pause, no company-quality filter. All other money sits in cash.

**What it is like to run:** about **6-7 orders a week** (busiest week 21). Orders come on about half of the trading days,
usually 2 (at most 8). A typical stock is held 3 weeks. About two trades in three make money. The alert says
"Buy N credits of X" or "Sell all of X". Place them **every afternoon after 3 PM PT as orders for the next open**.

**How it did in the backtest (start $10,000, next-open fills, 0.05% cost per trade):**

| Period | Pullback Bounce | Today's rules (sell at +15%) | SPY buy-and-hold |
|---|---|---|---|
| 2022-2026 test (never tuned on) | **+23.3% a year**, worst fall -23.5% | +17.3% a year, worst fall -29.5% | +10.5% a year, worst fall -24.5% |
| 2017-2021 tuning period | +36.3% a year, worst fall -26.6% | +15.5%, -40.6% | +18.5%, -33.7% |
| All 10 years | +29.3% a year, worst fall -28.4% | +15.2%, -40.6% | +14.5%, -33.7% |

Its losing calendar years were 2018 (-0.9%) and 2022 (-6.3%, while SPY lost 18.2%).

**Please read this honest warning before using real money.**

- **The big numbers are flattered.** The test only contains companies that are in the S&P 500 *today*. About one
  trade in five in 2022-2026 was in a stock that was **not yet in the S&P 500** at the time and joined later because
  it had soared (Super Micro, Carvana, Coinbase, Palantir, Bloom Energy...), and those trades made about 60% of the profit. When I blocked buys
  before each company's (approximate) join date, the 2022-2026 result fell from 23.3% to **about 10% a year, the same
  as SPY**, and with more ups and downs. Over all 10 years it was still ahead of SPY (18.9% vs 14.5% a year) because
  2017-2021, and especially 2020, went very well.
- **It needs prompt orders and low costs.** If the orders fill at the next day's *close* instead of the open, or the
  costs are 0.20% instead of 0.05%, the 2022-2026 result falls to about 14% a year in the normal test, and to
  2-5% a year in the corrected one (below SPY).
- **Single trades can hurt.** The worst trade lost 48% (Intel, October 2026), which is about 5% of the account.
- **In 2022-2026, none of the dip-buying rule sets we tried beat simply holding SPY after these corrections**
  (today's rules only do with their safety filter run on today's numbers, which is hindsight). The Pullback Bounce is
  the best of them and better than today's rules on equal terms, but the realistic
  expectation is **"roughly SPY, with bigger swings"**, not 20-30% a year.

**What I suggest:** run it with the practice money in Dip Radar for at least 2-3 months and compare with SPY before
copying it with real money; if you copy it, place every order for the next open, and only use money you can
watch fall 30-40% without selling in a panic.

---

## 2. The final rules, exactly (for the engineer)

Strategy file: `research/strategies/pullback.js` (self-contained; it makes exactly the same orders as
`research/strategies/reversion-pullback.js`, checked fill by fill on TRAIN, TEST and FULL, normal and stress fills,
with and without idle cash in SPY, and on the sector funds). Run: `node research/backtest.js pullback`.

- **Universe:** the current S&P 500 members (live: the day's `sp500.txt` list). No fundamentals or size filter.
  (Optional, off by default: `minSizePct` skips the smallest X% by market value that day; see section 5.)
- **Timing:** decide after each close (1 PM PT) using that day's closes; alert in the afternoon; orders are queued as
  market orders and fill at the next trading day's open. Prices are split- and dividend-adjusted.
- **Indicators** (all on daily closes, all ending at today's close):
  - `avg200` = average of the last 200 closes including today (needs 200 valid closes in a row, else no signal);
  - `high5` = highest close of the 5 trading days *before* today (needs 5 valid closes in a row);
  - `ret5` = today's close / the close 5 trading days ago - 1 (ranking only).
- **Each day, in this order:**
  1. Equity `E` = cash + all holdings at today's close. `slot` = `E / 10` dollars.
  2. **Sells**, for each held stock with a close today: if `close >= avgPrice x 1.05` then "Sell all of X";
     else if `daysHeld >= 20` then "Sell all of X". `avgPrice` = dollars paid including costs / shares.
     `daysHeld` = trading days since the day the buy was *filled* (the fill day is 0, so the time sale is decided at
     the 20th close after the fill and executed at the next open). A held stock with no close today is not sold that day.
  3. Money available for buys `A` = cash + for each sale today `close x shares x (1 - costs) x 0.97` (a 3% margin
     for an opening gap).
  4. If fewer than 10 stocks remain held: candidates = stocks with a close today, not held, not sold today,
     `close > avg200` (strict) and `close <= 0.95 x high5`. Sort by `ret5` ascending; ties by symbol A to Z.
  5. For each candidate, while held < 10 and new buys today < 3: `dollars = min(slot, 0.985 x A)`;
     if `dollars < 0.5 x slot`, stop buying for the day; `credits = floor(dollars / credit)` (credit = $10 = 0.1% of
     the $10,000 start); order "Buy `credits` credits of X"; `A -= credits x credit`.
- **Fills** (broker step): all sells first, then buys. A buy larger than the cash at the fill is skipped; a stock with
  no price at the fill is skipped. Cash never goes negative. No margin, no shorting. A stock may be bought again the
  day after it was sold (there is no cooldown).
- **Missing data / delisting:** a stock without a close is ignored that day; a held stock with no price for 10
  trading days is sold at its last price. Splits need split-adjusted history (Dip Radar already rescales on a split).
- **Credits grow with the account:** N = floor(account value / 10 / $10), e.g. 123 credits at $12,340.
- Known quirk: share-class pairs (GOOG/GOOGL, FOX/FOXA, NWS/NWSA) count as separate stocks, as in the backtest.

---

## 3. All candidates under identical settings

Cells are **CAGR % / max drawdown % / Sharpe** (rf 0). Normal = signal at the close, fill at the next open, 0.05% per
side. Stress = fill at the next day's close, 0.20% per side. Start $10,000, no leverage. SPY buy-and-hold on the same
dates: TRAIN 18.5 / -34 / 1.00, TEST 10.5 / -24 / 0.66, FULL 14.5 / -34 / 0.84 (the SPY row below is the "buy SPY
with costs" strategy). The current rules hold their losers forever; their 100% closed-trade win rate is by construction.

| Strategy | TRAIN | TEST | FULL | TEST stress | FULL stress | TEST, next open, 0.20% | Sector funds FULL | Orders a week (FULL) |
|---|---|---|---|---|---|---|---|---|
| SPY buy-and-hold | 18.4 / -34 / 1.00 | 10.4 / -24 / 0.66 | 14.5 / -34 / 0.84 | 10.3 / -25 / 0.65 | 14.5 / -34 / 0.84 | 10.4 / -24 / 0.65 | 14.5 / -34 / 0.84 | 0.0 |
| Current rules, sell at +15% (reference, today's safety filter) | 15.5 / -41 / 0.79 | 17.3 / -29 / 0.86 | 15.2 / -41 / 0.79 | 15.8 / -30 / 0.79 | 14.7 / -41 / 0.76 | 17.4 / -30 / 0.86 | 0.0 / -0 / 0.81 | 8.4 |
| Current rules +15%, size judged that day | 14.1 / -38 / 0.75 | 10.4 / -32 / 0.56 | 12.1 / -38 / 0.66 | 9.8 / -33 / 0.53 | 11.9 / -39 / 0.65 | 10.6 / -32 / 0.57 | 0.0 / -0 / 0.81 | 7.3 |
| Current rules +15%, no safety filter | 19.8 / -41 / 0.94 | 12.3 / -33 / 0.62 | 15.3 / -41 / 0.78 | 12.5 / -36 / 0.62 | 15.3 / -40 / 0.77 | 12.8 / -33 / 0.64 | 0.0 / -0 / 0.81 | 10.4 |
| Current rules +15%, idle cash in SPY | 22.9 / -41 / 1.03 | 16.2 / -32 / 0.78 | 19.2 / -41 / 0.92 | 14.7 / -33 / 0.72 | 18.2 / -41 / 0.87 | 15.7 / -33 / 0.76 | 14.5 / -34 / 0.84 | 12.3 |
| **Pullback Bounce (winner, B1)** | **36.3 / -27 / 1.48** | **23.3 / -23 / 0.95** | **29.3 / -28 / 1.19** | **14.7 / -28 / 0.66** | **16.5 / -34 / 0.75** | **14.2 / -24 / 0.65** | 1.2 / -22 / 0.20 | 6.5 |
| Pullback Bounce, idle cash in SPY | 41.4 / -27 / 1.58 | 23.7 / -24 / 0.94 | 31.9 / -29 / 1.24 | 14.1 / -29 / 0.64 | 18.0 / -35 / 0.79 | 13.2 / -25 / 0.61 | n/a | 8.8 |
| Pullback with brakes (B2) | 27.8 / -14 / 1.52 | 18.7 / -20 / 0.95 | 23.3 / -27 / 1.22 | 12.3 / -26 / 0.66 | 15.8 / -35 / 0.87 | 14.2 / -20 / 0.75 | 0.8 / -2 / 0.73 | 6.3 |
| Pullback with brakes, idle cash in SPY | 32.2 / -28 / 1.39 | 22.5 / -21 / 1.02 | 27.3 / -28 / 1.20 | 14.3 / -28 / 0.70 | 17.6 / -33 / 0.85 | 15.5 / -22 / 0.75 | 14.9 / -34 / 0.86 | 8.7 |
| Bounce with brakes (B3) | 26.8 / -14 / 1.49 | 12.8 / -20 / 0.68 | 19.6 / -24 / 1.04 | 4.3 / -20 / 0.31 | 13.2 / -26 / 0.76 | 6.5 / -20 / 0.41 | 0.7 / -2 / 0.64 | 8.6 |
| Quick Bounce, cash (A-B) | 27.9 / -18 / 1.29 | 14.2 / -34 / 0.63 | 19.4 / -41 / 0.86 | 1.4 / -36 / 0.19 | 15.8 / -42 / 0.70 | 6.0 / -35 / 0.35 | 0.1 / -1 / 0.17 | 6.8 |
| Quick Bounce + SPY (A-A) | 35.6 / -34 / 1.39 | 5.9 / -41 / 0.35 | 19.7 / -46 / 0.83 | -1.3 / -42 / 0.08 | 13.7 / -43 / 0.61 | -1.2 / -44 / 0.09 | 14.4 / -34 / 0.83 | 5.9 |
| Quick Bounce simple + SPY (A-C) | 32.0 / -34 / 1.33 | 7.1 / -40 / 0.40 | 18.8 / -44 / 0.83 | 5.0 / -41 / 0.32 | 13.1 / -44 / 0.63 | 1.0 / -42 / 0.16 | 14.4 / -34 / 0.83 | 5.7 |
| Current + SPY core + 1-year limit (D-A) | 25.2 / -38 / 1.15 | 14.6 / -32 / 0.71 | 19.2 / -38 / 0.95 | 13.4 / -33 / 0.66 | 18.3 / -38 / 0.90 | 13.8 / -33 / 0.67 | 14.5 / -34 / 0.84 | 13.2 |
| Ladder 1.5%, 5% cap, SPY core (D-B) | 32.2 / -41 / 1.32 | 11.8 / -38 / 0.58 | 24.7 / -41 / 1.07 | 9.3 / -39 / 0.49 | 19.6 / -40 / 0.89 | 10.3 / -38 / 0.52 | 14.5 / -34 / 0.84 | 6.5 |
| One 3% buy per dip, SPY core (D-C) | 28.1 / -39 / 1.22 | 12.2 / -35 / 0.63 | 20.6 / -39 / 0.97 | 12.0 / -35 / 0.61 | 21.1 / -41 / 0.96 | 12.8 / -36 / 0.65 | 14.5 / -34 / 0.84 | 4.2 |
| Deep Dip 10 + SPY (C-A) | 29.8 / -39 / 1.21 | -7.4 / -64 / -0.11 | 13.1 / -52 / 0.59 | -7.8 / -65 / -0.12 | 12.9 / -51 / 0.59 | -7.3 / -64 / -0.11 | 14.3 / -34 / 0.82 | 0.4 |
| Deep Dip staged + SPY (C-B) | 30.5 / -39 / 1.27 | -5.0 / -48 / -0.06 | 14.6 / -39 / 0.66 | -4.6 / -51 / -0.03 | 13.5 / -42 / 0.63 | -5.5 / -49 / -0.07 | 14.5 / -34 / 0.83 | 0.8 |
| Deep Dip 20 + SPY (C-C) | 23.6 / -38 / 1.10 | 4.4 / -39 / 0.29 | 13.9 / -39 / 0.68 | 1.8 / -40 / 0.20 | 12.1 / -42 / 0.61 | 3.8 / -40 / 0.28 | 14.5 / -34 / 0.84 | 1.6 |

The research agents' reported numbers reproduced exactly. "Sector funds" runs the same rules on the 11 sector funds +
SPY (no survivorship); "n/a" = the rule trades SPY itself, which conflicts with SPY parking in that universe.

---

## 4. The winner in detail (normal fills unless stated)

| | TRAIN 2016-12-01..2021-12-31 | TEST 2022-01-03..2026-11-27 | FULL | FULL stress |
|---|---|---|---|---|
| Total return | +382.6% | +179.9% | +1,202.9% | +358.4% |
| CAGR | 36.3% | 23.3% | 29.3% | 16.5% |
| Max drawdown | -26.6% (Sep-Dec 2018, recovered Jul 2019) | -23.5% (Feb-Apr 2025, recovered Jul 2025) | -28.4% (Nov 2021-Sep 2022, recovered Jul 2023) | -34.1% |
| Worst calendar year | 2018 -0.9% | 2022 -2.5% (fresh start Jan 2022) | 2022 -6.3% | 2018 -11.9% |
| Volatility / Sharpe | 22.6% / 1.48 | 25.6% / 0.95 | 24.1% / 1.19 | 24.3% / 0.75 |
| SPY CAGR / max DD / Sharpe | 18.5% / -33.7% / 1.00 | 10.5% / -24.5% / 0.66 | 14.5% / -33.7% / 0.84 | same |
| Money invested (average) | 80% | 95% | 88% | 88% |
| Orders (fills) / a week / busiest week | 1,554 / 5.8 / 21 | 1,804 / 7.0 / 19 | 3,370 / 6.5 / 21 | 3,208 / 6.1 / 21 |
| Closed trades, win rate | 773, 70% | 897, 65% | 1,680, 67% | 1,599, 64% |
| Holding days, average / median | 13.5 / 15 | 13.4 / 15 | 13.4 / 15 | 14.1 / 16 |
| Worst single trade | -43% PCG (Mar 2020) | -48% INTC (Oct 2026) | -48% INTC | -55% PCG |
| Costs paid | $1,807 | $1,560 | $9,117 | $15,849 |

- Exits: 59% at the +5% target (average +7.3%, since opening gaps often overshoot), 41% at the 20-day limit (average
  -6.4%, only 21% of those are winners). Closed trades worse than -10%: 181 of 1,680; worse than -20%: 53; worse than -30%: 13.
- Orders arrive on 48% of trading days; median 2 orders on those days, 90th percentile 5, maximum 8 in one day.
- Other fill and cost assumptions, TEST / FULL CAGR: next open 0.10%: 20.7% / 26.6%; next open 0.20%: 14.2% / 20.6%;
  next close 0.10%: 13.8% / 17.6%; next close 0.20% (stress): 14.7% / 16.5%.
- Same rules with idle cash in SPY: TEST 23.7%, FULL 31.9% (Sharpe 1.24), but 2.3 more orders a week and a slightly
  deeper drawdown, because the strategy is already 88-95% invested. Not worth it.

**Calendar years** (FULL run; 2026 to 27 Nov):

| Year | Pullback Bounce | Pullback, stress | Current +15% | Current +15%, stress | SPY |
|---|---|---|---|---|---|
| 2017 | +8.8% | +7.0% | +10.6% | +9.5% | +21.7% |
| 2018 | -0.9% | -11.9% | -4.5% | -4.5% | -4.6% |
| 2019 | +43.9% | +39.4% | +43.9% | +41.5% | +31.2% |
| 2020 | +139.8% | +65.7% | +11.5% | +11.0% | +18.3% |
| 2021 | +29.7% | +14.7% | +22.9% | +22.0% | +28.7% |
| 2022 | -6.3% | -10.8% | -16.0% | -20.1% | -18.2% |
| 2023 | +42.9% | +29.8% | +42.2% | +45.6% | +26.2% |
| 2024 | +35.6% | +14.6% | +16.6% | +18.2% | +24.9% |
| 2025 | +25.7% | +18.8% | +21.9% | +21.1% | +17.7% |
| 2026 | +18.2% | +16.4% | +15.7% | +18.2% | +7.6% |

2017 is low because the 200-day average needs 200 days of history (the data starts 2016-11-30), so it only starts
trading in September 2017. 2020 (+140%) is an outlier; without 2020 the other nine years compound to about 20.7% a
year vs 13.8% for SPY.

**Rolling start** (from 1 January of the year to 2026-11-27, CAGR / max DD / Sharpe):

| Start | Pullback Bounce | Same, membership-corrected (section 6) | Current +15% | SPY |
|---|---|---|---|---|
| 2017 | 29.6 / -28 / 1.19 | 19.1 / -28 / 0.89 | 15.3 / -41 / 0.80 | 14.4 / -34 / 0.83 |
| 2018 | 31.3 / -28 / 1.20 | 20.5 / -28 / 0.91 | 15.9 / -43 / 0.77 | 13.6 / -34 / 0.77 |
| 2019 | 36.5 / -28 / 1.34 | 23.7 / -28 / 1.01 | 16.5 / -41 / 0.79 | 16.1 / -34 / 0.87 |
| 2020 | 33.0 / -33 / 1.19 | 21.2 / -27 / 0.89 | 18.9 / -30 / 0.93 | 14.1 / -34 / 0.76 |
| 2021 | 23.9 / -28 / 0.98 | 13.3 / -23 / 0.65 | 16.1 / -34 / 0.81 | 13.4 / -24 / 0.83 |
| 2022 | 23.3 / -23 / 0.95 | 10.1 / -23 / 0.53 | 17.3 / -29 / 0.86 | 10.5 / -24 / 0.66 |
| 2023 | 31.9 / -23 / 1.24 | 14.5 / -23 / 0.70 | 21.8 / -20 / 1.33 | 19.3 / -19 / 1.23 |
| 2024 | 21.7 / -23 / 0.88 | 11.5 / -24 / 0.57 | 20.5 / -19 / 1.18 | 17.1 / -19 / 1.06 |
| 2025 | 15.2 / -24 / 0.64 | 16.7 / -23 / 0.71 | 22.4 / -18 / 1.10 | 13.2 / -19 / 0.79 |

---

## 5. Robustness (is it a plateau or a lucky peak?)

**Neighbours, one setting changed at a time** (CAGR / max DD / Sharpe; normal fills; TEST stress = next close, 0.20%):

| Variant | TRAIN | TEST | FULL | TEST stress | FULL stress |
|---|---|---|---|---|---|
| As chosen (5-day high, fall 5%, 200-day avg, sell +5% or 20 days, 10 slots, 3 a day) | 36.3 / -27 / 1.48 | 23.3 / -23 / 0.95 | 29.3 / -28 / 1.19 | 14.7 / -28 / 0.66 | 16.5 / -34 / 0.75 |
| Fall 4% | 31.9 / -25 / 1.33 | 16.7 / -25 / 0.74 | 25.6 / -29 / 1.08 | 17.7 / -27 / 0.78 | 19.2 / -31 / 0.84 |
| Fall 6% | 26.7 / -27 / 1.16 | 23.9 / -26 / 0.96 | 23.8 / -30 / 1.00 | 17.2 / -28 / 0.74 | 17.7 / -31 / 0.79 |
| 3-day high | 32.7 / -24 / 1.38 | 24.0 / -23 / 0.97 | 27.9 / -30 / 1.15 | 14.1 / -30 / 0.66 | 15.1 / -36 / 0.70 |
| 7-day high | 36.9 / -24 / 1.52 | 21.3 / -23 / 0.89 | 28.9 / -31 / 1.19 | 10.2 / -25 / 0.51 | 14.3 / -31 / 0.68 |
| 150-day average | 38.3 / -26 / 1.56 | 18.0 / -29 / 0.75 | 27.8 / -33 / 1.12 | 8.9 / -30 / 0.45 | 16.7 / -31 / 0.75 |
| 250-day average | 23.0 / -34 / 0.99 | 17.3 / -22 / 0.75 | 21.1 / -34 / 0.90 | 16.7 / -22 / 0.74 | 15.7 / -32 / 0.73 |
| Sell +4% | 31.4 / -27 / 1.29 | 19.8 / -24 / 0.84 | 25.0 / -29 / 1.04 | 11.3 / -26 / 0.54 | 15.4 / -30 / 0.70 |
| Sell +6% | 24.9 / -29 / 1.08 | 22.7 / -26 / 0.91 | 23.2 / -31 / 0.97 | 18.8 / -27 / 0.79 | 22.5 / -33 / 0.94 |
| Sell +8% | 28.3 / -29 / 1.17 | 26.3 / -27 / 1.00 | 26.2 / -29 / 1.04 | 19.7 / -30 / 0.79 | 21.8 / -30 / 0.91 |
| 15 days | 29.2 / -39 / 1.18 | 22.4 / -26 / 0.89 | 25.5 / -39 / 1.02 | 10.9 / -28 / 0.52 | 14.4 / -37 / 0.65 |
| 25 days | 27.3 / -31 / 1.14 | 16.8 / -26 / 0.76 | 21.8 / -34 / 0.94 | 18.4 / -25 / 0.84 | 22.2 / -29 / 0.96 |
| 30 days | 30.5 / -41 / 1.20 | 18.1 / -27 / 0.75 | 23.9 / -41 / 0.95 | 10.3 / -29 / 0.50 | 18.5 / -35 / 0.80 |
| 8 slots | 34.4 / -29 / 1.39 | 23.2 / -26 / 0.92 | 29.3 / -29 / 1.16 | 10.1 / -26 / 0.50 | 14.1 / -31 / 0.66 |
| 12 slots | 31.4 / -27 / 1.33 | 21.5 / -24 / 0.91 | 26.6 / -27 / 1.12 | 12.3 / -28 / 0.59 | 15.6 / -32 / 0.73 |
| 15 slots | 24.2 / -30 / 1.09 | 19.9 / -23 / 0.88 | 22.4 / -30 / 0.99 | 14.4 / -25 / 0.68 | 15.0 / -32 / 0.72 |
| No daily cap | 31.8 / -29 / 1.33 | 28.6 / -23 / 1.12 | 29.0 / -29 / 1.18 | 13.8 / -29 / 0.64 | 14.3 / -32 / 0.67 |
| 2 new a day | 35.9 / -25 / 1.49 | 23.6 / -26 / 0.97 | 29.2 / -31 / 1.20 | 14.9 / -27 / 0.68 | 16.6 / -33 / 0.76 |

- In the normal test, **every neighbour beats SPY and today's rules on TEST** (16.7-28.6% a year): the rule family is a
  real plateau there. But the exact TRAIN figure (36.3%) is a local peak: the TRAIN grid (220 configurations: fall 4-8%,
  sell +4..10%, 10-30 days, 10-20 slots, 100-250-day average, 3-10-day high, with and without a size check) averages
  about 28-29% around it, and with **random tie-breaks** instead of "biggest fall first" (6-8 seeds) the rule makes
  TRAIN 24.5% +/- 4.6 (min 20.4) and TEST 24.1% +/- 4.9 (min 17.3); under stress TRAIN 16.8% +/- 2.2 and TEST
  13.3% +/- 4.6 (min 5.1). **Use about 24% (normal) and 13-17% (stress) as the in-sample expectation, not 36%.**
  Which ten stocks happen to get the slots moves a 5-year result by about +/-5 points.
- A longer hold (30 days) looked slightly better under stress on TRAIN; it was worse on TEST (18.1% vs 23.3%), so the
  original 20 days stays (within noise either way).
- Fundamentals: Dip Radar's safety filter on today's numbers (look-ahead) gives TEST 22.5%; judged with that day's size
  ("est") 16.1%. Size check only (skip the smallest 20% that day, `minSizePct: 20`): TRAIN 22.2%, TEST 17.4%, FULL
  19.0% (TEST stress 16.1%, but 6.4% +/- 2.9 with random tie-breaks). Filters cost return and do not fix the bias
  (section 6), so the simplest version (no filter) is kept.
- Extra rules that did not earn their place: the market brake + 15% stop (B2) cut the TRAIN drawdown from -27% to -14%
  but not the TEST one (-20% vs -23%) and cost 4.6 points of TEST CAGR; the quicker "above the 5-day average" exit (B3)
  fails under stress (TEST 4.3%).

---

## 6. Bias checks (the important part)

### 6.1 Survivorship and "late joiner" bias: this is where most of the edge comes from

The data holds only the 503 companies in the S&P 500 today. That has two effects: (a) companies that collapsed and were
removed are missing; (b) companies that joined later after a huge rise are present for their whole history, including
the years *before* they were in the index. A "buy strong stocks after a dip" rule feeds on (b).

- **Top contributors.** Ten stocks made about 70% of the TEST profit: SMCI, SNDK, CVNA, MRNA, PANW, COIN, PLTR, CRWD,
  ANET, BE. By the approximate join dates below, trades opened before the company was in the S&P 500 were 21% of TEST
  trades but 61% of TEST profit (FULL: 26% of trades, 54% of profit; TRAIN: 33% and 40%). Without the best 5 / 10 / 20 stocks:
  TEST 13.8% / 8.2% / 5.4%, FULL 22.2% / 17.6% / 18.1%.
- **Membership probe (judge's check).** I wrote down approximate S&P 500 join dates, from memory, for 125 current
  members that joined after November 2016 (members that joined after mid-2025 are dated 2025-12-01; list in the
  appendix) and allowed buys only from those dates. The list is incomplete and dates may be off by weeks, so the
  probe still flatters every strategy, and stocks that were removed are still missing.

| Strategy (membership probe) | TRAIN | TEST | FULL | TEST stress | FULL stress | TEST next open 0.20% |
|---|---|---|---|---|---|---|
| **Pullback Bounce** | 28.8 / -28 / 1.32 | **10.1 / -23 / 0.53** | 18.9 / -28 / 0.89 | 2.2 / -28 / 0.21 | 8.5 / -33 / 0.48 | 4.5 / -24 / 0.30 |
| Pullback Bounce, random tie-breaks (8 seeds) | 18.1 +/- 2.6, Sharpe 0.90 | 10.3 +/- 5.4, Sharpe 0.56 | | 7.5 +/- 4.6 | | |
| Pullback Bounce, size check 20% | 17.4 / -37 / 0.87 | 18.8 / -24 / 0.87 (random tie-breaks 11.1 +/- 5.4) | 18.0 / -37 / 0.86 | 8.9 / -24 / 0.48 | 10.7 / -40 / 0.56 | 6.3 / -26 / 0.38 |
| Pullback with brakes (B2) | 24.4 / -20 / 1.51 | 9.9 / -22 / 0.60 | 17.8 / -20 / 1.05 | 1.3 / -23 / 0.17 | 10.1 / -28 / 0.64 | 1.1 / -28 / 0.15 |
| Current rules +15% (today's safety filter, look-ahead) | 13.4 / -37 / 0.77 | 16.0 / -23 / 0.89 | 14.0 / -37 / 0.81 | 15.9 / -23 / 0.88 | 13.4 / -40 / 0.74 | 16.4 / -24 / 0.91 |
| Current rules +15%, size judged that day | 13.2 / -38 / 0.74 | 11.4 / -26 / 0.65 | 11.9 / -38 / 0.68 | 9.2 / -28 / 0.54 | 11.3 / -39 / 0.64 | 10.7 / -26 / 0.61 |
| Current rules +15%, no filter | 15.7 / -43 / 0.77 | 9.4 / -25 / 0.55 | 12.7 / -43 / 0.68 | 8.8 / -27 / 0.52 | 12.2 / -43 / 0.66 | 9.0 / -25 / 0.53 |
| One 3% buy per dip + SPY core (D-C) | 25.9 / -40 / 1.19 | 11.5 / -29 / 0.64 | 17.9 / -40 / 0.90 | 12.2 / -29 / 0.67 | 19.0 / -40 / 0.94 | 10.7 / -29 / 0.61 |
| Quick Bounce, cash (A-B) | 25.4 / -14 / 1.32 | 11.6 / -26 / 0.56 | 17.2 / -27 / 0.83 | -3.3 / -31 / 0.00 | 10.2 / -32 / 0.54 | 4.5 / -27 / 0.30 |
| SPY | 18.5 / -34 / 1.00 | 10.5 / -24 / 0.66 | 14.5 / -34 / 0.84 | | | |

  With next-open fills at 0.10%: Pullback Bounce TEST 8.0 / -21 / 0.44, FULL 17.7 / -28 / 0.84; current rules (today's
  filter) TEST 15.8 / -23 / 0.88. Probe calendar years for the Pullback Bounce: 2017 +7.2, 2018 -5.2, 2019 +44.8,
  2020 +76.6, 2021 +39.2, 2022 -4.4, 2023 +19.9, **2024 -4.7 (SPY +24.9)**, 2025 +23.5, 2026 +15.2.

- **Event study (every signal, independent of slots and luck).** Each pullback signal (above the 200-day average, 5%
  below the 5-day high, one trade at a time per stock), bought at the next open and sold by the +5% / 20-day rule,
  0.05% costs, compared with SPY over the same days:

| Signals | TRAIN: number, average excess over SPY per trade (t) | TEST: number, excess (t) |
|---|---|---|
| All | 7,057, +0.27% (3.5) | 7,957, +0.14% (1.6) |
| In the index at the time (probe) | 5,488, **+0.09% (1.1)** | 7,015, **-0.11% (-1.2)** |
| Not yet in the index | 1,569, +0.91% (4.7) | 942, +2.00% (6.6) |
| In the index, filled at the next close with 0.20% costs | 5,361, -0.22% (-2.5) | 6,869, -0.41% (-4.3) |

  For companies that were really in the S&P 500 at the time, the pullback signal earned **nothing measurable over SPY**
  in either period, and lost to SPY with late fills and higher costs. The only positive pocket among members is the
  smallest 20% by size (TRAIN +0.78%, TEST +0.34% per trade), which is also where the remaining, unlisted late joiners
  and the missing collapses sit. The same check on today's Mega Dip entry (20-day hold) gave members +1.01% (TRAIN)
  and +0.45% (TEST) per trade; it is the most consistent raw signal, but see 6.5 for why it did not survive as a portfolio.

- **Missing collapses (removed companies)** are not in any probe. Rough cost: each extra disaster trade (a 10% slot
  losing 40%) costs about 4% of the account; one such trade a year is about -4 points of CAGR. The 20-day limit caps
  slow bleeds, but not gaps like the 2023 bank failures.

### 6.2 Current-fundamentals look-ahead
The winner uses **no fundamentals** and no market caps, so it has no look-ahead of this kind. The current rules'
17.3% TEST uses today's caps and profits for past dates; judged with that day's size it is 10.4%, with no filter 12.3%.
On equal terms the winner's margin over today's rules is larger (23.3% vs 10.4-12.3% normal; 14.7% vs 9.8-12.5% stress).

### 6.3 Sector funds + SPY (no survivorship)
The rules almost never fire on the calmer sector funds: 9% invested, FULL 1.2% CAGR. Scaled versions (fall 2.5-3%,
sell +2.5-3%) with idle cash in SPY: FULL 13.0-14.4% (TEST 8.0-9.8%) vs SPY 14.5% (10.5%); under stress 9.5-11.2%. As
designed with idle cash in SPY: 14.5% FULL, 10.7% TEST, the same as SPY. **No independent confirmation of an edge**,
the same finding as for every other family.

### 6.4 Costs and timing
The winner trades about 35 times its account a year (about 340 orders of 10%). Each extra 0.1% of cost per side costs
about 5-6 points of CAGR; a fill at the next close instead of the open costs about 7-9 points (much of the bounce
happens overnight). This is the strategy's main practical risk.

### 6.5 Combination tried by the judge and rejected
Today's Mega Dip entry (10% below the 7-day high and 5% below the 30-day average, market and industry brakes, no
safety filter) with one 10% buy and a 20-day hold looked best on TRAIN with the membership probe (30.2% / -16% /
1.46; random order 27.9% +/- 2.4; stress 25.1%). It **failed on TEST**: 13.2% normal, 10.0% with the probe (random
order 3.8% +/- 4.7), 4.5% with the probe under stress. Its TRAIN strength was the 2020 rebound.

---

## 7. Why the Pullback Bounce wins

- It is the only candidate that clearly beats today's rules on TEST under the agreed evaluation (23.3% vs 17.3% CAGR,
  Sharpe 0.95 vs 0.86, drawdown -23.5% vs -29.5%), with no fundamentals look-ahead; against today's rules on equal
  terms (no look-ahead filter) the margin is 11-13 points.
- It beats SPY on risk-adjusted terms in the agreed test (Sharpe TEST 0.95 vs 0.66, FULL 1.19 vs 0.84, smaller
  drawdowns), and every neighbouring setting does too. Under stress it only ties SPY on TEST (0.66 vs 0.66) and trails on
  FULL (0.75 vs 0.84). **Honest verdict: with the membership correction it does not beat SPY in 2022-2026 (10.1% vs
  10.5%, Sharpe 0.53 vs 0.66); over all 10 years it stays a little ahead (18.9% vs 14.5%, Sharpe 0.89 vs 0.84).**
- Today's rules are no better on equal terms. With the membership probe they look better on TEST only with the
  look-ahead safety filter (16.0%); with that day's size 11.4%, with no filter 9.4%, so about SPY as well. They also
  hold losers forever (worst open position -75%) and need 8 orders a week on average, up to 67 in the busiest week.
- It is the simplest strong rule: two buy conditions, two sell conditions, fixed slot size, nothing to override by hand,
  every trade over within about 4 weeks.
- Families A (Quick Bounce), C (Deep Dip) and D (overlays) all fall below SPY or below today's rules on TEST, or collapse
  under stress (see section 3).

## 8. Runner-ups

1. **Pullback with brakes (B2)**: same buys, but no new buys when SPY closed 2%+ below its 7-day high, and a stop at
   -15%. Calmer in-sample (TRAIN drawdown -14%) with the same TEST Sharpe (0.95) but 4.6 points less CAGR (18.7%);
   idle cash in SPY makes it 22.5% / -21% / 1.02. Choose it if a smaller worst fall matters more than return.
   Same membership weakness (TEST 9.9%).
2. **Today's rules + 15% sell, idle cash in SPY**: the smallest change to the live engine; robust to late fills (TEST
   stress 14.7%) and low turnover, but below today's rules on TEST (16.2% vs 17.3%) and dependent on the look-ahead filter.
3. **One 3% buy per dip + SPY core (D-C)**: best FULL result under stress among the overlays (21.1%), about SPY on TEST.

---

## 9. Method

- Shared backtester, identical settings: start $10,000 (1 credit = $10), decision at the close, fill at the next open,
  0.05% per side; stress = fill at the next close and 0.20%; also next open 0.10% / 0.20% and next close 0.10%.
  TRAIN 2016-12-01..2021-12-31 (tuning only), TEST 2022-01-03..2026-11-27, FULL both. Each split starts fresh with cash.
  Sharpe rf 0 on daily returns. SPY buy-and-hold on the same dates is the benchmark.
- All 19 candidate/reference configurations re-run on TRAIN, TEST, FULL in four fill/cost modes plus the sector-fund
  universe. Every research agent's headline number reproduced.
- Robustness: a 220-configuration TRAIN grid (normal and stress) with neighbourhood averaging; random tie-breaks
  (6-8 seeds); one-at-a-time neighbours on all splits; rolling start years; top-contributor removal.
- Bias probes: the membership probe (join dates in the appendix, applied as a universe filter around the unchanged
  strategy), a size proxy (estimated market cap that day), the event study by membership and size, sector funds.
- The final strategy file `pullback.js` was checked fill by fill against `reversion-pullback.js` (27 runs identical).
- Selection discipline: the candidate's parameters were chosen on TRAIN by its research agent. The judge looked at TEST
  for the shortlisted families, for the neighbour table above, and for two TRAIN-motivated tweaks (30-day hold, Mega
  Dip Bounce), both of which were rejected; no parameter was changed because of TEST. Picking the best of about 12
  candidates on TEST is itself a mild selection effect, one more reason to discount the TEST figure.

## 10. Caveats

- Survivorship and late-joiner bias are large for this rule set (section 6.1). The realistic expectation is "about
  SPY, with bigger swings", possibly worse with late orders or higher costs.
- The membership probe is approximate (dates from memory, list incomplete, removed companies still missing).
- 10 positions of 10% each is concentrated: single trades lost up to 48%, and a 2020-style crash can take 25-30% off
  the account in weeks. There is no stop-loss and no market brake.
- Results depend on placing every order for the next open. Missing days changes the outcome.
- Adjusted prices: the brokerage shows unadjusted prices, so dollar prices in the trade log differ; percentages are right.
- Taxes are ignored. Almost every gain is short-term (held under a year), taxed as ordinary income in California.
- The 2026 data runs to 27 November; 2026 figures are partial.

## 11. Reproduce

```sh
node research/backtest.js pullback                         # TRAIN, TEST, FULL + per-year table
node research/backtest.js pullback --stress                # next close, 0.20%
node research/backtest.js pullback --fill open --costs 0.002
node research/backtest.js pullback --park both             # with and without idle cash in SPY
node research/backtest.js pullback --universe sectors      # sector funds + SPY
node research/backtest.js pullback --params '{"minSizePct":20}'   # optional size check
node research/backtest.js pullback --split full --signals  # tomorrow's orders from the last close
node research/backtest.js current --params '{"sellGain":15}'      # today's rules, for comparison
```

## Appendix: join dates used by the membership probe (approximate, from memory)

Stocks not listed are treated as members for the whole period. Buys are blocked before the date; held positions are
unaffected.

- 2017: ALGN 06-19, ARE 03-20, CBOE 03-01, IT 04-05, NCLH 10-13, RMD 07-26, SBAC 09-01, SNPS 03-20, RJF 03-20, AOS 07-26,
  PKG 07-26, MGM 07-26, EG 06-19, HLT 06-19.
- 2018: ANET 08-28, FANG 12-03, FTNT 10-11, JKHY 11-13, TTWO 03-19, MSCI 04-04, CPRT 07-02, BR 06-18, ROL 10-01, KEYS 11-13, HII 01-03.
- 2019: CDW 05-31, LDOS 08-09, NVR 09-26, TMUS 07-15, NOW 11-21, ODFL 12-09, WRB 12-05, STE 12-23, ZBRA 12-23, LVS 10-03,
  WAB 02-27, ATO 02-15, IEX 08-09.
- 2020: DPZ 05-12, DXCM 05-12, WST 05-22, TDY 06-22, TYL 06-22, TER 09-21, TSLA 12-21.
- 2021: GNRC 03-22, NXPI 03-22, PTC 04-20, MPWR 04-20, CRL 05-14, TRMB 01-21, BRO 09-20, TECH 08-30, FDS 12-20.
- 2022: ON 06-08, VICI 06-08, KDP 06-21, CSGP 06-21, INVH 09-19, EQT 10-03, TRGP 10-12, ACGL 11-01, PCG 10-03 (re-added),
  STLD 12-19, FSLR 12-19 (re-added).
- 2023: FICO 03-20, PODD 03-15, BG 03-15, AXON 05-04, PANW 06-20, BX 09-18, ABNB 09-18, HUBB 10-18, LULU 10-18, UBER 12-18, JBL 12-18.
- 2024: SMCI 03-18, DECK 03-18, VST 05-08, CRWD 06-24, KKR 06-24, GDDY 06-24, SW 07-08, PLTR 09-23, DELL 09-23, ERIE 09-23,
  TPL 11-26, APO 12-23, WDAY 12-23, LII 12-23.
- 2025: DASH 03-24, TKO 03-24, WSM 03-24, EXE 03-24, COIN 05-19, DDOG 07-09, XYZ 07-23, IBKR 08-28, APP 09-22, HOOD 09-22, EME 09-22.
- After mid-2025, dated 2025-12-01: BE, CASY, CIEN, COHR, CRH, CVNA, ECHO, FERG, FIX, FLEX, LITE, MRVL, RDDT, SNDK, TWLO,
  VEEV, VRT, ARES, VMRK, VYLR, SKYD.
- Spin-offs whose price history starts when they joined (CEG, GEHC, GEV, SOLV, VLTO, KVUE, Q, FDXF, HONA) are not listed.
