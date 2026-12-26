import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {agreement,accepts,forecast,researchMeans,parseLogs,parsePriors,priorCsv,mainLine,checkedRows,indexLogs} from './research22'
import {manifest22,window22,digest} from './journal22'
import {compareMarket} from './context21'
import {projectNhlSkater,priceLine} from '../model/nhl_engine'
const day='2026-12-21',now=Date.parse(day+'T18:00:00Z'),start=day+'T19:00:00Z'
const logs=parseLogs(readFileSync('public/data/nhl_2026_gbg_sog_form.csv','utf8'))
const prior=parsePriors(priorCsv)
const p={...projectNhlSkater({playerId:8477495,name:'Test',team:'FLA',pos:'D',gp:30,shots:66,points:17,priorGp:60,priorPoints:27,priorShots:120,toiAvg:19,recentShots:[],recentPoints:[],availability:'UNKNOWN',inputsSource:'REAL'} as any,'STL'),gameId:77,oppSource:'live' as const}
const q={date:day,playerId:p.playerId,team:p.team,opp:p.opp,gameId:77,market:'sog',line:2.5,book:'bet99',asOf:day+'T17:30:00Z',over:110,under:-120}
test('2.2 data identity and one sided quote protection',()=>{
 assert.equal(prior.size,940)
 assert.ok(accepts({...q,under:null},p,day,start,now))
 for(const bad of [{opp:'SEA'},{date:'2026-12-22'},{playerId:10},{gameId:1},{book:'other'},{line:2},{over:0},{over:null,under:null},{asOf:null},{asOf:day+'T18:00:01Z'},{asOf:day+'T17:00:00Z'},{asOf:day+'T17:30:00'}])assert.ok(!accepts({...q,...bad},p,day,start,now))
 assert.ok(!accepts(q,p,day,start,Date.parse(start)))
})
test('2.2 deterministic main line and window endpoints',()=>{
 assert.equal(mainLine([q,{...q,line:1.5},{...q,over:null,line:.5}]).line,1.5)
 for(const n of [29,30,60,90,91])assert.equal(window22({startTimeUtc:start,state:'PRE'} as any,Date.parse(start)-n*60000),n>=30&&n<=90)
 assert.ok(!window22({state:'LIVE',startTimeUtc:start} as any,now))
})
test('2.2 logs ignore today and reject duplicate player games',()=>{
 const l=logs[0]
 assert.throws(()=>indexLogs([l,l],day))
 assert.equal(indexLogs([{...l,date:'20261221'}],day).size,0)
})
test('2.2 time weighting uses previous games, team change keeps individual history',()=>{
 const a=[10,16,23].map((toi,i)=>({...logs[0],gameId:i+1,team:i?'TOR':'SEA',toi}))
 const v=researchMeans(a,undefined,'F','sog')
 assert.ok(v.expectedMinutes>16)
 assert.ok(v.toi5>v.meanToi)
})
test('2.2 uses actual 2.0 and 2.1 projections and blocks stale opponents',()=>{
 const h=indexLogs(logs,day).get(p.playerId)!
 const trial=(missing:Map<string,string>)=>forecast(p,'sog',2.5,q,{edgeThreshold:3,maxJuice:-175,showStabsOnly:false},day,h,prior.get(p.playerId),missing,'')
 const r=trial(new Map())
 assert.equal(r.arms.v20.over,p.sog.probs[2.5].p_over)
 assert.equal(r.arms.v21!.over,priceLine(compareMarket(p,'sog')!.mean21,p.sog.r,2.5).p_over)
 assert.ok(r.arms.toi5)
 assert.ok(!r.arms.toi5.evaluation?.edge)
 for(const team of [p.team,p.opp])assert.equal(trial(new Map([[team,'stale']])).arms.toi5,null)
})
test('2.2 incomplete or mismatched box blocked',()=>{
 const b:any={gameId:'77',gameDate:day,matchup:['FLA','STL'],players:{},teams:{},final:true}
 for(let i=1;i<=36;i++){b.players[i]={toiSec:1200,points:1,sog:2};b.teams[i]=i<=18?'FLA':'STL'}
 assert.equal(checkedRows(b,77,day,b.matchup).length,36)
 assert.throws(()=>checkedRows(b,78,day,b.matchup))
 delete b.players[1];delete b.players[2];assert.throws(()=>checkedRows(b,77,day,b.matchup))
})
test('2.2 first use, last complete window, no outcomes used',async()=>{
 const batch=(kind:string,at:number)=>({kind,at,id:kind+at,date:day,rows:[{main:true,leadMinutes:60,gameId:1,playerId:3,market:'sog',arms:{toi5:{},perGame:{}}}]})
 const data=[batch('import',3),batch('import',1),batch('window',4),batch('window',2)]
 const a=manifest22(data)
 assert.deepEqual(a.members.map(m=>m.id),['import1/0','window4/0'])
 assert.equal(await digest(a),await digest(manifest22([...data,{kind:'grade',at:5,actual:7}])))
})

test('2.2 agreement is descriptive and requires both legs of the comparison',()=>{
 assert.deepEqual(agreement(.68,.65).bothAtLeast,[60,65])
 assert.equal(agreement(.68,.65).band,'0–3')
 assert.equal(agreement(.7,.65).band,'>3–5')
 assert.deepEqual(agreement(.58,.72).bothAtLeast,[])
})
