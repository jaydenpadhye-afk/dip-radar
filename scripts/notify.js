/* Dip Radar alert text (pure functions, no network). scripts/daily.js posts what this builds as a GitHub issue;
   the owner gets a push from the GitHub iPhone app because the issue @mentions them.
   Every time shown to the owner is Pacific time (America/Los_Angeles), labelled "PT". Daylight saving time is
   handled by Intl, never by fixed offsets. */
'use strict';
const TZ = 'America/Los_Angeles';
const NY = 'America/New_York';
const TITLE_MAX = 90;

// 'YYYY-MM-DD' -> 'Tue, Dec 1'
function dayLabel(d) {
  if (!d) return '';
  return new Date(String(d).slice(0, 10) + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
}
// Offset of time zone `tz` from UTC at instant `ms`, in ms.
function tzOffset(ms, tz) {
  const p = {};
  for (const x of new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(ms))) p[x.type] = x.value;
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000;
}
// The instant (ms) of wall-clock time hh:mm on day d in time zone tz.
function zonedTime(d, hh, mm, tz) {
  const [y, m, dd] = String(d).slice(0, 10).split('-').map(Number);
  const guess = Date.UTC(y, m - 1, dd, hh, mm);
  let t = guess - tzOffset(guess, tz);
  t = guess - tzOffset(t, tz);
  return t;
}
// Instant -> '1:30 PM PT' ('6 AM PT' style when the minutes are zero).
function ptTime(ms) {
  const s = new Date(ms).toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
  return s.replace(':00 ', ' ') + ' PT';
}
// Instant -> 'Mon, Nov 30, 1:30 PM PT'
function ptDateTime(ms) {
  const d = new Date(ms).toLocaleDateString('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric' });
  return d + ', ' + ptTime(ms);
}
// 'YYYY-MM-DD' of an instant in Pacific time.
const ptDay = ms => new Date(ms).toLocaleDateString('en-CA', { timeZone: TZ });
// Market open / close of a trading day, as Pacific clock times (9:30 AM and 4 PM New York time).
const openPT = d => ptTime(zonedTime(d, 9, 30, NY));
const closePT = d => ptTime(zonedTime(d, 16, 0, NY));

const money = v => '$' + Math.round(v).toLocaleString('en-US');
const pct = v => (v >= 0 ? '+' : '') + (Math.round(v * 10) / 10).toFixed(1) + '%';
const one = v => (Math.round(Math.abs(v) * 10) / 10).toFixed(1);
// 'Sell all of INTU' / 'Buy 98 credits of AMD'
const orderLine = o => o.type === 'sell' ? 'Sell all of ' + o.t : 'Buy ' + o.credits + (o.credits === 1 ? ' credit' : ' credits') + ' of ' + o.t;
// Sells first (the engine already lists them first; keep it that way whatever the input order).
const sorted = orders => (orders || []).filter(o => o.type === 'sell').concat((orders || []).filter(o => o.type === 'buy'));
// Short fingerprint of an order list, to tell whether a later run changed it.
const orderKey = orders => sorted(orders).map(o => o.type + ' ' + o.t + (o.type === 'buy' ? ' ' + o.credits : '')).join(', ');

function title(orders, max) {
  const lines = sorted(orders).map(orderLine);
  max = max || TITLE_MAX;
  if (!lines.length) return '';
  let out = lines[0], k = 1;
  for (; k < lines.length; k++) {
    const rest = lines.length - k - 1;
    const next = out + ' · ' + lines[k] + (rest ? ' · +' + rest + ' more' : '');
    if (next.length > max) break;
    out += ' · ' + lines[k];
  }
  return k < lines.length ? out + ' · +' + (lines.length - k) + ' more' : out;
}

const nameOf = (info, t) => { const s = info && info.s && info.s[t]; return s && s.n && s.n !== t ? s.n : null; };
function why(o) {
  if (o.type === 'sell') {
    if (o.kind === 'bounce') return 'Up ' + one(o.gain) + '% from the average price paid. About ' + money(o.amount) + ' practice.';
    if (o.kind === 'time') return 'Held ' + o.held + ' trading days (' + pct(o.gain) + '). About ' + money(o.amount) + ' practice.';
    return (o.why || 'Sell') + '.';
  }
  return money(o.amount) + ' practice. ' + one(o.drop) + '% below its 5-day high, above its 200-day average.';
}
function sections(orders, info) {
  const s = sorted(orders), out = [];
  const list = type => s.filter(o => o.type === type).map(o => { const n = nameOf(info, o.t); return '- **' + orderLine(o) + '**' + (n ? ' (' + n + ')' : '') + '. ' + why(o); });
  const sells = list('sell'), buys = list('buy');
  if (sells.length) out.push('**Sell**\n' + sells.join('\n'));
  if (buys.length) out.push('**Buy**\n' + buys.join('\n'));
  return out.join('\n\n');
}
function footer(a) {
  const credit = a.credit || 10, start = a.startCash || 10000;
  return [
    '1 credit = ' + money(credit) + ' practice money (' + (Math.round(credit / start * 1000) / 10) + '% of the ' + money(start) + ' start).',
    'Decided on closing prices from ' + dayLabel(a.day) + '.',
    a.site ? 'Dip Radar: ' + a.site : null,
    '',
    '_Practice tracker. Not financial advice._'
  ].filter(x => x != null).join('\n');
}
function head(a) {
  const fill = a.fillDay;
  return 'Orders for the open on ' + dayLabel(fill) + ' (' + openPT(fill) + '). Place them after 3 PM PT today as market orders.';
}
function incompleteNote(a) {
  if (a.filled == null || a.filled >= 0.9) return null;
  return '_Note: closing prices came in for only ' + Math.round(a.filled * 100) + '% of stocks, so this list may miss a few stocks._';
}

/* a = { orders, info, owner, site, day (decision day), fillDay, credit, startCash, filled }
   Returns { title, body } or null when there are no orders. */
function buildAlert(a) {
  const orders = sorted(a.orders);
  if (!orders.length) return null;
  const body = [
    (a.owner ? '@' + a.owner + ' ' : '') + head(a),
    incompleteNote(a),
    sections(orders, a.info),
    footer(a)
  ].filter(Boolean).join('\n\n');
  return { title: title(orders), body };
}

// An order key ('sell INTU, buy AMD 98') back to orders.
function parseKey(key) {
  return String(key || '').split(', ').filter(Boolean).map(x => { const w = x.split(' '); return w[0] === 'buy' ? { type: 'buy', t: w[1], credits: +w[2] } : { type: 'sell', t: w[1] }; });
}
const bullets = list => list.map(o => '- ' + orderLine(o)).join('\n');

/* The orders for a decision day changed after an alert was posted (for example more closing prices came in).
   Says what to cancel, what is new and what stays, then lists the full new list.
   a.previous = the order key of the list already sent. */
function buildUpdate(a) {
  const orders = sorted(a.orders);
  const before = sorted(parseKey(a.previous)), line = o => orderLine(o);
  const now = new Set(orders.map(line)), was = new Set(before.map(line));
  const cancel = before.filter(o => !now.has(line(o))), added = orders.filter(o => !was.has(line(o))), same = orders.filter(o => was.has(line(o)));
  const t = 'Updated orders for ' + dayLabel(a.fillDay) + (orders.length ? ': ' + title(orders, TITLE_MAX - 30) : ': no orders');
  const intro = (a.owner ? '@' + a.owner + ' ' : '') + 'The orders for the open on ' + dayLabel(a.fillDay) + ' (' + openPT(a.fillDay) + ') changed after more closing prices came in.' +
    (orders.length ? ' If you have not placed the earlier list yet, just place the list at the bottom as market orders. If you already did:' : ' There are no orders now.');
  const parts = [
    cancel.length ? '**Cancel if you placed it**\n' + bullets(cancel) : null,
    added.length ? '**New: place after 3 PM PT today as a market order**\n' + bullets(added) : null,
    same.length ? '**No change (do not place again)**\n' + bullets(same) : null
  ];
  const body = [intro].concat(parts, [incompleteNote(a), orders.length ? '**Full new list**\n\n' + sections(orders, a.info) : null, footer(a)]).filter(Boolean).join('\n\n');
  return { title: t, body };
}

/* Orders that the tracker filled although their alert never went out (every run that evening failed to post).
   a = { fills: [log entries: { type, t, credits, amount, price }], orders: tonight's orders (posted right after this),
         owner, site, day (decision day), fillDay, credit, startCash }
   A missed buy of a stock that tonight's orders sell is not placed: the tracker sells it at the same open. */
function buildMissed(a) {
  const f = sorted(a.fills || []);
  if (!f.length) return null;
  const lines = f.map(e => '- ' + orderLine(e) + ': ' + (e.type === 'sell' ? 'sold for about ' : 'bought for about ') + money(e.amount) + ' practice at $' + (Math.round(e.price * 100) / 100).toFixed(2) + '.');
  const sellsNow = new Set(sorted(a.orders).filter(o => o.type === 'sell').map(o => o.t));
  const skip = f.filter(e => e.type === 'buy' && sellsNow.has(e.t)), place = f.filter(e => !skip.includes(e));
  const body = [
    (a.owner ? '@' + a.owner + ' ' : '') + 'The alert for the open on ' + dayLabel(a.fillDay) + ' did not go out, but the practice tracker filled these orders at that open:',
    lines.join('\n'),
    place.length ? 'To keep your account the same as the tracker, place ' + (skip.length ? 'these' : 'them') + ' after 3 PM PT today as market orders too (they fill at the next ' + openPT(a.fillDay) + ' open)' +
      (skip.length ? ': ' + place.map(orderLine).join(', ') : '') + '. If you skip a buy, ignore the later "Sell all" order for that stock.' : null,
    skip.length ? skip.map(e => 'Skip "' + orderLine(e) + '": the tracker sells ' + e.t + ' at that same next open, so also skip "Sell all of ' + e.t + '" in tonight\'s alert.').join('\n') : null,
    footer(a)
  ].filter(Boolean).join('\n\n');
  return { title: 'Missed alert: ' + title(f, TITLE_MAX - 14), body };
}

module.exports = { TZ, dayLabel, ptTime, ptDateTime, ptDay, openPT, closePT, zonedTime, tzOffset, orderLine, orderKey, parseKey, title, buildAlert, buildUpdate, buildMissed, money };
