/* Daily Dip Radar job, run by .github/workflows/daily-scan.yml after the US market closes.
   1. Gets today's closing price for every S&P 500 stock (plus SPY for "the market").
   2. Once a week, refreshes each company's safety numbers (size, profit, debt, interest).
   3. Runs the rules engine; for any new Generational dip, saves headlines and opens a
      GitHub issue so GitHub notifies the owner. */
const fs = require('fs');
const path = require('path');
const E = require('../engine.js');

const ROOT = path.join(__dirname, '..');
const KEY = process.env.FINNHUB_KEY;
const BASE = process.env.FINNHUB_BASE || 'https://finnhub.io/api/v1/';
const GAP = +(process.env.CALL_GAP_MS || 1100); // ~55 calls a minute, under the free limit of 60
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8')); } catch (e) { return d; } };
const write = (f, v) => fs.writeFileSync(path.join(ROOT, f), JSON.stringify(v));
const wait = ms => new Promise(r => setTimeout(r, ms));
const nyDate = ts => new Date(ts * 1000).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const num = v => typeof v === 'number' && isFinite(v) ? v : null;
const r2 = v => v == null ? null : Math.round(v * 100) / 100;

async function api(p) {
  for (let k = 0; k < 4; k++) {
    const res = await fetch(BASE + p + (p.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(KEY));
    await wait(GAP);
    if (res.status === 429) { console.log('Rate limited, waiting 30s'); await wait(30000); continue; }
    if (!res.ok) throw new Error('HTTP ' + res.status + ' for ' + p.split('?')[0]);
    return res.json();
  }
  throw new Error('Rate limited too many times');
}

async function main() {
  if (!KEY) throw new Error('FINNHUB_KEY secret is missing. Add it under Settings > Secrets and variables > Actions.');
  const cfg = read('config.json');
  const prices = read('data/prices.json', { dates: [], c: {} });
  const info = read('data/info.json', { updated: null, s: {} });
  const news = read('data/news.json', {});
  const decided = read('data/events.json', { events: [], passed: {} });
  const alerted = read('data/alerted.json', {});
  const sp = fs.readFileSync(path.join(ROOT, 'sp500.txt'), 'utf8').split('\n').filter(l => l && !l.startsWith('#')).join(' ').trim().split(/\s+/);
  const tickers = [...new Set(['SPY', ...sp, ...Object.keys(prices.c)])];

  // 1. Today's closing prices.
  const spy = await api('quote?symbol=SPY');
  if (!spy || !spy.t) throw new Error('No SPY quote returned');
  const day = nyDate(spy.t);
  let i = prices.dates.indexOf(day);
  const isNew = i < 0;
  if (isNew) { prices.dates.push(day); i = prices.dates.length - 1; for (const t in prices.c) prices.c[t].push(null); }
  let got = 0;
  for (const t of tickers) {
    try {
      const q = t === 'SPY' ? spy : await api('quote?symbol=' + encodeURIComponent(t));
      if (!q || !q.t || !q.c) continue;
      const arr = prices.c[t] || (prices.c[t] = prices.dates.map(() => null));
      if (nyDate(q.t) === day) { arr[i] = r2(q.c); got++; }
    } catch (e) { console.log(t + ': ' + e.message); }
  }
  console.log('Prices for ' + day + ': ' + got + ' of ' + tickers.length);
  if (!cfg.startDate) { cfg.startDate = day; fs.writeFileSync(path.join(ROOT, 'config.json'), JSON.stringify(cfg, null, 2) + '\n'); }

  // 2. Weekly safety numbers (also fills in any company we have never looked up).
  const stale = !info.updated || (Date.now() - Date.parse(info.updated)) > 6 * 864e5;
  const todo = sp.filter(t => stale || !info.s[t]);
  for (const t of todo) {
    try {
      const old = info.s[t] || {};
      let n = old.n, ind = old.ind;
      if (!n) { const pr = await api('stock/profile2?symbol=' + encodeURIComponent(t)); n = String(pr.name || t); ind = String(pr.finnhubIndustry || ''); }
      const m = (await api('stock/metric?symbol=' + encodeURIComponent(t) + '&metric=all')).metric || {};
      const cap = num(m.marketCapitalization);
      info.s[t] = { n, ind, cap: cap == null ? null : Math.round(cap / 100) / 10, de: r2(num(m['totalDebt/totalEquityAnnual'])), pm: r2(num(m.netProfitMarginTTM)), cov: r2(num(m.netInterestCoverageAnnual)) };
    } catch (e) { console.log(t + ' info: ' + e.message); }
  }
  if (stale) info.updated = new Date().toISOString();
  for (const t in info.s) if (!sp.includes(t)) info.s[t].gone = true; else delete info.s[t].gone;

  // 3. Run the rules and alert on new Generational dips.
  const res = E.run(prices, info, cfg, decided.events || []);
  const todayBuys = res.P.mega.log.filter(l => l.day === day && l.type === 'buy').map(l => l.t);
  const genToday = res.alerts.filter(a => a.day === day && !alerted[a.t + ':' + a.day]);
  const from = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10), to = new Date().toISOString().slice(0, 10);
  for (const t of [...new Set([...todayBuys, ...genToday.map(a => a.t)])]) {
    try {
      const n = await api('company-news?symbol=' + encodeURIComponent(t) + '&from=' + from + '&to=' + to);
      news[t] = { day, items: (Array.isArray(n) ? n : []).slice(0, 6).map(a => ({ h: String(a.headline || ''), u: String(a.url || ''), s: String(a.source || ''), d: a.datetime ? nyDate(a.datetime) : '' })) };
    } catch (e) { console.log(t + ' news: ' + e.message); }
  }
  write('data/prices.json', prices); write('data/info.json', info); write('data/news.json', news);
  console.log('Mega Dip buys today: ' + (todayBuys.join(', ') || 'none') + '. Generational alerts: ' + (genToday.map(a => a.t).join(', ') || 'none'));

  if (genToday.length && process.env.GITHUB_TOKEN && process.env.GITHUB_REPOSITORY) {
    const [owner, repo] = process.env.GITHUB_REPOSITORY.split('/');
    const site = 'https://' + owner + '.github.io/' + repo + '/';
    for (const a of genToday) {
      const name = (info.s[a.t] && info.s[a.t].n) || a.t;
      const heads = ((news[a.t] && news[a.t].items) || []).map(x => '- ' + x.h + (x.s ? ' (' + x.s + ')' : '')).join('\n') || '- No headlines found this week.';
      const body = '@' + owner + ' **' + name + ' (' + a.t + ')** has used all ' + cfg.maxSteps + ' Mega Dip add-ons and is down **' + (-a.drop).toFixed(1) + '%** from its recent high (now $' + a.price + ').\n\nThis is either a great time to buy or a company in real trouble, so the decision is yours. Open Dip Radar to decide: ' + site + '\n\n**Recent headlines**\n' + heads;
      const r = await fetch('https://api.github.com/repos/' + owner + '/' + repo + '/issues', {
        method: 'POST', headers: { Authorization: 'Bearer ' + process.env.GITHUB_TOKEN, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Generational dip: ' + name + ' (' + a.t + ') down ' + (-a.drop).toFixed(1) + '%', body })
      });
      console.log('Alert issue for ' + a.t + ': HTTP ' + r.status);
      if (r.ok) alerted[a.t + ':' + a.day] = true;
    }
  }
  write('data/alerted.json', alerted);
}
main().catch(e => { console.error(e.message); process.exit(1); });
