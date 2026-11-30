/* Checks for scripts/notify.js (alert text). Run: node tests/notify.test.js */
'use strict';
const N = require('../scripts/notify.js');

let pass = 0, fail = 0;
function eq(name, a, b) {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (ok) pass++; else fail++;
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '\n   got      ' + JSON.stringify(a) + '\n   expected ' + JSON.stringify(b)));
}
const has = (name, text, part) => eq(name + ': has "' + part + '"', String(text).includes(part), true);

const sell1 = { type: 'sell', t: 'INTU', kind: 'bounce', gain: 5.43, amount: 1052.4, held: 6 };
const sell2 = { type: 'sell', t: 'KO', kind: 'time', gain: -3.12, amount: 951, held: 20 };
const buy1 = { type: 'buy', t: 'AMD', credits: 98, amount: 980, drop: -6.21 };
const buy2 = { type: 'buy', t: 'BRK.B', credits: 97, amount: 970, drop: -5.04 };
const buy3 = { type: 'buy', t: 'GOOGL', credits: 1, amount: 10, drop: -7.5 };
const info = { s: { INTU: { n: 'Intuit Inc', ind: 'Technology' }, AMD: { n: 'Advanced Micro Devices Inc', ind: 'Semiconductors' }, KO: { n: 'Coca-Cola Co' } } };

// ---------------------------------------------------------------- titles
eq('order lines', [N.orderLine(sell1), N.orderLine(buy1), N.orderLine(buy3)], ['Sell all of INTU', 'Buy 98 credits of AMD', 'Buy 1 credit of GOOGL']);
eq('single order title', N.title([buy1]), 'Buy 98 credits of AMD');
eq('sells first, whatever the input order', N.title([buy1, sell1]), 'Sell all of INTU · Buy 98 credits of AMD');
const many = [buy1, buy2, buy3, sell1, sell2];
const t = N.title(many);
eq('long title truncated with "+N more" (<= 90 chars)', [t, t.length <= 90], ['Sell all of INTU · Sell all of KO · Buy 98 credits of AMD · +2 more', true]);
eq('title example from the spec', N.title([sell1, buy1, buy2, buy3], 60), 'Sell all of INTU · Buy 98 credits of AMD · +2 more');
eq('order key (to spot a changed list)', N.orderKey([buy1, sell1]), 'sell INTU, buy AMD 98');

// ---------------------------------------------------------------- Pacific time
eq('day label', N.dayLabel('2026-12-01'), 'Tue, Dec 1');
eq('open in winter (PST)', N.openPT('2026-12-01'), '6:30 AM PT');
eq('open in summer (PDT)', N.openPT('2027-07-06'), '6:30 AM PT');
eq('close', N.closePT('2026-12-01'), '1 PM PT');
eq('21:30 UTC in winter = 1:30 PM PT', N.ptTime(Date.parse('2026-12-01T21:30:00Z')), '1:30 PM PT');
eq('20:30 UTC in summer = 1:30 PM PT', N.ptTime(Date.parse('2027-07-01T20:30:00Z')), '1:30 PM PT');
eq('DST change day (2027-03-14, 10:00 UTC = 3 AM PDT)', N.ptTime(Date.parse('2027-03-14T10:00:00Z')), '3 AM PT');
eq('date and time', N.ptDateTime(Date.parse('2026-12-01T03:17:00Z')), 'Mon, Nov 30, 7:17 PM PT');

// ---------------------------------------------------------------- alert body
const base = { info, owner: 'jaydenpadhye-afk', site: 'https://jaydenpadhye-afk.github.io/dip-radar/', day: '2026-11-30', fillDay: '2026-12-01', credit: 10, startCash: 10000 };
const a = N.buildAlert(Object.assign({ orders: [buy1, sell1, sell2] }, base));
eq('alert title', a.title, 'Sell all of INTU · Sell all of KO · Buy 98 credits of AMD');
eq('body starts with the owner mention and the timing', a.body.split('\n')[0], '@jaydenpadhye-afk Orders for the open on Tue, Dec 1 (6:30 AM PT). Place them after 3 PM PT today as market orders.');
has('sell line with name and reason', a.body, '- **Sell all of INTU** (Intuit Inc). Up 5.4% from the average price paid. About $1,052 practice.');
has('time sell line', a.body, '- **Sell all of KO** (Coca-Cola Co). Held 20 trading days (-3.1%). About $951 practice.');
has('buy line with credits, $ and reason', a.body, '- **Buy 98 credits of AMD** (Advanced Micro Devices Inc). $980 practice. 6.2% below its 5-day high, above its 200-day average.');
eq('Sell section before Buy section', a.body.indexOf('**Sell**') < a.body.indexOf('**Buy**'), true);
has('credit explained', a.body, '1 credit = $10 practice money (0.1% of the $10,000 start).');
has('decision day', a.body, 'Decided on closing prices from Mon, Nov 30.');
has('site link', a.body, 'https://jaydenpadhye-afk.github.io/dip-radar/');
has('disclaimer', a.body, '_Practice tracker. Not financial advice._');
eq('no incomplete-data note when complete', a.body.includes('Note:'), false);
const b = N.buildAlert(Object.assign({ orders: [buy2] }, base, { info: { s: {} }, filled: 0.82 }));
has('ticker without a name still listed', b.body, '- **Buy 97 credits of BRK.B**. $970 practice.');
has('incomplete-data note', b.body, 'closing prices came in for only 82% of stocks');
const summer = N.buildAlert(Object.assign({ orders: [buy1] }, base, { day: '2027-07-02', fillDay: '2027-07-06' }));
has('summer alert: after a holiday weekend, still 6:30 AM PT', summer.body, 'Orders for the open on Tue, Jul 6 (6:30 AM PT).');
eq('no orders: no alert', N.buildAlert(Object.assign({ orders: [] }, base)), null);

// ---------------------------------------------------------------- update issue
const u = N.buildUpdate(Object.assign({ orders: [sell1, buy2], previous: 'sell INTU, buy AMD 98' }, base));
eq('update title', u.title, 'Updated orders for Tue, Dec 1: Sell all of INTU · Buy 97 credits of BRK.B');
has('update: what to cancel', u.body, '**Cancel if you placed it**\n- Buy 98 credits of AMD');
has('update: what is new (same timing as the alert)', u.body, '**New: place after 3 PM PT today as a market order**\n- Buy 97 credits of BRK.B');
has('update: what stays', u.body, '**No change (do not place again)**\n- Sell all of INTU');
has('update: not placed yet, place the full list', u.body, 'If you have not placed the earlier list yet, just place the list at the bottom as market orders.');
has('update mentions the owner', u.body, '@jaydenpadhye-afk');
has('update lists the new orders', u.body, '- **Buy 97 credits of BRK.B**');
eq('update: no raw order key', u.body.includes('buy AMD 98'), false);
eq('parseKey round trip', N.orderKey(N.parseKey('sell INTU, buy AMD 98')), 'sell INTU, buy AMD 98');
const m = N.buildMissed(Object.assign({ fills: [{ type: 'buy', t: 'WST', credits: 100, amount: 1000, price: 251.234 }, { type: 'sell', t: 'KO', amount: 951, price: 60 }] }, base));
eq('missed alert title', m.title, 'Missed alert: Sell all of KO · Buy 100 credits of WST');
has('missed alert body', m.body, '- Buy 100 credits of WST: bought for about $1,000 practice at $251.23.');
has('missed alert: what to do (same timing as the alert)', m.body, 'To keep your account the same as the tracker, place them after 3 PM PT today as market orders too');
eq('missed alert: no "place now"', /place (them )?now/.test(m.body + u.body), false);
// A missed buy of a stock that tonight's orders sell at the same open: skip both, place only the rest.
const m2 = N.buildMissed(Object.assign({ fills: [{ type: 'buy', t: 'ALL', credits: 100, amount: 1000, price: 200 }, { type: 'buy', t: 'WST', credits: 100, amount: 1000, price: 250 }], orders: [{ type: 'sell', t: 'ALL' }, buy1] }, base));
has('missed alert: conflicting buy is skipped', m2.body, 'Skip "Buy 100 credits of ALL": the tracker sells ALL at that same next open, so also skip "Sell all of ALL" in tonight\'s alert.');
has('missed alert: only the rest is placed', m2.body, 'place these after 3 PM PT today as market orders too (they fill at the next 6:30 AM PT open): Buy 100 credits of WST.');
const m3 = N.buildMissed(Object.assign({ fills: [{ type: 'buy', t: 'ALL', credits: 100, amount: 1000, price: 200 }], orders: [{ type: 'sell', t: 'ALL' }] }, base));
eq('missed alert: every buy skipped, nothing to place', [m3.body.includes('To keep your account'), m3.body.includes('Skip "Buy 100 credits of ALL"')], [false, true]);
const u0 = N.buildUpdate(Object.assign({ orders: [], previous: 'buy AMD 98' }, base));
eq('update to no orders: title', u0.title, 'Updated orders for Tue, Dec 1: no orders');
has('update to no orders: cancel', u0.body, 'There are no orders now.\n\n**Cancel if you placed it**\n- Buy 98 credits of AMD');

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
