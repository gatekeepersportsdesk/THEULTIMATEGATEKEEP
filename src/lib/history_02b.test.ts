import test from 'node:test';
import assert from 'node:assert/strict';
import * as g from './picker_grading';
test('02B imported pending stays pending and conflict stays a recorded miss',()=>{
 const date='2026-10-03';
 const csv='Date,Sport,Matchup,Player,Team,Opponent,Market,Side,Line,Odds,Model_Win_Prob,Model_Mu,Edge_pp,Buckets,Result,Actual_Stat,Is_POTD\n'+
 ['LOST','PENDING','VOID','PUSH'].map((r,i)=>[date,'NHL','NYR vs SEA','Example '+i,'NYR','SEA','Points','UNDER',i===3?1:0.5,-110,'70%',1,20,'EDGE',r,i===3?1:0,''].join(',')).join('\n');
 g.seedPickerHistoryFromCsv(csv,undefined,{force:true,inMemoryOnly:true});
 const read=()=>g.getPickerPlaysForInspection('nhl','today',date,'all','all','all',false,undefined,true);
 const rows=read();assert.equal(rows.length,4);
 const miss=rows.find(r=>r.player==='Example 0')!;
 assert.equal(miss.result,'MISS');assert.equal(miss.conflictFlag,true);assert.equal(miss.unitProfit,-1);
 assert.equal(rows.filter(r=>r.result===null).length,1);
 const stats=g.getPickerPerformance('nhl','today',date,'all',true).edge;
 assert.deepEqual([stats.decided,stats.misses,stats.hits,stats.pending],[1,1,0,1]);
 assert.equal(g.resolveConflictsUsingBoxScore(),0);assert.deepEqual(read(),rows);
});
