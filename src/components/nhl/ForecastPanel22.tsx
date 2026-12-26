import React,{useState,useRef,useEffect} from 'react'
import {manifest22,read22,capture22,refresh22,grade22,window22,type Slate22} from '../../lib/journal22'
import {getTodayIsoDate} from '../../lib/dates'
import type {Plan} from '../../lib/odds_ingest'

export function useResearch22(slate:Slate22,enabled:boolean){
 const ref=useRef(slate);ref.current=slate
 const [events,setEvents]=useState<any[]>([])
 const [issue,setIssue]=useState(''),[loading,setLoading]=useState('Checking game logs…')
 const [serial,reset]=useState(0)
 const [busy,setBusy]=useState(false)
 const update=async()=>setEvents(await read22())
 const fail=(e:unknown)=>setIssue('Research storage or grading issue · '+String(e))
 const save=(plan:Plan,raw:string,errors:string[])=>{
  setBusy(true)
  capture22(slate,{plan,raw,errors}).then(update).catch(fail).finally(()=>setBusy(false))
 }
 const date=slate.date
 useEffect(()=>{
  if(!enabled)return
  let stop=false,working=false,lastGrade=0,force=serial>0,lastSlot=-1
  const tick=async()=>{
   if(stop||working)return
   working=true
   try{
    if(Date.now()-lastGrade>900000){
     lastGrade=Date.now()
     grade22().then(update).catch(fail)
    }
    if(date!==getTodayIsoDate()){setLoading('Daily research runs on today’s slate');return}
    try{
     const data=await refresh22(date,force);force=false
     if(stop)return
     setLoading(!data?'Waiting for a new slate':data.missing.size?'Incomplete games · '+[...new Set(data.missing.values())].join(', '):
      'Daily logs ready · through '+data.max.replace(/^(....)(..)(..)$/, '$1-$2-$3'))
    }catch(e){if(!stop)setLoading('Minutes paused · '+String(e))}
    const s=ref.current
    const slot=Math.floor(Date.now()/900000)
    if(!stop&&slot!==lastSlot&&s.date===date&&s.players.length&&s.games.some(g=>window22(g,Date.now()))){
     await capture22(s);lastSlot=slot;await update()
    }
   }catch(e){fail(e)}finally{working=false}
  }
  setLoading('Checking game logs…')
  update().catch(fail)
  void tick()
  const timer=setInterval(tick,60000)
  window.addEventListener('online',tick)
  return ()=>{stop=true;clearInterval(timer);window.removeEventListener('online',tick)}
 },[enabled,date,serial,!!slate.players.length])
 return {save,panel:<Panel date={date} events={events} status={busy?'Saving import…':loading} issue={issue}
 check={()=>{setIssue('');reset(n=>n+1)}}/>}
}
function Panel({date,events,status,issue,check}:{date:string,events:any[],status:string,issue:string,check:()=>void}){
 const [query,search]=useState('')
 const batches=events.filter(e=>e.date===date&&e.rows)
 const imports=batches.filter(e=>e.kind==='import')
 const rows=React.useMemo(()=>batches.flatMap(e=>e.rows.map((r:any,i:number)=>({...r,key:e.id+'/'+i,kind:e.kind,at:e.at}))),[events,date])
 const grades=new Map(events.filter(e=>e.kind==='grade').map(e=>[e.id.slice(6),e]))
 const pct=(a:any)=>a? (100*a.over).toFixed(1)+'%':'—'
 const download=()=>{
 const blob=new Blob([JSON.stringify({version:'gk22-dry-01',studyStarted:false,manifest:manifest22(events),events},null,2)],{type:'application/json'})
 const url=URL.createObjectURL(blob),a=document.createElement('a')
 a.href=url;a.download='Gatekeep_22_dry_run_'+date+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),3000)
 }
 const filtered=rows.filter(r=>(r.name+' '+r.team+' '+r.market+' '+r.playerId).toLowerCase().includes(query.trim().toLowerCase())).reverse()
 return <section className="rounded-xl border border-teal-900 bg-[#0f1b25] p-3 text-xs text-slate-300 space-y-2">
  <div className="flex flex-wrap gap-2 items-center"><strong className="text-teal-300">2.2 research · Dry run</strong>
   <span>{date} · {imports.length} imports · {batches.length-imports.length} window captures</span>
   <button className="ml-auto text-cyan-300 underline" onClick={check}>Check logs &amp; finals</button>
   <button disabled={!events.length} className="text-cyan-300 underline disabled:opacity-40" onClick={download}>Export 2.2 data</button></div>
  <p role="status">{status} · Official picks use 2.0</p>
  {issue&&<p role="alert" className="text-amber-300">{issue}</p>}
  <details><summary className="cursor-pointer text-cyan-200">Inspect {rows.length} forecast rows · {rows.filter(r=>r.blocked).length} without minutes · {rows.filter(r=>grades.has(r.key)).length} graded or void</summary>
  <p className="my-2">Conditional Over estimates. Δ pp compares TOI 5 with Per game. Unknown lineups stay unconfirmed. Normal BET99 file imports save here. Keep today’s NHL desk open for 90–30 minute checks. A dash means unavailable. Stored only in this browser. Export separately before moving. The eight-week study is paused.</p>
  <p>{new Set(rows.map(r=>r.gameId)).size} games captured · {batches.reduce((n,b)=>n+b.excluded.length+(b.import?.plan.unmatched.length||0)+(b.import?.errors.length||0),0)} exclusion messages · Full BET99 coverage unknown</p>
  <input placeholder="Find a forecast or team" className="bg-slate-950 p-2 my-2 rounded" value={query} onChange={e=>search(e.target.value)}/>
  <p>Latest {Math.min(filtered.length,100)} of {filtered.length} matches · All dates in export</p>
  <div className="overflow-auto max-h-72"><table className="text-left tabular-nums whitespace-nowrap w-full"><thead><tr>{['Captured','Skater','Line','2.0','2.1','No context','Per game','Mean TOI','TOI 5','Δ pp','Min','Result','Status'].map(h=><th className="p-2" key={h}>{h}</th>)}</tr></thead><tbody>
  {filtered.slice(0,100).map(r=><tr className="border-t border-slate-700" key={r.key}>
  <td>{new Date(r.at).toLocaleTimeString()} · {r.kind}</td><td className="p-2">{r.name} · {r.team}</td><td>{r.market} {r.line}</td>
  {['v20','v21','noContext','perGame','meanToi','toi5'].map(k=><td key={k} className="p-2">{pct(r.arms[k])}</td>)}
  <td className="p-2">{r.agreementMinutesVsControl?.differencePP.toFixed(1)??'—'}</td><td>{r.expectedMinutes?.toFixed(1)??'—'}</td><td className="p-2">{grades.get(r.key)?.voided?'Void':grades.get(r.key)?.actual??'Pending'}</td>
  <td>{r.availability} · {r.blocked||'Available'}</td></tr>)}
  </tbody></table></div></details>
 </section>
}
