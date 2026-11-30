/* Research only: downloads about 10 years of daily prices (adjusted for splits and dividends) for the
   S&P 500, SPY, the 11 sector funds and the VIX, so trading rules can be tested on many market
   conditions. Run by .github/workflows/research-data.yml; the file goes to the research-data branch,
   never to main, and nothing on the site or in the scans reads it. */
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const ROOT = path.join(__dirname, '..');
const wait = ms => new Promise(r => setTimeout(r, ms));
const nyDate = ms => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const r4 = v => (v == null || !isFinite(v) || v <= 0) ? null : +v.toPrecision(6);
async function yahoo(sym) {
  for (let k = 0; k < 3; k++) {
    try {
      const res = await fetch('https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(sym) + '?range=10y&interval=1d&events=div%2Csplit', { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; dip-radar-research/1.0)' }, signal: AbortSignal.timeout(30000) });
      await wait(800);
      if (res.status === 429 || res.status >= 500) { await wait(5000 * (k + 1)); continue; }
      if (!res.ok) return null;
      const j = await res.json(), r = j && j.chart && j.chart.result && j.chart.result[0];
      if (!r || !Array.isArray(r.timestamp)) return null;
      const q = (r.indicators.quote || [])[0] || {}, ac = ((r.indicators.adjclose || [])[0] || {}).adjclose || [];
      const out = {};
      r.timestamp.forEach((ts, i) => {
        const c = q.close[i], a = ac[i] != null ? ac[i] : c; if (!(c > 0) || !(a > 0)) return;
        const f = a / c; out[nyDate(ts * 1000)] = [r4(q.open[i] * f), r4(q.low[i] * f), r4(a), r4(c)];
      });
      return out;
    } catch (e) { await wait(3000); }
  }
  return null;
}
(async () => {
  const sp = fs.readFileSync(path.join(ROOT, 'sp500.txt'), 'utf8').split('\n').filter(l => l && !l.startsWith('#')).join(' ').trim().split(/\s+/);
  const info = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/info.json'), 'utf8'));
  const extra = ['SPY', '^VIX', 'XLK', 'XLF', 'XLV', 'XLY', 'XLP', 'XLE', 'XLI', 'XLB', 'XLU', 'XLRE', 'XLC'];
  const all = [...extra, ...sp], raw = {}, failed = [];
  for (const [n, t] of all.entries()) {
    const h = await yahoo(t.replace(/\./g, '-'));
    if (h) raw[t] = h; else failed.push(t);
    if ((n + 1) % 50 === 0) console.log('Downloaded ' + (n + 1) + ' of ' + all.length);
  }
  if (!raw.SPY) throw new Error('No SPY history');
  const dates = Object.keys(raw.SPY).sort();
  const out = { made: new Date().toISOString(), note: 'o=open, l=low, c=close (all adjusted for splits and dividends), r=raw close; arrays follow dates', dates, sectors: {}, t: {} };
  for (const t in raw) {
    const h = raw[t]; const pick = k => dates.map(d => h[d] ? h[d][k] : null);
    out.t[t] = { o: pick(0), l: pick(1), c: pick(2), r: pick(3) };
    if (info.s[t]) out.sectors[t] = info.s[t].ind || null;
  }
  fs.mkdirSync(path.join(ROOT, 'research'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'research/history.json.gz'), zlib.gzipSync(JSON.stringify(out)));
  console.log('Saved ' + Object.keys(out.t).length + ' symbols over ' + dates.length + ' days (' + dates[0] + ' to ' + dates[dates.length - 1] + '). Failed: ' + (failed.join(' ') || 'none'));
})().catch(e => { console.error(e.message); process.exit(1); });
