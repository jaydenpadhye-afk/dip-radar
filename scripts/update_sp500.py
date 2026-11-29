"""Downloads the current S&P 500 member list from Wikipedia and saves it to sp500.txt.
Run automatically by .github/workflows/update-sp500.yml every 3 months."""
import io, sys, datetime
import requests, pandas as pd

URL = "https://en.wikipedia.org/wiki/List_of_S%26P_500_companies"
html = requests.get(URL, headers={"User-Agent": "dip-radar-sp500-updater/1.0 (GitHub Actions)"}, timeout=60).text
table = pd.read_html(io.StringIO(html), attrs={"id": "constituents"})[0]
tickers = [str(t).strip() for t in table["Symbol"] if str(t).strip()]

# Safety check: never overwrite the list with something broken.
if not 480 <= len(tickers) <= 520:
    sys.exit(f"Refusing to save: found {len(tickers)} tickers, expected about 503.")

today = datetime.date.today().isoformat()
with open("sp500.txt", "w") as f:
    f.write(f"# S&P 500 members from Wikipedia, updated {today}\n" + " ".join(tickers) + "\n")
print(f"Saved {len(tickers)} tickers.")
