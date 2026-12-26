import {cutoff,verifiedCsv,provenance} from './nhl_evidence'
import {getTodayIsoDate} from './dates'
import {fetchNhlBoxes,officialNhlResult,normalizeNhlTeam} from './nhl_data'
import {CFG,HALF_LIFE,checkedRows,indexLogs,parseLogs,parsePriors,priorCsv,forecast,accepts,mainLine} from './research22'
import type {NhlGameMatchup,NhlSkaterProjection,NhlSettings,NhlOddsMap} from '../types/nhl'
import type {Plan} from './odds_ingest'
import type {NhlTuning} from '../model/nhl_engine'

export type Slate22={date:string,games:NhlGameMatchup[],players:NhlSkaterProjection[],odds:NhlOddsMap,settings:NhlSettings,tuning:NhlTuning,evidence:unknown}
type Import22={plan:Plan,raw:string,errors:string[]}
const build='gk22-dry-02'
// Reviewed Dec 26 against NHL gamecenter boxscores, only for the Dec 20 release.
// Match game, player, team, original SOG and NHL SOG. Never edit source CSV or historical snapshots.
const reviewedShots=new Set([
 '2026020577/8481568/CHI/1/2', // Vlasic
 '2026020579/8475287/LAK/5/4', // Haula
 '2026020579/8482730/LAK/2/3', // Clarke
 '2026020583/8478421/ANA/1/2'  // Greer
])
type LogRow=ReturnType<typeof parseLogs>[number]
export function reconcile22(ref:LogRow[],add:LogRow[],id:number,d:string){
 const fail=(reason:string):never=>{throw Error('MoneyPuck overlap mismatch '+id+' · '+reason)}
 if(!ref.length||ref.length!==add.length)fail('skater count '+ref.length+' vs '+add.length)
 const seen=new Set<number>()
 const updates=[]
 for(const v of add){
 const w=ref.find(r=>r.playerId===v.playerId)
 if(!w||seen.has(v.playerId))return fail('skater '+v.playerId)
 seen.add(v.playerId)
 if(w.gameId!==id||v.gameId!==id||w.team!==v.team||w.date!==d.replaceAll('-','')||w.date!==v.date)
 fail('identity '+v.playerId)
 if(w.pts!==v.pts)fail('points '+v.playerId)
 if(!(Math.abs(v.toi-w.toi)<.017))fail('ice time '+v.playerId)
 if(w.sog===v.sog)continue
 const key=[id,v.playerId,v.team,w.sog,v.sog].join('/')
 if(cutoff!=='2026-12-20'||d!==cutoff||!reviewedShots.has(key))fail('shots '+key)
 updates.push({row:w,nhl:v.sog})
 }
 return updates
}
export async function digest(x:unknown){
 const b=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(x)))
 return [...new Uint8Array(b)].map(v=>v.toString(16).padStart(2,'0')).join('')
}
// One database dedicated to research. Only inserts. A committed batch contains its raw evidence too.
function openDB(){
 return new Promise<IDBDatabase>((resolve,reject)=>{
 const q=indexedDB.open('gatekeep-research22',1)
 q.onupgradeneeded=()=>q.result.createObjectStore('events',{keyPath:'id'})
 q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error)
 })
}
export async function read22():Promise<any[]>{
 const events=await loadAll()
 for(const event of events){
 if(!event.rows)continue
 const {checksum,...stored}=event
 if(stored.rows.length!==stored.count||await digest(stored)!==checksum)throw Error('Invalid batch '+stored.id)
 }
 return events
}
async function loadAll():Promise<any[]>{
 const db=await openDB()
 try{return await new Promise<any[]>((ok,no)=>{
 const q=db.transaction('events').objectStore('events').getAll()
 q.onsuccess=()=>ok(q.result.sort((a,b)=>a.at-b.at));q.onerror=()=>no(q.error)
 })}finally{db.close()}
}
async function commit(records:any[]){
 if(!records.length)return
 const db=await openDB()
 try{await new Promise<void>((ok,no)=>{
 const t=db.transaction('events','readwrite'),store=t.objectStore('events')
 t.oncomplete=()=>ok();t.onabort=()=>no(t.error||Error('Write aborted'))
 for(const row of records){
 const q=store.getKey(row.id)
 q.onsuccess=()=>{if(q.result===undefined)store.add(row)}
 }
 })}finally{db.close()}
}
const prior=parsePriors(priorCsv)
const day=(ms:number)=>new Date(ms).toISOString().slice(0,10)
async function load(date:string){
 const rows=parseLogs(await (await verifiedCsv('/data/nhl_2026_gbg_sog_form.csv')).text())
 const missing=new Map<string,string>()
 const diff=(Date.parse(date)-Date.parse(cutoff))/86400000
 if(!(diff>0&&diff<=15))throw Error('Refresh the weekly MoneyPuck release')
 const extra:typeof rows=[]
 const corrections:{gameId:number,team:string,playerId:number,moneyPuck:number,nhl:number}[]=[]
 // Validate one complete overlap date before using any later official box scores.
 if(diff>1){
 for(let n=0;n<diff;n++){
 const d=day(Date.parse(cutoff)+n*86400000)
 const response=await fetch('/api/nhl/schedule?date='+d+'&refresh=1',{signal:AbortSignal.timeout(12000)})
 if(!response.ok)throw Error('Schedule unavailable '+d)
 const schedule=await response.json()
 if(schedule.date!==d||!Array.isArray(schedule.games))throw Error('Invalid schedule '+d)
 const games:NhlGameMatchup[]=schedule.games.filter((g:NhlGameMatchup)=>String(g.gameId).slice(4,6)==='02')
 if(n===0&&!games.length)throw Error('No overlap for '+d)
 const finals=games.filter(g=>['OFF','FINAL'].includes(g.state||''))
 const boxes=finals.length?await fetchNhlBoxes(finals.map(g=>g.gameId)):{}
 for(const g of games){
 const teams=[g.awayTeam,g.homeTeam].map(normalizeNhlTeam)
 if(['PPD','CNCL'].includes(g.state||''))continue
 try{
 if(!finals.includes(g)||!boxes?.[g.gameId])throw Error('Missing final '+g.gameId)
 const add=checkedRows(boxes[String(g.gameId)],g.gameId,d,teams)
 if(!n){
 const ref=rows.filter(v=>v.gameId===g.gameId&&v.toi>0)
 for(const {row,nhl} of reconcile22(ref,add,g.gameId,d)){
 corrections.push({gameId:g.gameId,team:row.team,playerId:row.playerId,moneyPuck:row.sog,nhl})
 row.sog=nhl
 }
 }else extra.push(...add)
 }catch(e){if(!n)throw e;for(const team of teams)missing.set(team,String(e))}
 }
 }
 }
 const merged=[...rows,...extra]
 if(rows.length===0||!rows.some(r=>r.date===cutoff.replaceAll('-','')))throw Error('MoneyPuck cutoff mismatch')
 return {by:indexLogs(merged,date),missing,hash:await digest(merged),corrections,extra,max:merged.reduce((v,g)=>g.date>v?g.date:v,''),readyAt:Date.now()}
}
type Loaded=Awaited<ReturnType<typeof load>>
let current:{date:string,data:Loaded}|undefined
let inflight:Promise<Loaded>|undefined,loadingDate=''
export async function refresh22(date:string,force=false){
 if(date!==getTodayIsoDate()||date<=cutoff)return
 if(force)current=undefined
 if(current?.date===date&&Date.now()-current.data.readyAt<1800000)return current.data
 if(inflight&&loadingDate===date)return inflight
 loadingDate=date
 current=undefined
 const request=load(date);inflight=request
 try{const data=await request
 if(loadingDate===date)current={date,data}
 return data}finally{if(inflight===request)inflight=undefined}
}
export function window22(g:NhlGameMatchup,now:number){
 const delta=Date.parse(g.startTimeUtc)-now
 return ['FUT','PRE'].includes(g.state||'')&&delta>=1800000&&delta<=5400000
}
export async function capture22(x:Slate22,imp?:Import22){
 const at=Date.now(),date=x.date
 if(date<getTodayIsoDate()||date<=cutoff)return
 const data=current?.date===date&&at-current.data.readyAt>=0&&at-current.data.readyAt<3600000?current.data:undefined
 const groups=new Map<string,any[]>(),excluded:string[]=[]
 const players=new Map<number,NhlSkaterProjection[]>()
 for(const p of x.players)players.set(p.playerId,[...players.get(p.playerId)||[],p])
 const offered=imp?Object.values(imp.plan.entries):Object.entries(x.odds).map(([key,q])=>({...q,market:key.split(':')[0],line:Number(key.split(':')[2])}))
 for(const q of offered){
 const p=players.get(Number(q.playerId)),g=x.games.find(g=>String(g.gameId)===String(q.gameId))
 if(!g||!['FUT','PRE'].includes(g.state||'')||p?.length!==1||!accepts(q,p[0],date,g.startTimeUtc,at)){
 excluded.push([q.playerId,q.market,q.line,'identity, time or price'].join('/'));continue
 }
 const k=Number(q.playerId)+'/'+q.market
 if(!groups.has(k))groups.set(k,[])
 groups.get(k)!.push(q)
 }
 const rows:any[]=[]
 for(const p of x.players){
 const g=x.games.find(g=>g.gameId===p.gameId)
 if(!g||!['PRE','FUT'].includes(g.state||'')||!(Date.parse(g.startTimeUtc)>at)||players.get(p.playerId)?.length!==1||
 ![g.awayTeam,g.homeTeam].map(normalizeNhlTeam).every(t=>[p.team,p.opp].includes(t))||p.team===p.opp||(!imp&&!window22(g,at)))continue
 for(const market of ['sog','pts'] as const){
 if(!p[market])continue
 const quotes=groups.get(p.playerId+'/'+market)||[]
 if(imp&&!quotes.length)continue
 const main=mainLine(quotes)
 for(const q of quotes.length?quotes:[null]){
 const line=q?.line??(market==='sog'?2.5:.5)
 const fields=forecast(p,market,line,q,x.settings,date,data?.by.get(p.playerId)||[],prior.get(p.playerId),data?.missing||new Map(),data?'':'Awaiting verified daily logs')
 rows.push({date,gameId:g.gameId,playerId:p.playerId,name:p.name,team:p.team,opp:p.opp,market,line,quote:q,main:!q||q===main,
 start:g.startTimeUtc,leadMinutes:(Date.parse(g.startTimeUtc)-at)/60000,...fields})
 }
 }
 }
 if(!rows.length&&!imp)return
 const config={build,CFG,HALF_LIFE,settings:x.settings,tuning:x.tuning,source:provenance()}
 const configHash=await digest(config)
 const kind=imp?'import':'window'
 const id=await digest([kind,date,imp?Object.values(imp.plan.entries).map(q=>[q.gameId,q.playerId,q.market,q.line,q.book,Date.parse(q.asOf!),q.over,q.under]).sort():[Math.floor(at/900000),rows.map(r=>r.gameId).filter((v,i,a)=>a.indexOf(v)===i)],configHash])
 const quoteKeys=await Promise.all(rows.map(r=>r.quote?digest([r.quote.book,r.gameId,r.playerId,r.market,r.line,Date.parse(r.quote.asOf),r.quote.over??null,r.quote.under??null]):null))
 rows.forEach((r,i)=>{r.quoteKey=quoteKeys[i];r.snapshotId=id+'/'+i})
 const batch={id,at,date,kind,config,configHash,games:x.games,evidence:x.evidence,import:imp,excluded,reviewedShotChanges:data?.corrections,logHash:data?.hash,logMax:data?.max,readyAt:data?.readyAt,rows,count:rows.length}
 const stored=JSON.parse(JSON.stringify(batch))
 const records:any[]=[{...stored,checksum:await digest(stored)}]
 if(data?.extra.length)records.unshift({id:'logs/'+data.hash,at,date,kind:'logs',extra:data.extra})
 await commit(records)
}
export async function grade22(){
 const events=await read22()
 const done=new Set(events.filter(e=>e.kind==='grade').map(e=>e.id))
 const pending=events.flatMap(e=>(e.rows||[]).map((r:any,i:number)=>({r,id:'grade/'+e.id+'/'+i}))).filter(({r,id})=>!done.has(id)&&Date.parse(r.start)<Date.now())
 const ids=[...new Set<number>(pending.map(v=>v.r.gameId))]
 if(!ids.length)return
 const boxes=await fetchNhlBoxes(ids,true)
 if(!boxes)throw Error('Final scores unavailable')
 const results=[]
 for(const {r,id} of pending){
 const b=boxes[String(r.gameId)]
 if(!b||b.gameId!==String(r.gameId)||b.matchup?.length!==2||!b.matchup.includes(r.team)||!b.matchup.includes(r.opp)||(!b.voided&&b.teams?.[r.playerId]!==r.team))continue
 const result=officialNhlResult(b,r)
 if(result)results.push({id,kind:'grade',at:Date.now(),date:r.date,...result})
 }
 await commit(results)
}

// Outcome-blind cohort manifest. No grades or model error is consulted.
export function manifest22(events:any[]){
 const selected=new Map<string,any>(),counts:Record<string,number>={}
 for(const b of [...events].sort((a,b)=>a.at-b.at)){
  if(!b.rows)continue
  for(const [i,r] of b.rows.entries()){
   if(!r.main)continue
   const key=[b.configHash,b.kind,r.gameId,r.playerId,r.market].join('/')
   if(b.kind==='import'&&selected.has(key))continue
   if(b.kind==='window'&&(r.leadMinutes<30||r.leadMinutes>90||!r.arms.toi5||!r.arms.perGame))continue
   selected.set(key,{id:b.id+'/'+i,kind:b.kind,date:b.date,market:r.market,gameId:r.gameId,line:r.line,paired:!!(r.arms.toi5&&r.arms.perGame),priced:!!r.quote})
  }
 }
 const members=[...selected.values()]
 for(const m of members){
 const k=[m.date,m.kind,m.market,m.paired?'paired':'blocked',m.priced?'priced':'unpriced'].join('/')
 counts[k]=(counts[k]||0)+1
 }
 return {counts,members,dates:[...new Set(members.map(m=>m.date))],offerCoverage:'unknown'}
}
