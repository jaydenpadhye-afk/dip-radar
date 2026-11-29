# Dip Radar

Paper-trading tracker for S&P 500 dips. Site: https://jaydenpadhye-afk.github.io/dip-radar/

## What runs by itself
| Job | When | What it does |
|---|---|---|
| Market-hours scan | Every 15 min while the US market is open | Checks every stock's current price, lets Mega Dip buy during the day, opens an issue for each new Generational dip |
| Daily dip scan | Weekdays 21:30 UTC, after the US market closes | Saves closing prices, refreshes safety numbers weekly, runs the rules once more |
| Save decisions | When you tap **Sync to GitHub** on the site and submit the issue | Saves your buys, passes and sells to `data/events.json`, then closes the issue |
| Update S&P 500 list | 25th of each month | Refreshes `sp500.txt` from Wikipedia |

## Setup
1. Add your Finnhub key as an Actions secret named `FINNHUB_KEY`.
2. Run **Actions → Daily dip scan → Run workflow** once.
3. Watch the repo (Custom → Issues) to get Generational alerts.

Before any automatic buy, the scan reads the last week of headlines; danger words (bankruptcy, Chapter 11, fraud, going concern, delisted…) pause buys for that stock for `flagDays` days and warn you by issue if you hold it.

Scans pace themselves at about 46 Finnhub calls a minute (the free limit is 60), and only one scan runs at a time.

Tests: `node tests/engine.test.js && node tests/sync.test.js`
