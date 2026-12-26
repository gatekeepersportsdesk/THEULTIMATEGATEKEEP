import test from 'node:test';
import assert from 'node:assert/strict';
import * as g from './picker_grading';
test('partial overlaps, conflicts and distinct prices',()=>{
 const a={Player:'Example',Odds:'-110',Result:'WON'};
 const m=g.mergePickerImports([a,{...a},{...a,Result:'LOST'},{...a,Odds:'-120'}]);
 assert.equal(m.rows.length,1);assert.equal(m.summary.duplicates,1);assert.equal(m.summary.conflicts.length,2);
});
test('imported picks stay separate from original daily view',()=>{
 const date='2026-09-23';
 const csv='Date,Sport,Matchup,Player,Team,Opponent,Market,Side,Line,Odds,Model_Win_Prob,Model_Mu,Edge_pp,Buckets,Result,Actual_Stat,Is_POTD\n'+date+',NHL,A vs B,Example,A,B,Points,UNDER,0.5,-110,70%,1,20,EDGE,WON,0,';
 g.seedPickerHistoryFromCsv(csv,undefined,{force:true,inMemoryOnly:true,extraCsv:csv});
 const read=(src:false|'imported')=>g.getPickerPlaysForInspection('nhl','today',date,'all','all','all',false,undefined,src);
 assert.equal(read('imported').length,1);assert.equal(read(false).length,0);
});
