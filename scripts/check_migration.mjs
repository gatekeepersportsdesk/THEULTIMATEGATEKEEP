// Run from an unpacked release. No network, no external storage, synthetic data only.
import assert from 'node:assert/strict'
const load=path=>import(process.cwd()+'/src/lib/'+path+'.ts')
function mem(){
 let m=new Map()
 return {get length(){return m.size},key:i=>[...m.keys()][i],getItem:k=>m.get(k)??null,setItem:(k,v)=>{m.set(k,v)},removeItem:k=>m.delete(k)}
}
globalThis.localStorage=mem()
const date='2026-12-16',old='2026-12-15',before='2026-12-15T18:00:00Z',now='2026-12-16T18:00:00Z',startTimeUtc='2026-12-16T23:30:00Z'
Date.now=()=>Date.parse(now)
const [b,d,c,p,t,o,h,s,a,g]=await Promise.all(['personal_bets','nhl_data','nhl_card','nhl_paper_result','potd_parlay','odds_ingest','records','selector_history','picker_contracts','picker_grading'].map(load))
const checks=[]
function report(id,expected,observed,extra){
 let ok=true;try{if(typeof observed==='number'&&typeof expected==='number')assert.ok(Math.abs(observed-expected)<1e-12);else assert.deepStrictEqual(observed,expected)}catch{ok=false}
 checks.push({id,ok,expected,observed,extra});console.log(id,ok?'PASS':'DIFF',JSON.stringify(observed))
}
let base={date,player:'Alex Smith',team:'EDM',opp:'VAN',sport:'nhl',playerId:11,gameId:'101',market:'sog',line:2.5,side:'OVER',stake:.25,stakeCents:25,odds:200}
const single=b.createPersonalBet(base)
const row={...base,id:'A',name:base.player,lean:'OVER',mu:3.3,modelMu:3.3,r:17,pm:null,actual:null,result:null}
const right={...row,result:'MISS',actual:1}
const wrong={...row,playerId:77,gameId:'999',team:'TOR',name:'Alex Smithson',actual:5,result:'HIT'}
const grade=(bet,rows)=>b.reconcileBetsWithCardRows([bet],rows).updatedBets[0].result
report('B1 exact row','MISS',grade(single,[right]))
report('B2 longer unrelated name','PENDING',grade(single,[wrong]))
report('B3 unrelated row before correct one','MISS',grade(single,[wrong,right]))
report('B4 other sport','PENDING',grade(b.createPersonalBet({...base,market:'points'}),[{...wrong,name:base.player,sport:'nba',market:'points'}]))
const legs=[base,{...base,gameId:'102',playerId:12,player:'Alex West',team:'TOR',opp:'NYR'}].map(l=>({...l,startTimeUtc,prob:.65}))
const ticket=b.createParlayBet({...base,legs,combinedOdds:200,stakeType:'bonus',promoStakeCents:200})
report('B5 all winning legs auto grade','HIT',grade(ticket,legs.map(l=>({...l,name:l.player,actual:4,result:'HIT'}))))
const paid=b.createPersonalBet({...base,result:'HIT',payoutCents:40})
const cash=b.summarizePersonalBets([paid])
report('B6 cash ROI from receipt',60,cash.roi,cash)
report('B7 cash profit',.15,cash.settledNetCashPnlDollars)
const gross=b.summarizePersonalBets([paid,{...ticket,result:'HIT',payoutCents:400}])
report('B8 separate promo credit',[.15,4],[gross.settledNetCashPnlDollars,gross.bonusReturnedDollars])
for(const [ext,raw,parse] of [['CSV',b.exportBetsToCsv([paid,ticket]),b.parseBetsFromCsv],['JSON',b.exportBetsToJson([paid,ticket]),b.parseBetsFromJson]]){
 const round=parse(raw)
 const fields=r=>[r[0]?.stakeCents??null,r[0]?.payoutCents??null,r[1]?.stakeType??null,r[1]?.promoStakeCents??null,r[1]?.legs?.length??null]
 report('B9 standalone My Bets '+ext+' roundtrip',fields([paid,ticket]),fields(round.bets),round.errors)
}
let drift=[]
for(const cents of [25,50])for(let odds=100;odds<=600;odds++){
 const f=b.calcBetFinancials({...paid,odds,stakeCents:cents,payoutCents:null})
 if(Math.round(f.netPnlDollars*100)+cents!==Math.round(f.returnedDollars*100))drift.push({cents,odds,f})
}
report('B10 internal penny reconciliation',0,drift.length,drift.slice(0,3))
const box=gameDate=>({gameDate,gameState:'OFF',playerByGameStats:{homeTeam:{forwards:legs.map(l=>({playerId:l.playerId,sog:4,toi:'12:45'}))}}})
for(const [label,raw,expected] of [['exact',box(date),['HIT','OVER','Win']],['wrong date',box(old)],['empty final',{gameDate:date,gameState:'OFF'}],['no date',box(undefined)],['not final',{...box(date),gameState:'LIVE'}]]){
 const boxes={'101':d.parseNhlBoxscore(raw),'102':d.parseNhlBoxscore(raw)}
 const x=c.gradeNhlCard([row],boxes,date).rows[0],y=d.gradeNhlLedger([row],boxes).rows[0]
 report('G '+label,expected||[null,null,'Pending'],[x.result,y.result,p.paperResult({date,legs},boxes).result],x.reason)
}
const team={team:'EDM',roster:{forwards:[{id:11,firstName:'Alex',lastName:'Smith'}]},stats:{skaters:[{playerId:11,avgTimeOnIcePerGame:1200,gamesPlayed:30,shots:142,points:'N/A'}]},logs:{11:{gameLog:Array(10).fill({gameId:1,gameDate:old,shots:'',points:'N/A'})}}}
const snap=d.parseNhlTeamPayload(team)
report('I1 malformed logs must not be REAL with complete form',false,snap[0].inputsSource==='REAL'&&snap[0].recentPoints.length===10,snap)
for(const [label,json] of [['unavailable',{}],['no rows',{injuries:[]}],['unrecognized',{injuries:[{unrecognized:true}]}]]){
 global.fetch=async()=>({ok:true,json:async()=>json})
 report('I2 availability '+label,'UNKNOWN',d.applyInjuries(snap,await d.fetchNhlInjuries())[0].availability)
}
const oldPrice={...base,date:old,gameId:'999',team:'TOR',playerId:77,book:'bet99',asOf:before,over:150,under:-175}
const price={...oldPrice,date,gameId:'101',playerId:11,team:'EDM',asOf:now,over:100,under:-120}
const apply=rows=>o.planApply(o.parsePostedText(JSON.stringify(rows),'nhl').lines,{slateDate:date,candidates:[{id:11,name:base.player,gameId:'101',team:'EDM',opp:'VAN',startTimeUtc}],book:'bet99',keyFor:(m,id,l)=>[m,id,l].join(':'),model:()=>({pOver:.7,pUnder:.3})})
report('Q1 wrong event quote',0,apply([oldPrice]).matched,apply([oldPrice]))
report('Q2 latest valid price',100,Object.values(apply([price,oldPrice]).entries)[0].over)
const play=(i,game=1,prob=.65)=>({...base,quoteTime:now,slateDate:date,startTimeUtc,playerId:i,player:'Skater '+i,gameId:String(game),team:game===1?'EDM':'NYR',opp:game===1?'VAN':'MTL',market:'shots',odds:-110,overOdds:-110,underOdds:-110,prob,edge:12,modelMu:3.2,r:17,inputsSource:'REAL',availability:'ACTIVE',sportsbook:'BET99',bucket:'EDGE',isEngineQualified:true,engineTag:'STAB',form:{l5:{games:5,hits:4,hitRatePct:80},l10:{games:10,hits:8,hitRatePct:80},hasForm:true}})
const build=(plays,more={})=>t.buildOfficialParlayOfTheDay({date,sport:'nhl',edgePlays:plays,safePlays:[],legsCount:2,poolChoice:'mixed',gameChoice:'cross',...more})?.ticket
const pair=[play(1),play(2,2)]
report('T0 qualifying pair',2,build(pair)?.legs.length)
for(const [name,edit] of Object.entries({unknown:{availability:'UNKNOWN'},estimated:{inputsSource:'ESTIMATED'},started:{startTimeUtc:now},juice:{odds:-180,overOdds:-180},samePlayer:{playerId:1},wrongDay:{slateDate:old},otherBook:{sportsbook:'other'},pass:{engineTag:'PASS'},incomplete:{form:null},stale:{quoteTime:before}})){
 report('T1 '+name,false,!!build([pair[0],{...pair[1],...edit}]))
}
const pool=Array.from({length:30},(_,i)=>play(i+1))
report('T2 rank 31 other game',true,!!build([...pool,play(31,2,.63)]),{reduced:!!build([...pool.slice(0,29),play(31,2,.63)])})
const push=build(pair.map(l=>({...l,pPush:.4,prob:2/3,line:2})))
report('T3 unconditional both win',.16,push?.jointP,{singleWin:.4,singlePush:.4,singleLoss:.2,conditional:2/3})
const k=b.PERSONAL_BETS_STORAGE_KEY
const plan=(store,items)=>h.planHistory(store,JSON.stringify({format:'gatekeep-history-1',records:{[k]:JSON.stringify(items)}}))
let store=mem()
const mig=plan(store,[paid,ticket])
h.applyHistory(store,mig)
report('M1 full backup preserves records',JSON.stringify([paid,ticket]),store.getItem(k))
report('M2 repeat backup',0,plan(store,[paid,ticket]).changes.length)
const pending={...paid,result:'PENDING',payoutCents:null}
const conflict=plan(store,[pending])
report('M3 protect existing and flag conflict',[0,1],[conflict.changes.length,conflict.issues.length])
const dup=plan(mem(),[paid,pending])
report('M4 conflicting IDs in incoming file',true,dup.issues.length>0,dup.changes.map(x=>JSON.parse(x.after).map(y=>[y.id,y.result])))
const invalid={id:'invalid',date:'2026-02-30',sport:'nhl',player:'Test'}
report('M5 reject nonsensical date / incomplete personal bet',0,plan(mem(),[invalid]).changes.length)
const sim={...mem(),setItem(){throw Error('out of space')}}
globalThis.localStorage=sim
const quota=fn=>{try{const res=fn();return res===false?'rejected':'success or silent'}catch{return 'rejected'}}
const log=console.error;console.error=()=>{}
report('M6 cash save out of space','rejected',quota(()=>b.savePersonalBets([paid])))
console.error=log
report('M7 saved list out of space','rejected',quota(()=>a.saveUserPickerSnapshot({snapshotId:'test',slateDate:date,sport:'nhl',legs})),{persisted:sim.length,readableInMemory:!!a.getUserPickerSnapshot('test')})
globalThis.localStorage=mem()
const hist={id:'lock',date,sport:'nhl',role:'main',isExplicitlyLocked:true,legs,jointProb:.42,bookAmerican:150}
const boxes={'101':d.parseNhlBoxscore(box(date)),'102':d.parseNhlBoxscore(box(date))}
report('S1 grade available then no box',['Win','Win'],[s.analyzeTickets([hist],boxes)[0].result,s.analyzeTickets([hist],{})[0].result])
console.log('Passed',checks.filter(x=>x.ok).length,'of',checks.length)
if(checks.some(x=>!x.ok))process.exitCode=1
