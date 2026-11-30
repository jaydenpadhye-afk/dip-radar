# Dip Radar

Practice-money tracker for S&P 500 dips. No real shares are bought or sold.
Site: https://jaydenpadhye-afk.github.io/dip-radar/

## What runs by itself
| Job | When | What it does |
|---|---|---|
| Market-hours scan | Every 15 min while the US market is open (each check queues the next one; GitHub's timer is the starter and backup) | Checks every stock's current price, lets Mega Dip buy during the day, opens an issue for each new Generational dip |
| Daily dip scan | Weekdays 21:30 UTC, after the close (backup runs at 23:47 and 03:17 UTC) | Saves closing prices, refreshes safety numbers weekly, saves the dated safety verdict, checks news for ladders and holdings, runs the rules once more |
| Save decisions | When you tap **Save to GitHub** on the site and create the issue | Saves your buys, passes and sells to `data/events.json`, then replies and closes the issue |
| Update S&P 500 list | 25th of each month | Refreshes `sp500.txt` from Wikipedia |
| Download price history | Only when you run it by hand | Adds about a year of daily closing prices before the first saved day |

## How the rules decide
- **Safety filter:** skip the smallest 20% of the S&P 500; must be profitable; must earn at least 3× its interest payments (2× for utilities; banks, insurers and financial firms skip this check). Verdicts are saved with their date, so a later refresh never changes past decisions.
- **Mega Dip (automatic):** first buy ($50) when a safe stock is 10% below its highest close of the past 7 trading days **and** 5% below its 30-day average, unless the whole market fell 2%+ or most of its industry fell 5%+ too. Then $80 for each further 5% drop from the last buy, up to 4 extra buys. A buy-back ($100) happens if it climbs 10% above its lowest buy and falls back to it. Extra buys after a buy-back cost $150. After 4 extra buys it becomes a Generational alert.
- **News pause:** before buying, the scan reads the stock's headlines. Phrases like "files for bankruptcy", "Chapter 11", "going concern", "charged with fraud" or "delisting notice" pause automatic buys for `flagDays` days (law-firm press releases are ignored). If you hold the stock, GitHub opens an issue to warn you.
- **Stock splits:** a split-like price move is ignored; once Yahoo confirms the split, earlier prices are scaled so nothing looks like a crash.
- **Your decisions:** count at the price shown when you tap. After you sell a Mega Dip stock it waits 7 trading days before it can buy it again.

Scans pace themselves at about 46 Finnhub calls a minute (the free limit is 60), retry on errors, and only one scan runs at a time.

## Setup
1. Add your Finnhub key as an Actions secret named `FINNHUB_KEY`.
2. Watch the repo (Custom → Issues) or install the GitHub app, to get alerts.
3. Optional: run **Actions → Download price history → Run workflow** once (best on a weekend).

Tests: `node tests/engine.test.js && node tests/sync.test.js`
