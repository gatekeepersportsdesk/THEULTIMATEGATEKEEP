import test from 'node:test';
import assert from 'node:assert/strict';
import {playingSheet,skaterStatus,currentSheet,parseNhlTeamPayload,selectTopSkaters} from './nhl_data';
import {parsePostedText,planApply} from './odds_ingest';
const date='2026-12-21',start='2026-12-22T02:00:00Z',now=Date.parse(start)-600000;
const game={gameId:2026020588,startTimeUtc:start,awayTeam:'UTA',homeTeam:'VAN',state:'PRE',venue:'test'};
const spots=[1,2].flatMap(teamId=>Array.from({length:20},(_,i)=>({teamId,playerId:teamId*100+i+1,sweaterNumber:i+1,
  firstName:{default:'Test'},lastName:{default:'Skater'+(i+1)},positionCode:i<18?'C':'G'})));
const pbp={gameDate:date,id:game.gameId,startTimeUTC:start,awayTeam:{id:1,abbrev:'UTA'},homeTeam:{id:2,abbrev:'VAN'},
 gameState:'PRE',gameScheduleState:'OK',plays:[],rosterSpots:spots};
const rail={gameInfo:{homeTeam:{scratches:[{id:222}]},awayTeam:{scratches:[{id:122}]}}};
const sheet=playingSheet(pbp,rail,'',now)!;
const player:any={playerId:101,team:'UTA',availability:'UNKNOWN'};
test('dressed skaters use exact IDs and teams, injuries and scratches block manual checks',()=>{
 assert.equal(sheet.status,'confirmed');assert.equal(Object.keys(sheet.active).length,36);
 assert.equal(skaterStatus(player,sheet,false),'ACTIVE');
 assert.equal(skaterStatus({...player,team:'VAN'},sheet,true),'NOT_IN_LINEUP');
 assert.equal(skaterStatus({...player,playerId:122},sheet,true),'SCRATCHED');
 assert.equal(skaterStatus({...player,availability:'IR'},sheet,true),'IR');
 assert.equal(skaterStatus({...player,playerId:120},sheet,true),'NOT_IN_LINEUP');
});
test('preliminary roster, missing evidence, duplicate IDs and wrong day cannot confirm',()=>{
 const preliminary=playingSheet({...pbp,rosterSpots:[...spots,{...spots[0],playerId:121}]},rail,'',now)!;
 assert.equal(preliminary.status,'waiting');
 assert.equal(skaterStatus(player,preliminary,false),'UNKNOWN');
 assert.equal(playingSheet(pbp,{},'',now)?.status,'waiting');
 assert.equal(playingSheet({...pbp,gameState:'FUT'},rail,'',now)?.status,'waiting');
 assert.equal(playingSheet({...pbp,rosterSpots:[...spots,spots[0]]},rail,'',now)?.status,'waiting');
 assert.equal(currentSheet(sheet,game,'2026-12-22',now),undefined);
 assert.equal(currentSheet(sheet,{...game,gameId:99},date,now),undefined);
 assert.equal(currentSheet(sheet,game,date,now+120000)?.status,'waiting');
 assert.equal(currentSheet(sheet,game,date,Date.parse(start)),undefined);
 assert.equal(playingSheet({...pbp,gameState:'LIVE'},rail,'',now)?.status,'closed');
 assert.equal(playingSheet({...pbp,plays:[{}]},rail,'',now)?.status,'closed');
});
test('official report needs complete matching names, numbers, starters and scratch section',()=>{
 const table='>Name</td>'+spots.slice(0,20).map((s,i)=>'<tr><td>'+(i+1)+'</td><td>'+s.positionCode+'</td><td class="'+(i<5||i===19?'bold':'')+'">TEST SKATER'+(i+1)+'</td></tr>').join('');
 const report='Club Playing Roster December 21, 2026 >Game 0588</td>'+table+table+'<tr id="Scratches">';
 assert.equal(playingSheet(pbp,{},report,now)?.status,'confirmed');
 for(const invalid of [report.replace('0588','0000'),report.replace('SKATER1','OTHER'),report.replace('bold',''),report.replace('Scratches','')])
   assert.equal(playingSheet(pbp,{},invalid,now)?.status,'waiting');
});
test('full team goes to import and log requests including the 17th and 18th skaters',()=>{
 const roster={forwards:spots.slice(0,18).map(s=>({...s,id:s.playerId}))};
 assert.equal(selectTopSkaters({roster}).length,18);
 assert.equal(parseNhlTeamPayload({team:'UTA',roster}).length,18);
});
test('BET99 CSV, JSON and rejection messages keep age and identity rules',()=>{
 const line={date,player:'Test Skater',team:'UTA',opponent:'VAN',gameId:1,playerId:101,book:'bet99',market:'sog',line:1.5,over:-190,under:130,asOf:new Date(Date.now()-10000).toISOString()};
 const opts={book:'best',slateDate:date,candidates:[{id:101,gameId:1,team:'UTA',opp:'VAN',name:line.player,startTimeUtc:new Date(Date.now()+3600000).toISOString()}],keyFor:()=> 'key'};
 for(const body of [JSON.stringify([line]),JSON.stringify({lines:[line]}),Object.keys(line).join(',')+'\n'+Object.values(line).join(',')]){
  const parsed=parsePostedText(body,'nhl');assert.equal(planApply(parsed.lines,opts).matched,1);
 }
 for(const [edit,reason] of [[{asOf:new Date(Date.now()-3600001).toISOString()},'Expired'],[{book:'other'},'BET99'],[{playerId:999},'Player ID'],[{team:'STL'},'Check name']] as const){
  const plan=planApply(parsePostedText(JSON.stringify([{...line,...edit}]),'nhl').lines,opts);
  assert.equal(plan.matched,0);assert.ok(plan.unmatched[0].includes(reason));
 }
 for(const over of ['+90',-110.6,'bad'])assert.equal(parsePostedText(JSON.stringify([{...line,over}]),'nhl').lines.length,0);
});
