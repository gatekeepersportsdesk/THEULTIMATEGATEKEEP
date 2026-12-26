import test from 'node:test';
import assert from 'node:assert/strict';
import {benchmark,saveBenchmark,readTickets,scoreNhl,analyzeTickets} from './selector_history';
import {buildOfficialParlayOfTheDay as build} from './potd_parlay';
import {historyBackup,planHistory} from './records';
import {getTodayIsoDate} from './dates';
const date=getTodayIsoDate();
const input=['BOS','NYR','TOR','EDM','COL'].map((team,i)=>({
 slateDate:date,quoteTime:new Date().toISOString(),startTimeUtc:new Date(Date.now()+3600000).toISOString(),
 isEngineQualified:true,engineTag:'STAB',form:{l5:{games:5,hits:4,hitRatePct:80},l10:{games:10,hits:8,hitRatePct:80},hasForm:true},
 playerId:i+1,id:'p'+i,player:'Skater '+i,team,opp:['MTL','NJD','OTT','CGY','DAL'][i],gameId:String(2026020001+i),
 market:'shots',side:'OVER',line:2.5,odds:-115,overOdds:-115,underOdds:-105,prob:.7,edge:7,modelMu:3.1,r:17,
 inputsSource:'REAL',availability:'ACTIVE',sportsbook:'BET99',bucket:'EDGE',isEdge:true,isSafe:false,ev:.3
})) as any[];
test('five vs three games, no fallback, no first shown, backup and no overwrite',()=>{
 const b=benchmark(date,input,[],build,.58);
 assert.deepEqual(b.sizes.map(s=>s.ticket?.legs.length),[2,3,4,5]);
 assert.deepEqual(benchmark(date,input.slice(0,3),[],build,.58).sizes.map(s=>s.ticket?.legs.length),[2,3,undefined,undefined]);
 const m=new Map();const store={get length(){return m.size},key:(i:number)=>[...m.keys()][i],getItem:(k:string)=>m.get(k)??null,clear:()=>m.clear(),removeItem:(k:string)=>m.delete(k),setItem:(k:string,v:string)=>{m.set(k,v)}} as Storage;
 assert.equal(saveBenchmark(store,b),true);assert.equal(saveBenchmark(store,b),false);assert.equal(m.size,1);
 const rows=analyzeTickets(readTickets(store,date,'today','all').tickets,{},false);
 assert.equal(rows.length,4);assert.ok(rows.every(r=>r.source==='Benchmark primary'&&r.net===null));
 assert.equal(Object.keys(historyBackup(store).records).length,1);
 const backup=JSON.stringify(historyBackup(store));m.clear();const plan=planHistory(store,backup);assert.equal(plan.changes.length,1);assert.deepEqual(plan.issues,[]);
 assert.throws(()=>benchmark(date,[{...input[0],quoteTime:'invalid'}],[],build,.58));
});
test('Brier, paired market, clipping, pricing, pushes and missing quotes',()=>{
 const a:any={id:'x',gameId:'1',playerId:2,quoteTime:new Date().toISOString(),sportsbook:'BET99',line:1.5,side:'OVER',odds:-110,overOdds:-110,underOdds:-110,result:'HIT',prob:.75};
 const r=scoreNhl([a,{...a,result:'PUSH'}]);assert.equal(r.brier,.0625);assert.equal(r.book,.25);assert.equal(r.blend,.140625);assert.equal(r.priced,1);
 const z=scoreNhl([{...a,prob:0,underOdds:null}]);assert.equal(z.clips,1);assert.equal(z.pairs,0);
});
