/* Saves decisions made on the Dip Radar site (Generational buys, passes, sells) into
   data/events.json, so the scans and every device see the same portfolio.
   Run by .github/workflows/sync-decisions.yml when the repo owner opens a
   "Dip Radar decisions" issue from the site's Sync button. The workflow replies on the issue
   (and closes it) only after the save has been pushed. */
const fs = require('fs');
const path = require('path');
const FILE = path.join(__dirname, '..', 'data', 'events.json');
const TICKER = /^[A-Z][A-Z0-9.\-]{0,9}$/;

// Keep only well-formed decisions; anything else in the issue is ignored.
function clean(v) {
  const out = { events: [], passed: {} };
  if (!v || typeof v !== 'object') return out;
  for (const e of Array.isArray(v.events) ? v.events : []) {
    if (!e || !['buy', 'sell'].includes(e.type) || !['mega', 'gen'].includes(e.p)) continue;
    if (typeof e.t !== 'string' || !TICKER.test(e.t)) continue;
    if (typeof e.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(e.day)) continue;
    if (typeof e.n !== 'number' || !isFinite(e.n)) continue;
    const x = { type: e.type, p: e.p, t: e.t, day: e.day, n: e.n };
    if (e.type === 'buy') { if (e.p !== 'gen' || !Number.isInteger(e.credits) || e.credits < 1 || e.credits > 10000) continue; x.credits = e.credits; }
    // The check the decision was made at, and the price shown then (both optional).
    if (typeof e.tm === 'string' && /^(\d{2}:\d{2}|close)$/.test(e.tm)) x.tm = e.tm;
    if (typeof e.price === 'number' && isFinite(e.price) && e.price > 0 && e.price < 1e7) x.price = Math.round(e.price * 10000) / 10000;
    out.events.push(x);
  }
  if (v.passed && typeof v.passed === 'object') for (const [k, val] of Object.entries(v.passed))
    if (/^[A-Z][A-Z0-9.\-]{0,9}:\d{4}-\d{2}-\d{2}$/.test(k) && ['passed', 'bought'].includes(val)) out.passed[k] = val;
  return out;
}
const key = e => e.n + '|' + e.t + '|' + e.type + '|' + e.p;
function merge(base, add) {
  const seen = new Set(base.events.map(key)), events = base.events.slice(), fresh = [];
  for (const e of add.events) if (!seen.has(key(e))) { seen.add(key(e)); events.push(e); fresh.push(e); }
  const newPasses = Object.entries(add.passed).filter(([k, v]) => v === 'passed' && base.passed[k] !== 'passed').map(([k]) => k);
  return { merged: { events, passed: Object.assign({}, base.passed, add.passed) }, added: fresh.length, fresh, newPasses };
}
function parseBody(body) {
  const m = String(body || '').match(/```(?:json)?\s*([\s\S]*?)```/);
  try { return clean(JSON.parse(m ? m[1] : body)); } catch (e) { return null; }
}
const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : (w.endsWith('s') ? 'es' : 's'));
function summary(fresh, newPasses) {
  const b = fresh.filter(e => e.type === 'buy'), s = fresh.filter(e => e.type === 'sell');
  const parts = [];
  if (b.length) parts.push(plural(b.length, 'buy') + ' (' + b.map(e => e.t).join(', ') + ')');
  if (s.length) parts.push(plural(s.length, 'sell') + ' (' + s.map(e => e.t).join(', ') + ')');
  if (newPasses.length) parts.push(plural(newPasses.length, 'pass') + ' (' + newPasses.map(k => k.split(':')[0]).join(', ') + ')');
  return parts.length ? 'Done. Saved ' + parts.join(', ') + '. Dip Radar shows them within about 5 minutes. Nothing else to do.'
    : 'Done. These decisions were already saved, so nothing changed. Nothing else to do.';
}

function main() {
  const ev = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const issue = ev.issue, owner = ev.repository.owner.login;
  const out = process.env.SYNC_MSG || path.join(process.env.RUNNER_TEMP || '/tmp', 'sync-msg.txt');
  if (!issue || issue.user.login !== owner || !/^Dip Radar decisions/.test(issue.title)) { console.log('Not a decisions issue from the owner; ignoring.'); fs.writeFileSync(out, ''); return; }
  const add = parseBody(issue.body);
  let base; try { base = clean(JSON.parse(fs.readFileSync(FILE, 'utf8'))); } catch (e) { base = { events: [], passed: {} }; }
  let msg;
  if (!add) msg = 'Could not read the decisions in this issue, so nothing was saved. Open Dip Radar and tap Sync again.';
  else {
    const m = merge(base, add);
    fs.writeFileSync(FILE, JSON.stringify(m.merged) + '\n');
    msg = summary(m.fresh, m.newPasses);
  }
  console.log(msg);
  fs.writeFileSync(out, msg);
}
if (require.main === module) { try { main(); } catch (e) { console.error(e.message); process.exit(1); } }
module.exports = { clean, merge, parseBody, summary };
