/* Saves decisions made on the Dip Radar site (Generational buys, passes, sells) into
   data/events.json, so the daily scan and every device see the same portfolio.
   Run by .github/workflows/sync-decisions.yml when the repo owner opens a
   "Dip Radar decisions" issue from the site's Sync button. */
const fs = require('fs');
const path = require('path');
const FILE = path.join(__dirname, '..', 'data', 'events.json');

// Keep only well-formed decisions; anything else in the issue is ignored.
function clean(v) {
  const out = { events: [], passed: {} };
  if (!v || typeof v !== 'object') return out;
  for (const e of Array.isArray(v.events) ? v.events : []) {
    if (!e || !['buy', 'sell'].includes(e.type) || !['mega', 'gen'].includes(e.p)) continue;
    if (typeof e.t !== 'string' || !/^[A-Z][A-Z0-9.\-]{0,9}$/.test(e.t)) continue;
    if (typeof e.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(e.day)) continue;
    if (typeof e.n !== 'number' || !isFinite(e.n)) continue;
    const x = { type: e.type, p: e.p, t: e.t, day: e.day, n: e.n };
    if (e.type === 'buy') { if (!Number.isInteger(e.credits) || e.credits < 1 || e.credits > 10000) continue; x.credits = e.credits; }
    out.events.push(x);
  }
  if (v.passed && typeof v.passed === 'object') for (const [k, val] of Object.entries(v.passed))
    if (/^[A-Z][A-Z0-9.\-]{0,9}:\d{4}-\d{2}-\d{2}$/.test(k) && ['passed', 'bought'].includes(val)) out.passed[k] = val;
  return out;
}
const key = e => e.n + '|' + e.t + '|' + e.type + '|' + e.p;
function merge(base, add) {
  const seen = new Set(base.events.map(key)), events = base.events.slice();
  let added = 0;
  for (const e of add.events) if (!seen.has(key(e))) { seen.add(key(e)); events.push(e); added++; }
  return { merged: { events, passed: Object.assign({}, base.passed, add.passed) }, added };
}
function parseBody(body) {
  const m = String(body || '').match(/```(?:json)?\s*([\s\S]*?)```/);
  try { return clean(JSON.parse(m ? m[1] : body)); } catch (e) { return null; }
}

async function main() {
  const ev = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const issue = ev.issue, owner = ev.repository.owner.login, repo = ev.repository.full_name;
  if (!issue || issue.user.login !== owner || !/^Dip Radar decisions/.test(issue.title)) { console.log('Not a decisions issue from the owner; ignoring.'); return; }
  const add = parseBody(issue.body);
  let base; try { base = clean(JSON.parse(fs.readFileSync(FILE, 'utf8'))); } catch (e) { base = { events: [], passed: {} }; }
  let msg;
  if (!add) msg = 'Could not read the decisions in this issue, so nothing was saved. Open Dip Radar and tap Sync again.';
  else {
    const { merged, added } = merge(base, add);
    fs.writeFileSync(FILE, JSON.stringify(merged) + '\n');
    msg = 'Saved ' + added + ' new decision' + (added === 1 ? '' : 's') + ' (' + merged.events.length + ' in total). The site and the daily scan will use them from now on.';
  }
  console.log(msg);
  const h = { Authorization: 'Bearer ' + process.env.GITHUB_TOKEN, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' };
  const u = 'https://api.github.com/repos/' + repo + '/issues/' + issue.number;
  await fetch(u + '/comments', { method: 'POST', headers: h, body: JSON.stringify({ body: msg }) });
  await fetch(u, { method: 'PATCH', headers: h, body: JSON.stringify({ state: 'closed' }) });
}
if (require.main === module) main().catch(e => { console.error(e.message); process.exit(1); });
module.exports = { clean, merge, parseBody };
