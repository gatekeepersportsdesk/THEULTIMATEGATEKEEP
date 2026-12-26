import test from 'node:test';
import assert from 'node:assert/strict';
import {planHistory,applyHistory,historyBackup} from './records';
import {captureFirst,readTickets,groupTickets,analyzeTickets,ticketCsv,FIRST,parsePickerCsv,readPickerCsvImport,savePickerCsvImport,clearPickerCsvImport,PICKER_CSV_IMPORT_KEY} from './selector_history';
function memory(){
 const map=new Map<string,string>();
 return {get length(){return map.size},key:(i:number)=>[...map.keys()][i]??null,getItem:(k:string)=>map.get(k)??null,
  setItem:(k:string,v:string)=>{map.set(k,v)},removeItem:(k:string)=>{map.delete(k)},clear:()=>map.clear()} as Storage;
}
const date='2026-12-16',startTimeUtc='2026-12-17T03:00:00Z',now=Date.parse('2026-12-16T18:00:00Z');
const legs=[1,2].map(playerId=>({playerId,gameId:'202602010'+playerId,player:'Example '+playerId,market:'shots',side:'OVER',line:1.5,startTimeUtc}));
const sample:any={id:'t',sport:'nhl',date,legsCount:2,legs,jointProb:.45,role:'main',isExplicitlyLocked:true,bookAmerican:150};
const lock='gatekeep_locked_paper_parlays_v1_nhl_'+date;
const first={...sample,isExplicitlyLocked:false};
const boxes:any=Object.fromEntries(legs.map(l=>[l.gameId,{gameDate:date,final:true,voided:false,players:{[l.playerId]:{toiSec:600,sog:2}}}]));
test('first shown captured once per size, with starts and role verified',()=>{
 const store=memory();assert.ok(captureFirst(store,first,now));
 assert.ok(!captureFirst(store,{...first,jointProb:.9},now+10));
 assert.ok(!captureFirst(memory(),sample,now));
 assert.ok(!captureFirst(memory(),first,Date.parse(startTimeUtc)));
 assert.ok(!captureFirst(memory(),{...first,legsCount:3},now));
 assert.equal(JSON.parse(store.getItem(FIRST+date+'_2')!).jointProb,.45);
});
test('day, market and week isolate first suggestions and locks, ignoring duplicates and previews',()=>{
 const s=memory();captureFirst(s,first,now);
 s.setItem(lock,JSON.stringify([sample,sample,first,{...sample,id:'bad',date:'2026-12-15'}]));
 s.setItem('gatekeep_potd_last_preview_v1_nhl_'+date,JSON.stringify(first));
 assert.equal(readTickets(s,date,'all','all').tickets.length,2);
 assert.equal(readTickets(s,date,'today','points').tickets.length,0);
 assert.equal(readTickets(s,'2026-12-22','7d','shots').tickets.length,2);
 assert.equal(readTickets(s,'2026-12-23','7d','all').tickets.length,0);
 assert.equal(readTickets(s,'2026-12-17','today','shots').tickets.length,0);
});
test('separate ROI denominators by role and size with missing prices and no fabricated grades',()=>{
 const loss={...sample,id:'loss',legs:legs.map(l=>({...l,side:'UNDER'}))};
 const unknown={...sample,bookAmerican:undefined,id:'noPrice'};
 const push={...loss,legs:[legs[0],{...legs[1],line:2}]};
 const pending={...sample,legs:[...legs,{...legs[1],gameId:'9999999999'}]};
 const records=analyzeTickets([first,sample,unknown,loss,push,pending,{...sample,role:'alternative'}],boxes);
 const totals=groupTickets(records);
 const main=totals.find(g=>g.label==='Locked main · 2 legs')!;
 assert.equal(totals.length,4);assert.equal(main.rate,2/3);assert.equal(main.review,1);assert.equal(main.roi,.25);
 assert.equal(main.priced,2);assert.equal(totals.find(g=>g.label.startsWith('First'))?.roi,null);
 assert.equal(totals.find(g=>g.label.endsWith('3 legs'))?.pending,1);
 assert.equal(ticketCsv(records).split('\n').length,8);
});
const key='gatekeep_personal_bets_v1';
const bet={id:'cash',date,player:'Example',sport:'nhl',stakeCents:25,odds:-110,result:'PENDING',side:'OVER',line:1.5,market:'shots'};
test('backup and merge preserve original IDs, bets, snapshots, locks and omit credentials',()=>{
 const old=memory(),fresh=memory();
 old.setItem(key,JSON.stringify([bet]));old.setItem('gatekeep_archive_email','private');
 old.setItem('secret','hidden');old.setItem(lock,JSON.stringify([sample]));
 old.setItem('gatekeep_picker_snap_v1_nhl_'+date,JSON.stringify({date,sport:'nhl',plays:legs}));
 old.setItem('gatekeep_user_snap_v2_abc',JSON.stringify({snapshotId:'abc',sport:'nhl',slateDate:date,legs}));
 captureFirst(old,first,now);
 const raw=JSON.stringify(historyBackup(old));assert.ok(!raw.includes('private')&&!raw.includes('hidden'));
 const p=planHistory(fresh,raw);assert.equal(fresh.length,0);
 assert.deepEqual([p.days,p.copies,p.bets,p.locks,p.first],[1,1,1,1,1]);
 applyHistory(fresh,p);assert.deepEqual(historyBackup(fresh).records,historyBackup(old).records);
 assert.equal(planHistory(fresh,raw).changes.length,0);
});
test('existing grades and money survive conflicting imports',()=>{
 const s=memory(),old=memory();s.setItem(key,JSON.stringify([bet]));
 old.setItem(key,JSON.stringify([{...bet,stakeCents:200},{...bet,id:'other'}]));
 const plan=planHistory(s,JSON.stringify(historyBackup(old)));assert.equal(plan.issues.length,1);
 applyHistory(s,plan);assert.deepEqual(JSON.parse(s.getItem(key)!),[bet,{...bet,id:'other'}]);
});
test('quota failure rolls back and unknown keys are rejected',()=>{
 const s=memory(),old=memory();old.setItem(key,JSON.stringify([bet]));old.setItem(lock,JSON.stringify([sample]));
 const plan=planHistory(s,JSON.stringify(historyBackup(old)));
 const set=s.setItem;s.setItem=(k,v)=>{if(k===lock)throw Error('Quota');set(k,v)};
 assert.throws(()=>applyHistory(s,plan));assert.equal(s.length,0);
 assert.throws(()=>planHistory(s,JSON.stringify({format:'gatekeep-history-1',records:{private:'[]'}})));
});
test('NFL history maps migrate without overwriting locally recorded events',()=>{
 const old=memory(),fresh=memory(),k='gatekeep_nfl_bets_v15';
 old.setItem(k,JSON.stringify({a:{price:110},b:{price:120}}));
 fresh.setItem(k,JSON.stringify({a:{price:112}}));
 const plan=planHistory(fresh,JSON.stringify(historyBackup(old)));
 applyHistory(fresh,plan);
 assert.deepEqual(JSON.parse(fresh.getItem(k)!),{a:{price:112},b:{price:120}});
});

test('parsePickerCsv and readPickerCsvImport read localStorage gatekeep_picker_csv_import_v1 with all 17 columns', () => {
  const store = memory();
  const sampleCsv = `Date,Sport,Matchup,Player,Team,Opponent,Market,Side,Line,Odds,Model_Win_Prob,Model_Mu,Edge_pp,Buckets,Result,Actual_Stat,Is_POTD
2026-12-16,NHL,EDM vs VAN,Connor McDavid,EDM,VAN,sog,OVER,3.5,-110,65.2%,3.8,6.4,EDGE,HIT,4,TRUE
2026-12-16,NHL,TOR vs NYR,Auston Matthews,TOR,NYR,pts,OVER,1.5,120,58.0%,1.6,2.1,SAFE,MISS,1,FALSE`;

  savePickerCsvImport(sampleCsv, store);
  assert.equal(store.getItem(PICKER_CSV_IMPORT_KEY), sampleCsv);

  const rows = readPickerCsvImport(store);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].player, 'Connor McDavid');
  assert.equal(rows[0].sport, 'nhl');
  assert.equal(rows[0].isPotd, true);
  assert.equal(rows[0].result, 'HIT');
  assert.equal(rows[0].actualStat, 4);
  assert.equal(rows[0].buckets, 'EDGE');
  assert.equal(rows[1].player, 'Auston Matthews');
  assert.equal(rows[1].isPotd, false);
  assert.equal(rows[1].result, 'MISS');

  clearPickerCsvImport(store);
  assert.equal(readPickerCsvImport(store).length, 0);
});
test('raw picker CSV survives verified backup, restore and conflicting import',()=>{
 const s=memory(),dst=memory(),csv='Date,Sport,Matchup,Player,Team,Opponent,Market,Side,Line,Odds,Model_Win_Prob,Model_Mu,Edge_pp,Buckets,Result,Actual_Stat,Is_POTD\n2026-12-05,NHL,TOR vs SEA,Example,TOR,SEA,Points,UNDER,0.5,-110,70%,1,20,EDGE,WON,0,';
 s.setItem(PICKER_CSV_IMPORT_KEY,csv);
 const backup=JSON.stringify(historyBackup(s));
 const plan=planHistory(dst,backup);
 assert.equal(plan.csvRows,1);applyHistory(dst,plan);
 assert.equal(dst.getItem(PICKER_CSV_IMPORT_KEY),csv);
 assert.equal(planHistory(dst,backup).changes.length,0);
 for(const raw of [backup.replace('Example','Different'),JSON.stringify({format:'gatekeep-history-1',records:{[PICKER_CSV_IMPORT_KEY]:'bad'}})]){
 const conflict=planHistory(dst,raw);assert.equal(conflict.changes.length,0);assert.equal(conflict.issues.length,1)}
});
