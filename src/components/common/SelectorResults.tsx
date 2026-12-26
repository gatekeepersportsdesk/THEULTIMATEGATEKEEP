import {listUserPickerSnapshots} from '../../lib/picker_contracts';
import React,{useEffect,useMemo,useState} from 'react';
import {analyzeTickets,groupTickets,readTickets,ticketCsv} from '../../lib/selector_history';
import {fetchNhlBoxes,type NhlBoxResult} from '../../lib/nhl_data';
import {downloadPickerExport} from '../../lib/picker_grading';
const pct=(v:number|null)=>v===null?'—':(100*v).toFixed(1)+'%';
export function SelectorResults({date,scope,market}:{date:string;scope:'today'|'7d'|'all';market:string}){
 const [tick,bump]=useState(0),[reload,refresh]=useState(0);
 const [boxes,setBoxes]=useState<Record<string,NhlBoxResult>>({});
 const [state,status]=useState('');
 useEffect(()=>{
  const update=()=>bump(n=>n+1);
  const events=['gatekeep_benchmark','gatekeep_paper_parlay_locked','gatekeep_first_shown','storage','focus'];
  events.forEach(k=>window.addEventListener(k,update));
  const timer=setInterval(update,300000);
  return ()=>{events.forEach(k=>window.removeEventListener(k,update));clearInterval(timer)};
 },[]);
 const {tickets,skipped,reports=[]}=useMemo(()=>{
  try{return readTickets(localStorage,date,scope,market)}catch{return {tickets:[],skipped:1,reports:[] as string[]}}
 },[date,scope,market,tick,reload]);
 useEffect(()=>{
  let active=true;
  const ids=[...new Set(tickets.flatMap(t=>t.legs.map(l=>String(l.gameId))).filter(k=>/^\d{10}$/.test(k)).map(Number))];
  if(!ids.length){status('');return}
  status('Checking NHL results…');
  fetchNhlBoxes(ids,reload>0).then(b=>{
    if(!active)return;
    if(b)setBoxes(prev=>({...prev,...b}));
    status(!b?'NHL feed unavailable. Prior checks retained.':ids.some(id=>!b[id])?'Some box scores unavailable.':'');
  }).catch(()=>{if(active)status('Box scores unavailable. Prior checks retained.')});
  return ()=>{active=false};
 },[tickets,reload]);
 const lists=listUserPickerSnapshots('nhl').flatMap(s=>{
  const age=(Date.parse(date)-Date.parse(s.slateDate))/86400000;
  if(scope!=='all'&&(age<0||age>(scope==='today'?0:6)))return [];
  const legs=s.legs.filter(l=>market==='all'||(market==='shots'?['sog','shots']:['pts','points']).includes(l.market.toLowerCase()));
  if(!legs.length)return [];
  const wins=legs.filter(l=>l.result==='HIT').length,losses=legs.filter(l=>l.result==='MISS').length;
  return [{s,legs,wins,losses}];
 });
 useEffect(()=>{analyzeTickets(tickets,boxes,true)},[tickets,boxes]);
 const [filters,setFilters]=useState<Record<string,string>>({});
 const all=analyzeTickets(tickets,boxes,false);
 const dimensions={
  Size:(r:typeof all[number])=>r.t.legs.length+' legs',
  Source:(r:typeof all[number])=>r.source,
  Pool:(r:typeof all[number])=>String(r.t.poolChoice||'Unknown'),
  Games:(r:typeof all[number])=>r.t.legs.some(l=>!l.gameId)?'Unknown':
    new Set(r.t.legs.map(l=>String(l.gameId))).size===r.t.legs.length?'Cross-game':'Shared game',
  Outcome:(r:typeof all[number])=>r.result
 };
 const fields=Object.entries(dimensions);
 const rows=all.filter(r=>fields.every(([k,get])=>!filters[k]||filters[k]===get(r)));
 const groups=groupTickets(rows);
 return <div className="space-y-2 p-3 border border-slate-700 rounded-xl text-xs text-slate-300">
  <div className="flex flex-wrap gap-4 items-center"><h3 className="font-bold text-white">Parlay performance · {rows.length} records</h3>
   <button className="text-cyan-300" onClick={()=>refresh(n=>n+1)}>Check results</button>
   {!!rows.length&&<button className="text-cyan-300" onClick={()=>downloadPickerExport('NHL_tickets_'+date+'_'+scope+'.csv',ticketCsv(rows))}>Ticket CSV</button>}
  </div>
  <div className="flex flex-wrap gap-3">{fields.map(([key,get])=><label key={key}>{key} <select className="bg-slate-900 text-cyan-200 p-1" value={filters[key]||''} onChange={e=>setFilters({...filters,[key]:e.target.value})}>
   <option value="">All</option>{[...new Set([...all.map(get),filters[key]].filter(Boolean))].sort().map(v=><option key={v}>{v}</option>)}
  </select></label>)}<button className="text-cyan-300" onClick={()=>setFilters({})}>Reset ticket filters</button></div>
  {filters.Outcome&&<p className="text-amber-300">Outcome filter active. Clear it before evaluating performance.</p>}
  <p>Benchmarks compare exact sizes from one mixed cross-game board. Joint forecasts assume independence. No combined quote or wager is inferred. Primary and later sessions are separate.</p>
  {!!reports.length&&<details><summary className="cursor-pointer text-cyan-200">No-ticket comparisons · {reports.length} (all markets, period only)</summary>{reports.map(x=><p key={x}>{x}</p>)}</details>}
  <p>First shown counts the first qualifying suggestion you see per day and size. Locks are a separate record of your choices. A ticket may appear in both. {market!=='all'&&'Only tickets entirely in this market are shown.'}</p>
  {state&&<p>{state}</p>}{!!skipped&&<p className="text-amber-300">{skipped} inconsistent records omitted.</p>}
  {!rows.length?<p>No tickets match this range and filters. Earlier previews and practice tickets are excluded.</p>:
  <div className="overflow-x-auto"><table className="w-full text-left whitespace-nowrap"><thead><tr>{['Group','W–L','Pending','Review','Hit rate','Mean forecast (n)','Paper ROI (n)','Total','Decided','Gap (pp)','Brier','Avg decimal','Max L streak','With push','With void'].map(k=><th key={k} className="p-2">{k}</th>)}</tr></thead>
  <tbody>{groups.map(g=><tr key={g.label} className="border-t border-slate-800">{[g.label,g.wins+'–'+g.losses,g.pending,g.review,pct(g.rate),pct(g.expected)+' ('+g.known+')',pct(g.roi)+' ('+g.priced+')',g.total,g.decided,g.gap===null?'—':(100*g.gap).toFixed(1),g.brier?.toFixed(3)??'—',g.decimal?.toFixed(2)??'—',g.longest,g.pushes,g.voids].map((x,i)=><td key={i} className="p-2">{x}</td>)}</tr>)}</tbody></table></div>}
  <p>Scroll right for accuracy. Gap = observed minus forecast in percentage points. Gap and Brier use only decided tickets with forecasts. Lower Brier is better. Average decimal uses the paper ROI sample. Prices are recorded entries, independently unverified. Losing streak follows slate and capture time among decisions. Push and void flags can overlap.</p>
  <p>Hit rate uses decided tickets. Pushes and voids need review. Paper ROI assumes one unit per decided lock with a recorded combined quote. My Bets tracks actual money separately.</p>
  {!!rows.length&&<details><summary className="cursor-pointer text-cyan-200">Inspect tickets and legs</summary>
  <div className="max-h-64 overflow-y-auto">{rows.map(r=><div key={r.source+r.t.date+r.t.id+String(r.t.bookAmerican)} className="border-t border-slate-700 py-2">
   <strong>{r.t.date} · {r.source} · {r.t.boardView||r.t.poolChoice} · {r.result}</strong>
   <p>{r.t.legs.length} legs · {r.t.lockedAtUtc} · forecast {pct(r.p)} · recorded odds {r.t.bookAmerican??'—'} · paper units {r.net?.toFixed(2)??'—'}</p>
   {r.t.legs.map((l,i)=><p key={i}>{l.player} · {l.side} {l.line} {l.market} · {r.legs[i]}</p>)}
  </div>)}</div></details>}
  <details className="pt-2 border-t border-slate-700">
   <summary className="cursor-pointer text-cyan-200">Saved picker lists · {lists.length}</summary>
   <p>Each copy keeps its own prices and results. Lists can overlap.</p>
   <div className="max-h-64 overflow-auto">
    {lists.map(({s,legs,wins,losses})=><details className="py-2" key={s.snapshotId}>
      <summary className="cursor-pointer">{s.slateDate} · {s.lockTimeFormatted} · {s.view} {s.bucket?.toUpperCase()} · {wins}W {losses}L · {pct(wins+losses?wins/(wins+losses):null)} · {legs.length} saved</summary>
      {legs.map((l,i)=><p key={i}>{l.player} · {l.market} {l.side} {l.line} at {l.odds??'—'} · {l.result||'Pending'}</p>)}
    </details>)}
   </div>
  </details>
 </div>
}
