import test from 'node:test';
import assert from 'node:assert/strict';
import { collectPairs, compareMarket, matchFinal, score } from './context21';
import { projectNhlSkater,NHL_CONFIG } from '../model/nhl_engine';
import { parseNhlBoxscore } from './nhl_data';
import { getNhlContextAdjustments } from './nhl_context_priors';
import {getNhl2026GoalieForTeam} from './nhl_2026_priors';
import type {NhlPlayerSnapshot} from '../types/nhl';
const date='2098-12-21',now=Date.parse(date+'T18:00:00Z');
const game={gameId:2098020001,awayTeam:'EDM',homeTeam:'MIN',startTimeUtc:date+'T20:00:00Z',state:'FUT',venue:'Test'};
const player:NhlPlayerSnapshot={playerId:8478402,name:'Connor McDavid',pos:'F',team:'EDM',gp:30,
  shots:90,points:45,toiAvg:21,availability:'ACTIVE',inputsSource:'REAL',recentShots:[],recentPoints:[]};
const p={...projectNhlSkater(player,'MIN',{MIN:{sog:.97,pts:.9,source:'live'}}),gameId:game.gameId};
const rows=collectPairs(date,[game],[p],now,date);
test('2.1 preserves 2.0 forecasts and fitted constants, with separate market factors',()=>{
  assert.equal(rows.length,2);
  const original=structuredClone(p);
  const shots=compareMarket(p,'sog')!,points=compareMarket(p,'pts')!;
  assert.deepEqual(p,original);
  assert.deepEqual([shots.r,points.r,NHL_CONFIG.pts.shrinkK,NHL_CONFIG.rhoShotsPoints],[17,60,15,.11]);
  assert.equal(points.opponent,.9);
  assert.equal(shots.opponent,.97);
  assert.ok(shots.factors20?.some(a=>/PP1/.test(a.label)));
  assert.ok(points.factors21.some(a=>/PP1/.test(a.label)));
  assert.ok(!shots.factors21.some(a=>/^(PP[12]|No PP|High danger|Opp goalie)/i.test(a.label)));
  assert.ok(!points.factors21.some(a=>/goalie/i.test(a.label)));
  assert.deepEqual(shots.factors21,shots.factors20?.filter(a=>!/^(PP[12]|No PP|High danger|Opp goalie)/i.test(a.label)));
  assert.equal(compareMarket({...p,pts:null},'pts'),undefined);
  for(const m of rows){
    assert.ok(m.context21>=.75 && m.context21<=1.3);
    assert.equal(m.mean21,Math.max(.02,m.baseMean*m.opponent*m.context21));
    for (const l of m.lines) assert.equal(l.control,p[m.market]!.probs[l.line].p_over);
    assert.ok(m.lines.every((l,i)=>i===0||l.candidate<m.lines[i-1].candidate));
  }
});
test('both strong and weak goalie proxies stay out of study markets',()=>{
  const teams='TOR LAK STL VAN CGY MIN NYR COL PIT BUF NJD WPG NSH PHI DET FLA SJS CBJ VGK SEA EDM WSH UTA MTL ANA CAR CHI TBL OTT NYI DAL BOS'.split(' ');
  const values=new Set<number>();
  for(const team of teams) {
    const gl=getNhl2026GoalieForTeam(team);
    if (!gl) continue;
    const args=['Nobody','EDM',team,'F',0] as const;
    const old=getNhlContextAdjustments(...args);
    for(const item of old.adjustments) if (/goalie/i.test(item.label)) values.add(item.impactPct);
    for (const mode of ['sog','pts'] as const) {
      const r=getNhlContextAdjustments(...args,mode);
      assert.ok(!r.adjustments.some(a=>/goalie/i.test(a.label)));
      assert.deepEqual(r.adjustments,old.adjustments.filter(a=>!/goalie/i.test(a.label)));
    }
  }
  assert.ok(values.has(-8)&&values.has(8));
});
test('no stale, started, ambiguous, unconfirmed, estimated or mismatched research entries',()=>{
  for(const edit of [{availability:'UNKNOWN'},{availability:'OUT'},{inputsSource:'ESTIMATED'},
    {gameId:2},{oppSource:'static'},{team:'TOR'},{opp:'TOR'},{playerId:0}])
    assert.deepEqual(collectPairs(date,[game],[{...p,...edit} as typeof p],now,date),[]);
  for(const edit of [{state:'LIVE'},{startTimeUtc:new Date(now).toISOString()},{startTimeUtc:'bad'}])
    assert.deepEqual(collectPairs(date,[{...game,...edit}],[p],now,date),[]);
  assert.deepEqual(collectPairs(date,[game],[p],now,'2098-12-22'),[]);
  assert.deepEqual(collectPairs(date,[game],[p,p],now,date),[]);
  assert.deepEqual(collectPairs(date,[game,game],[p],now,date),[]);
});
const final=now+6*3600000;
const box=parseNhlBoxscore({id:game.gameId,gameState:'OFF',gameDate:date,homeTeam:{abbrev:'MIN'},
  awayTeam:{abbrev:'EDM'},playerByGameStats:{awayTeam:{forwards:[{playerId:p.playerId,points:1,sog:0,toi:'18:01'}]}}});
test('only a matching final can grade, including zero shots and zero ice voids',()=>{
  const row=rows[0];
  assert.equal(matchFinal(row,box,final)?.actual,0);
  assert.equal(matchFinal(rows[1],box,final)?.actual,1);
  assert.equal(matchFinal(row,box,now),undefined);
  for (const edit of [{gameId:'1'},{gameId:undefined},{gameDate:'bad'},{final:false},{players:{}},{teams:{}},{matchup:['EDM','TOR']}])
    assert.equal(matchFinal(row,{...box,...edit},final),undefined);
  assert.equal(matchFinal(row,{...box,players:{[p.playerId]:{toiSec:0,sog:0,points:0}}},final)?.actual,null);
});
test('paired scores use each band separately and exclude pending and void',()=>{
  const row={...rows[0],lines:[{line:2.5,control:.675,candidate:.725}],result:matchFinal(rows[0],box,final)!};
  const data=[row,rows[0],{...row,result:{...row.result,actual:null}}];
  const v=score(data,'sog',2.5,false,'control',70)!;
  assert.equal(v.n,1);assert.equal(v.hits,0);assert.equal(v.brier,.675**2);
  assert.equal(v.logLoss,-Math.log(1-.675));
  assert.equal(score(data,'sog',2.5,true,'control')?.hits,1);
  assert.equal(score(data,'sog',2.5,false,'candidate',70),null);
  assert.equal(score(data,'pts',2.5,false,'candidate'),null);
});
