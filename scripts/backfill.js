/* One-time download of about a year of daily closing prices, so the rules have history to compare
   against right away (200-day average, 5-day high) instead of waiting months.
   Run by .github/workflows/backfill-history.yml (Actions tab -> Download price history -> Run workflow).

   - Source: Yahoo Finance's public chart data (no key needed), with Stooq as a backup.
     Both are unofficial, so this is a one-off download, not part of the daily scans.
   - Only ADDS days before the first day already saved. Prices already saved by the daily
     scans are never changed.
   - The portfolio still starts on config.startDate, so no pretend trades are made in the past.
   - Saved opens (prices.o) and confirmed splits (prices.splits) are kept, lined up with the new dates.
   - DRY_RUN=true downloads and checks everything but saves nothing. */
const fs = require('fs');
const path = require('path');

const ROOT = process.env.DIP_ROOT || path.join(__dirname, '..');
const DRY = process.env.DRY_RUN === 'true';
const GAP = +(process.env.CALL_GAP_MS || 700);
const wait = ms => new Promise(r => setTimeout(r, ms));
const nyDate = ms => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const r2 = v => Math.round(v * 100) / 100;
const UA = { 'User-Agent': 'Mozilla/5.0 (compatible; dip-radar-backfill/1.0)' };

async function get(url, type) {
  // One quick retry only: if a source is blocking us, move on rather than wait (see the switch below).
  for (let k = 0; k < 2; k++) {
    let res;
    try { res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(20000) }); } catch (e) { await wait(3000); continue; }
    await wait(GAP);
    if (res.status === 429 || res.status >= 500) { await wait(5000); continue; }
    if (!res.ok) return null;
    return type === 'json' ? res.json().catch(() => null) : res.text();
  }
  return null;
}

// Returns { 'YYYY-MM-DD': close } or null.
async function yahoo(t) {
  const sym = t.replace(/\./g, '-');
  const j = await get((process.env.YAHOO_BASE || 'https://query1.finance.yahoo.com/v8/finance/chart/') + encodeURIComponent(sym) + '?range=1y&interval=1d', 'json');
  const r = j && j.chart && j.chart.result && j.chart.result[0];
  if (!r || !Array.isArray(r.timestamp)) return null;
  const close = (((r.indicators || {}).quote || [])[0] || {}).close || [];
  const out = {};
  r.timestamp.forEach((ts, i) => { const c = close[i]; if (typeof c === 'number' && isFinite(c) && c > 0) out[nyDate(ts * 1000)] = r2(c); });
  return Object.keys(out).length ? out : null;
}
async function stooq(t) {
  const sym = t.toLowerCase().replace(/\./g, '-') + '.us';
  const txt = await get((process.env.STOOQ_BASE || 'https://stooq.com/q/d/l/') + '?s=' + encodeURIComponent(sym) + '&i=d', 'text');
  if (!txt || !/^Date,/i.test(txt)) return null;
  const out = {}, from = nyDate(Date.now() - 380 * 864e5);
  for (const line of txt.trim().split('\n').slice(1)) {
    const [d, , , , c] = line.split(',');
    const v = +c;
    if (/^\d{4}-\d{2}-\d{2}$/.test(d) && d >= from && isFinite(v) && v > 0) out[d] = r2(v);
  }
  return Object.keys(out).length ? out : null;
}

async function main() {
  const read = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8')); } catch (e) { return d; } };
  const prices = read('data/prices.json', { dates: [], c: {} });
  const sp = fs.readFileSync(path.join(ROOT, 'sp500.txt'), 'utf8').split('\n').filter(l => l && !l.startsWith('#')).join(' ').trim().split(/\s+/);
  const tickers = ['SPY', ...sp];
  const first = prices.dates[0] || '9999-12-31';

  const hist = {}, src = { yahoo: 0, stooq: 0, none: [] };
  let yahooFails = 0;
  for (const [n, t] of tickers.entries()) {
    // If Yahoo fails 5 times in a row it is probably blocking us: try Stooq first from then on.
    const yahooFirst = yahooFails < 5;
    let h = yahooFirst ? await yahoo(t) : null, s = 'yahoo';
    if (yahooFirst) yahooFails = h ? 0 : yahooFails + 1;
    if (!h || Object.keys(h).length < 150) { const h2 = await stooq(t); if (h2 && (!h || Object.keys(h2).length > Object.keys(h).length)) { h = h2; s = 'stooq'; } }
    if (!h && !yahooFirst) { h = await yahoo(t); s = 'yahoo'; }
    if (h) { hist[t] = h; src[s]++; } else src.none.push(t);
    if ((n + 1) % 50 === 0) console.log('Downloaded ' + (n + 1) + ' of ' + tickers.length);
  }
  console.log('Sources: Yahoo ' + src.yahoo + ', Stooq ' + src.stooq + ', failed ' + src.none.length + (src.none.length ? ' (' + src.none.slice(0, 30).join(' ') + (src.none.length > 30 ? ' …' : '') + ')' : ''));

  // Trading-day calendar comes from SPY.
  if (!hist.SPY) throw new Error('Could not download SPY history, so nothing was saved. Try again later.');
  const newDates = Object.keys(hist.SPY).filter(d => d < first).sort();
  if (newDates.length < 150) throw new Error('Only ' + newDates.length + ' earlier trading days found for SPY (expected about 250), so nothing was saved.');

  // Safety checks: enough companies, and the download agrees with prices we already saved.
  const okCount = sp.filter(t => hist[t] && newDates.filter(d => hist[t][d] != null).length >= 0.6 * newDates.length).length;
  if (okCount < 0.9 * sp.length) throw new Error('Only ' + okCount + ' of ' + sp.length + ' companies downloaded fully (need 90%), so nothing was saved. Try again later.');
  const skip = [];
  if (prices.dates.length) {
    for (const t of tickers) {
      const h = hist[t]; if (!h) continue;
      // Compare on any day both have; a big mismatch usually means a stock split or a bad download.
      const both = prices.dates.map((d, i) => [h[d], prices.c[t] && prices.c[t][i]]).filter(([a, b]) => a != null && b != null);
      if (both.some(([a, b]) => Math.abs(a / b - 1) > 0.02)) skip.push(t);
    }
    if (skip.length > 0.1 * tickers.length) throw new Error(skip.length + ' companies disagree with prices already saved, so nothing was saved: ' + skip.slice(0, 20).join(' '));
    if (skip.length) console.log('Left out (download disagrees with saved prices, often a stock split): ' + skip.join(' '));
  }

  // Merge: new days go in front; saved days are untouched.
  const out = Object.assign({}, prices, { dates: newDates.concat(prices.dates), c: {} });
  const all = new Set([...Object.keys(prices.c), ...tickers]);
  for (const t of all) {
    const old = prices.c[t] || prices.dates.map(() => null);
    const h = skip.includes(t) ? null : hist[t];
    const front = newDates.map(d => (h && h[d] != null ? h[d] : null));
    if (!prices.c[t] && !h) continue;
    out.c[t] = front.concat(old);
  }
  // Opens (saved by the closing scan from the start date on) and confirmed splits are kept; the new days
  // get no opens (null), so every opens list stays lined up with the dates.
  if (prices.o) { out.o = {}; for (const t in prices.o) out.o[t] = newDates.map(() => null).concat(prices.o[t]); }
  const filled = sp.filter(t => out.c[t] && out.c[t].slice(0, newDates.length).some(v => v != null)).length;
  console.log('Ready: ' + newDates.length + ' earlier trading days (' + newDates[0] + ' to ' + newDates[newDates.length - 1] + ') for ' + filled + ' of ' + sp.length + ' companies.');
  if (DRY) { console.log('Dry run: nothing was saved.'); return; }
  fs.writeFileSync(path.join(ROOT, 'data/prices.json'), JSON.stringify(out));
  console.log('Saved. The rules can now use this history straight away.');
}
main().catch(e => { console.error(e.message); process.exit(1); });
