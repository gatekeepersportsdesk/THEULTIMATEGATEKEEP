import React,{useState} from 'react';
import {downloadHistory,planHistory,applyHistory} from '../../lib/records';
export function HistoryTransfer({setup=false}:{setup?:boolean}){
 const [plan,setPlan]=useState<ReturnType<typeof planHistory>>();
 const [note,msg]=useState('');
 const btn='bg-cyan-950 px-3 py-2 text-cyan-200 border border-cyan-800 rounded-lg cursor-pointer';
 return <section className="p-4 border border-slate-700 rounded-xl bg-slate-900 text-slate-200 text-sm space-y-3">
  <h2 className="font-bold">Private history transfer</h2>
  <p>Export from the original browser. Back up this destination before restoring. Your file includes personal bets, daily cards, saved lists, previews and paper tickets across sports. Keep the JSON private.</p>
  <div className="flex flex-wrap gap-3">
  {!setup&&<button className={btn} onClick={()=>{try{downloadHistory()}catch(e){msg(String(e))}}}>Download private backup</button>}
  <label className={btn}>Preview backup<input type="file" className="hidden" accept=".json" onChange={async e=>{
    const f=e.target.files?.[0];e.target.value='';setPlan(undefined);msg('');
    if(!f)return;
    try{if(f.size>30000000)throw Error('Backup exceeds 30 MB');setPlan(planHistory(localStorage,await f.text()))}catch(err){msg(String(err))}
  }}/></label></div>
  {plan && <div className="space-y-2">
   <p>Backup · bets {plan.bets} · locks {plan.locks} · saved lists {plan.copies} · daily cards {plan.days} · first suggestions {plan.first}</p>
   {plan.bets===0&&plan.locks===0&&plan.copies===0&&<p className="text-amber-300">No bets, locked tickets or saved lists detected. Check the browser profile and project where you placed your picks before continuing.</p>}
   <p>{plan.changes.length} storage entries to merge. Existing records win conflicts. Reload follows import.</p>
   {!!plan.issues.length&&<details open className="text-amber-300"><summary>{plan.issues.length} skipped or conflicting entries</summary><pre className="max-h-36 overflow-auto">{plan.issues.join('\n')}</pre></details>}
   {setup&&!!plan.issues.length&&<p role="alert">Restore paused. Resolve the flagged entries before importing into this empty browser. Keep your original file.</p>}
   {!!plan.changes.length&&!(setup&&plan.issues.length)&&<button className={btn} onClick={async()=>{try{
    const apply=()=>applyHistory(localStorage,plan);
    if(navigator.locks)await navigator.locks.request('gatekeep-history',apply);else apply();
    window.location.reload()}catch(e){msg('Import stopped. '+String(e));setPlan(undefined)}}}>Merge without replacing existing records</button>}
   <button className="ml-3" onClick={()=>setPlan(undefined)}>Cancel</button>
  </div>}
  <p role="status">{note}</p>
 </section>
}
