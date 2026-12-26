import test from 'node:test';
import assert from 'node:assert/strict';
import {parsePickerCsv} from './selector_history';
import {seedPickerHistoryFromCsv,getPickerPlaysForInspection,getPickerPerformance} from './picker_grading';
test('02A preserves historical labels and only explicit POTD',()=>{
 const day='2026-10-04';
 const labels=['AVOID','SAFE','EDGE','EDGE+SAFE','ALL','','other'];
 const csv=['Date,Sport,Matchup,Player,Team,Opponent,Market,Side,Line,Odds,Model_Win_Prob,Model_Mu,Edge_pp,Buckets,Result,Actual_Stat,Is_POTD',
 ...labels.map((l,i)=>[day,'NHL','NYR vs SEA','Example '+i,'NYR','SEA','Points','OVER',0.5,-110,i===2?'20%':'80%',1,i===2?-18:20,l,'WON',1,''].join(','))].join('\n');
 const expected=['AVOID','SAFE','EDGE','EDGE','UNCLASSIFIED','UNCLASSIFIED','UNCLASSIFIED'];
 assert.deepEqual(parsePickerCsv(csv).map(x=>x.buckets),expected);
 seedPickerHistoryFromCsv(csv,undefined,{force:true,inMemoryOnly:true});
 const rows=getPickerPlaysForInspection('nhl','today',day,'all','all','all',false,undefined,true).sort((a,b)=>a.player.localeCompare(b.player));
 assert.deepEqual(rows.map(x=>x.originalBucket),labels);
 assert.deepEqual(rows.map(x=>x.reportingBucket),expected);
 assert.equal(rows.filter(x=>x.isPotd).length,0);
 assert.equal(rows.filter(x=>x.isAvoid).length,1);
 assert.equal(getPickerPerformance('nhl','today',day,'all',true).avoid.hits,1);
});
