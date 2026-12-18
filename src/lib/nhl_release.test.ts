import test from 'node:test';
import assert from 'node:assert/strict';
import { getNhl2026GoalieGbg,teamShotsAllowed } from './nhl_2026_priors';
import { NHL_TUNING_DEFAULTS as d } from '../model/nhl_engine';
import { nhlBucket,gradeNhlPickerWithRawBoxes,freezePickerSnapshot,getDailyPickerSnapshot,exportPickerFullDatasetCsv } from './picker_grading';
import { saveUserPickerSnapshot } from './picker_contracts';
import { exactCents,summarizePersonalBets } from './personal_bets';
import { validatePreLockTicket } from './potd_parlay';
import { parseNhlBoxscore } from './nhl_data';
import { paperResult } from './nhl_paper_result';
import { mergeOddsMap } from './odds_ingest';

test('release preserves shipped NHL defaults and loads both rolling windows',()=>{
  assert.deepEqual([d.sogR,d.ptsR,d.ptsShrinkK,d.rhoShotsPoints],[17,60,15,.11]);
  const g=getNhl2026GoalieGbg('Jesper Wallstedt');
  for (const n of [g?.recentSavePctL10,g?.recentSavePctL20,teamShotsAllowed('ANA','10'),teamShotsAllowed('ANA','20')]) assert.ok(Number(n)>0);
});
test('NHL unknown status, short form, excessive price and negative EV cannot qualify',()=>{
  const p:any={gameId:'100',playerId:'23',team:'NYR',opp:'BOS',slateDate:'2026-12-17',sportsbook:'BET99',quoteTime:new Date().toISOString(),startTimeUtc:new Date(Date.now()+3600000).toISOString(),odds:-120,edge:8,ev:.15,prob:.64,inputs:'REAL',availability:'ACTIVE',isEngineQualified:true,engineTag:'STAB',isEdge:true,form:{l5:{games:5},l10:{games:10}}};
  assert.equal(nhlBucket(p).isEdge,true);
  for(const bad of [{playerId:null},{gameId:null},{slateDate:null},{quoteTime:'2020-02-02T12:00:00Z'},{sportsbook:'other'},{startTimeUtc:null},{prob:.4},{inputs:'UNKNOWN'},{availability:'OUT'},{odds:-176},{isEngineQualified:undefined},{form:null},{ev:-.1,isEdge:false,isSafe:true}])
    assert.ok(nhlBucket({...p,...bad}).isAvoid);
});
const date='2026-12-12';
const legs=[1,2].map(playerId=>({playerId,player:'Probe '+playerId,gameId:'2026020101',team:'CAR',opp:'SEA',market:'shots',side:'OVER',line:1.5,date,inputs:'REAL',availability:'ACTIVE',sportsbook:'bet99',odds:-120,pLean:.65,quoteTime:new Date(Date.now()).toISOString(),startTimeUtc:'2099-01-01T04:00:00Z'}));
test('lock rejects another slate, expired starts and duplicate players',()=>{
  const valid=(rows:any[],day=date)=>validatePreLockTicket({legs:rows} as any,{slateDate:day}).valid;
  assert.ok(valid(legs));
  assert.ok(!valid(legs,'2026-12-13'));
  assert.ok(!valid([legs[0],legs[0]]));
  assert.ok(!valid(legs.map(l=>({...l,quoteTime:new Date(Date.now()).toISOString(),startTimeUtc:'2000-01-01T12:00:00Z'}))));
});
const box={gameDate:date,gameState:'OFF',awayTeam:{abbrev:'CAR'},homeTeam:{abbrev:'SEA'},playerByGameStats:{awayTeam:{forwards:legs.map(l=>({playerId:l.playerId,sog:3,toi:'15:34'}))}}};
test('next-day final cannot settle a previous day snapshot',()=>{
  freezePickerSnapshot('nhl',date,legs as any);
  const other={...box,gameDate:'2026-12-13'};
  gradeNhlPickerWithRawBoxes({'2026020101':other},date);
  const snap=getDailyPickerSnapshot('nhl',date);
  assert.equal(snap?.plays.length,2);
  assert.ok(snap?.plays.every(p=>p.result==null));
});
test('paper grading checks official date and missing statistics, preserving original lock',()=>{
  const lock:any={legs,date};
  const before=JSON.stringify(lock);
  const result=(b:any)=>paperResult(lock,{'2026020101':parseNhlBoxscore(b)}).result;
  assert.equal(result(box),'Win');
  assert.equal(result({...box,gameDate:'2026-12-13'}),'Pending');
  assert.equal(result({...box,playerByGameStats:{awayTeam:{forwards:[{playerId:1,toi:'15:00'},box.playerByGameStats.awayTeam.forwards[1]]}}}),'Pending');
  assert.equal(JSON.stringify(lock),before);
});
test('user-only copy exports both legs without a daily index',()=>{
  const slateDate='2026-12-09';
  saveUserPickerSnapshot({sport:'nhl',snapshotId:'release-9',slateDate,legs,bucket:'edge',view:'focused'} as any);
  const rows=exportPickerFullDatasetCsv('nhl','today',slateDate).trim().split('\n');
  assert.equal(rows.length,3);
  assert.ok(rows.slice(1).every(r=>r.includes('release-9')));
});
test('bonus proceeds stay outside cash profit and amounts require exact cents',()=>{
  assert.deepEqual(['25c','0.25','.50','1.234'].map(exactCents),[25,25,50,null]);
  const x=summarizePersonalBets([{stakeType:'bonus',promoStakeCents:200,stake:2,odds:150,result:'HIT',payoutCents:300} as any]);
  assert.equal(x.settledNetCashPnlDollars,0);
  assert.equal(x.bonusReturnedDollars,3);
});
test('a replacement price never inherits an unverified sportsbook or timestamp',()=>{
  const result=mergeOddsMap({x:{book:'bet99',asOf:'yesterday'}},{entries:{x:{over:110,under:-125}}} as any);
  assert.deepEqual(result.x,{over:110,under:-125});
});
test('schedule only accepts games from the requested day',async()=>{
  const {fetchNhlSchedule}=await import('./nhl_data');
  const old=globalThis.fetch;
  try {
    globalThis.fetch=async()=>Response.json({date,games:[{gameId:2026020101,awayTeam:'CAR',homeTeam:'SEA'}]});
    assert.equal((await fetchNhlSchedule('2026-12-13')).length,0);
    assert.equal((await fetchNhlSchedule(date)).length,1);
  } finally {globalThis.fetch=old;}
});
