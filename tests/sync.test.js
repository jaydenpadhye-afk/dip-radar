const S=require('../scripts/sync.js');
let ok=true;const eq=(n,a,b)=>{const p=JSON.stringify(a)===JSON.stringify(b);if(!p)ok=false;console.log((p?'PASS ':'FAIL ')+n,p?'':JSON.stringify(a)+' vs '+JSON.stringify(b))};
const good={type:'buy',p:'gen',t:'BRK.B',day:'2026-12-01',n:1,credits:20};
const body='Tap Submit.\n\n```json\n'+JSON.stringify({events:[good,{type:'buy',p:'gen',t:'<script>',credits:5,day:'2026-12-01',n:2},{type:'buy',p:'gen',t:'AAPL',credits:-3,day:'2026-12-01',n:3}],passed:{'AAPL:2026-12-01':'passed','bad key':'passed'}})+'\n```';
const v=S.parseBody(body);
eq('keeps valid, drops bad events',v.events,[good]);
eq('keeps valid passes only',v.passed,{'AAPL:2026-12-01':'passed'});
eq('garbage body',S.parseBody('hello'),null);
const m1=S.merge({events:[good],passed:{}},v);
eq('no duplicate on resync',[m1.added,m1.merged.events.length],[0,1]);
// keeps the check time and the price shown; rejects a Mega Dip buy (Mega Dip only buys by itself)
const v2=S.clean({events:[{type:'sell',p:'mega',t:'KO',day:'2026-12-01',n:5,tm:'11:22',price:66.5},{type:'buy',p:'mega',t:'KO',credits:5,day:'2026-12-01',n:6},{type:'buy',p:'gen',t:'KO',credits:5,day:'2026-12-01',n:7,tm:'nope',price:-3}]});
eq('time and price kept',v2.events,[{type:'sell',p:'mega',t:'KO',day:'2026-12-01',n:5,tm:'11:22',price:66.5},{type:'buy',p:'gen',t:'KO',day:'2026-12-01',n:7,credits:5}]);
// reply text counts passes too
const m2=S.merge({events:[],passed:{}},{events:[],passed:{'NVDA:2026-12-01':'passed'}});
eq('pass-only reply',S.summary(m2.fresh,m2.newPasses),'Done. Saved 1 pass (NVDA). Dip Radar shows them within about 5 minutes. Nothing else to do.');
const m3=S.merge({events:[good],passed:{}},{events:[good],passed:{}});
eq('repeat reply',S.summary(m3.fresh,m3.newPasses),'Done. These decisions were already saved, so nothing changed. Nothing else to do.');
process.exit(ok?0:1);
