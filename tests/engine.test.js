const E=require('../engine.js');
const cfg={avgDays:30,belowAvg:5,startDate:'d00',credit:10,startCash:{mega:10000,gen:10000},entryDrop:10,window:7,step:5,entryCredits:5,stepCredits:8,reCredits:10,reStepCredits:15,maxSteps:4,recover:10,mktMax:2,indMax:5,smallPct:0,maxDE:2,minCov:3,needProfit:true};
const info={s:{A:{n:'A',ind:'X',cap:100,de:1,pm:10,cov:10},B:{n:'B',ind:'Y',cap:100,de:1,pm:10,cov:1}}};
function mk(a){const d=a.map((_,i)=>'d'+String(i).padStart(2,'0'));return {dates:d,c:{SPY:a.map(()=>100),A:a,B:a}}}
let ok=true;const eq=(n,a,b)=>{const p=JSON.stringify(a)===JSON.stringify(b);if(!p)ok=false;console.log((p?'PASS ':'FAIL ')+n,p?'':JSON.stringify(a)+' vs '+JSON.stringify(b))};
// 1: drop 10 then 5% steps from each buy price -> entry + 4 add-ons -> generational
let pr=[100,100,90,85.5,81.2,77.1,73.2,70];
let r=E.run(mk(pr),info,cfg,[]);
eq('ladder credits',r.P.mega.log.filter(l=>l.t==='A').map(l=>l.credits),[5,8,8,8,8]);
eq('generational alert',r.alerts.map(a=>a.t),['A']);
eq('risky B never bought',r.P.mega.log.filter(l=>l.t==='B').length,0);
// 2: user example: threshold at lowest buy, rise far, fall to 90% of high -> nothing
pr=[100,100,90,95,110,120,200,180];
r=E.run(mk(pr),info,cfg,[]);
eq('no buy above threshold',r.P.mega.log.filter(l=>l.t==='A').map(l=>l.credits),[5]);
// 3: down 10, 5, 5, recover 10%+, back to threshold -> 10 credits, then 15 per 5%
pr=[100,100,90,85.5,81.2,90,95,81,76.9,73];
r=E.run(mk(pr),info,cfg,[]);
eq('re-entry ladder',r.P.mega.log.filter(l=>l.t==='A').map(l=>l.credits),[5,8,8,10,15,15]);
eq('gen after 4 shared add-ons',r.alerts.map(a=>a.t),['A']);
// 4: wobble without 10% recovery -> no re-entry buy
pr=[100,100,90,85.5,81.2,83,81.1,84,81];
r=E.run(mk(pr),info,cfg,[]);
eq('no re-entry on wobble',r.P.mega.log.filter(l=>l.t==='A').map(l=>l.credits),[5,8,8]);
// 5: market crash blocks entry
let m=mk([100,100,90,90]);m.c.SPY=[100,100,96,96];r=E.run(m,info,cfg,[]);
eq('market crash blocks',r.P.mega.log.length,0);
// 6: cash runs out -> skip
r=E.run(mk([100,100,90,85.5]),info,Object.assign({},cfg,{startCash:{mega:60,gen:0}}),[]);
eq('skip when out of cash',r.P.mega.log.filter(l=>l.t==='A').map(l=>l.type),['buy','skip']);
// 7: human sell resets ladder, gen buy works
r=E.run(mk([100,100,90,95,99,99,99,99,99,99,88]),info,cfg,[{type:'sell',p:'mega',t:'A',day:'d04',n:1},{type:'buy',p:'gen',t:'A',credits:20,day:'d05',n:2}]);
eq('sell then fresh entry',r.P.mega.log.filter(l=>l.t==='A').map(l=>l.type),['buy','sell','buy']);
eq('gen buy',r.P.gen.log.map(l=>l.credits),[20]);
// 8: intraday dip that recovers by the close is still bought, at the intraday price
let base=mk([100,100,100]);
r=E.run(base,info,cfg,[],{d02:[{tm:'10:07',p:{SPY:100,A:89}},{tm:'11:07',p:{SPY:100,A:95}}]});
eq('intraday dip bought',r.P.mega.log.filter(l=>l.t==='A').map(l=>[l.tm,l.price]),[['10:07',89]]);
// 9: day not closed yet (only market-hours checks): ladder runs and alerts with a time
base=mk([100,100]);
r=E.run(base,info,cfg,[],{d02:[{tm:'10:00',p:{SPY:100,A:90}},{tm:'11:00',p:{SPY:100,A:85.5}},{tm:'12:00',p:{SPY:100,A:81.2}},{tm:'13:00',p:{SPY:100,A:77.1}},{tm:'14:00',p:{SPY:100,A:73.2}}]});
eq('pending-day ladder',r.P.mega.log.filter(l=>l.t==='A').map(l=>l.credits),[5,8,8,8,8]);
eq('pending-day alert time',r.alerts.map(a=>[a.t,a.day,a.tm]),[['A','d02','14:00']]);
eq('last check shown',[r.last,r.lastTm],['d02','14:00']);
// 10: checks are replayed in time order, before that day's close; no double buy at the close
base=mk([100,100,91]);
r=E.run(base,info,cfg,[],{d02:[{tm:'14:00',p:{SPY:100,A:92}},{tm:'10:00',p:{SPY:100,A:90}}]});
eq('time order then close',r.P.mega.log.filter(l=>l.t==='A').map(l=>l.tm),['10:00']);
// 11: market sell-off during the day blocks entry
r=E.run(mk([100,100,100]),info,cfg,[],{d02:[{tm:'10:00',p:{SPY:97,A:89}}]});
eq('intraday market drop blocks',r.P.mega.log.length,0);
// 12: danger words in the news pause automatic buys from that check on
r=E.run(mk([100,100]),info,cfg,[],{d02:[{tm:'10:00',p:{SPY:100,A:89}}]},{A:{day:'d02',tm:'09:45',until:'d40',word:'bankruptcy'}});
eq('flag blocks entry',[r.P.mega.log.length,r.blocked.map(b=>b.t)],[0,['A']]);
r=E.run(mk([100,100,100]),info,cfg,[],{d02:[{tm:'10:00',p:{SPY:100,A:89}}]},{A:{day:'d02',tm:'11:00',until:'d40',word:'fraud'}});
eq('flag found later keeps earlier buy',r.P.mega.log.map(l=>l.tm),['10:00']);
r=E.run(mk([100,100,90,85.5]),info,cfg,[],{},{A:{day:'d03',tm:'close',until:'d40',word:'fraud'}});
eq('flag stops add-ons',r.P.mega.log.filter(l=>l.t==='A').map(l=>l.credits),[5]);
r=E.run(mk([100,100,90]),info,cfg,[],{},{A:{day:'d00',tm:'close',until:'d01',word:'fraud'}});
eq('flag expires',r.P.mega.log.filter(l=>l.t==='A').map(l=>l.credits),[5]);
// 13: spike then give-back is not a dip; a real drop below the average is
r=E.run(mk([100,100,100,115,103.5]),info,cfg,[]);
eq('spike give-back skipped',[r.P.mega.log.length,r.blocked.map(b=>b.t)],[0,['A']]);
r=E.run(mk([100,100,100,115,95]),info,cfg,[]);
eq('drop below average bought',r.P.mega.log.filter(l=>l.t==='A').length,1);
// 14: filter: financial firms skip interest cover; profitable firms with negative or missing cover pass; debt rule off
const sf=E.safety({s:{BK:{ind:'Banking',cap:100,pm:20,cov:null,de:9},CASH:{ind:'Tech',cap:100,pm:20,cov:-5,de:0.1},NOCOV:{ind:'Tech',cap:100,pm:20,cov:null},LOSS:{ind:'Tech',cap:100,pm:-5,cov:-2},LOW:{ind:'Tech',cap:100,pm:5,cov:1.5,de:5}}},Object.assign({},cfg,{maxDE:null}));
eq('filter',['BK','CASH','NOCOV','LOSS','LOW'].map(t=>sf[t].status),['safe','safe','safe','out','out']);
// 15: a 2-for-1 stock split is not a crash: no entry and no add-ons on held shares
r=E.run(mk([100,100,100,50]),info,cfg,[]);
eq('split not bought',[r.P.mega.log.length,r.blocked.map(b=>b.t)],[0,['A']]);
r=E.run(mk([100,100,90,45]),info,cfg,[]);
eq('split no add-on',r.P.mega.log.filter(l=>l.t==='A').map(l=>l.credits),[5]);
eq('split ratio check',[E.splitRatio(100,50),E.splitRatio(100,52),E.splitRatio(100,88)],[0.5,null,null]);
process.exit(ok?0:1);
