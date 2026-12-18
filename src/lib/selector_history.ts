import type {LockedPaperParlay as Ticket} from './potd_parlay';
import type {NhlBoxResult} from './nhl_data';
import {identity} from './nhl_evidence';
import {recordedPaper} from './nhl_paper_result';
import {americanToDecimal} from './odds';

export const FIRST='gatekeep_selector_first_v1_nhl_';
export function captureFirst(store:Storage,t:Ticket,now:number){
 const key=FIRST+t.date+'_'+t.legs.length;
 if(t.sport!=='nhl'||t.isExplicitlyLocked||t.legs.length!==t.legsCount||t.legs.length<2||t.legs.length>5||
    !t.legs.every(l=>(!l.date||l.date===t.date)&&l.playerId&&l.gameId&&Date.parse(l.startTimeUtc??'')>now)||store.getItem(key)!==null)return false;
 store.setItem(key,JSON.stringify({...t,id:'first_'+t.date+'_'+t.legs.length}));
 return true;
}
export function readTickets(store:Storage,date:string,scope:'today'|'7d'|'all',market:string){
 const tickets:Ticket[]=[],seen=new Set<string>();let skipped=0;
 const lock='gatekeep_locked_paper_parlays_v1_nhl_';
 for(let i=0;i<store.length;i++){
  const k=store.key(i);if(!k||(!k.startsWith(FIRST)&&!k.startsWith(lock)))continue;
  const first=k.startsWith(FIRST);
  try{
   const raw=JSON.parse(store.getItem(k)??'null');
   for(const t of (first?[raw]:raw) as Ticket[]){
    if(!t?.id||t.sport!=='nhl'||!Array.isArray(t.legs)||!/^\d{4}-\d{2}-\d{2}$/.test(t.date)||
        k!==(first?FIRST+t.date+'_'+t.legs.length:lock+t.date)||t.legs.length<2||t.legs.length>5||
        (first?t.isExplicitlyLocked!==false:t.isExplicitlyLocked===false)||
        t.legs.some(l=>!l||(l.date&&l.date!==t.date)||typeof l.market!=='string'||(String(l.gameId).match(/20\d\d-\d\d-\d\d/)?.[0]??t.date)!==t.date)){
      skipped++;continue;
    }
    const age=(Date.parse(date)-Date.parse(t.date))/86400000;
    if(scope!=='all'&&(age<0||age>(scope==='today'?0:6)))continue;
    if(market!=='all'&&!t.legs.every(l=>(market==='shots'?['sog','shots']:['pts','points']).includes(l.market.toLowerCase())))continue;
    const id=[first,t.date,t.role,identity(t.legs),t.bookAmerican].join('|');
    if(seen.has(id))continue;seen.add(id);
    tickets.push({...t,isExplicitlyLocked:!first});
   }
  }catch{skipped++}
 }
 return {tickets:tickets.sort((a,b)=>b.date.localeCompare(a.date)),skipped};
}
export function analyzeTickets(tickets:Ticket[],boxes:Record<string,NhlBoxResult>,persist=true){
 return tickets.map(t=>{
  const g=recordedPaper(t,boxes,persist);
  const source=!t.isExplicitlyLocked?'First shown':t.role==='main'?'Locked main':t.role==='alternative'?'Locked alternative':t.role==='research'?'Research only':'Legacy lock';
  const outcome=g.result==='Win'?1:g.result==='Loss'?0:null;
  const p=Number.isFinite(t.jointProb)&&t.jointProb>=0&&t.jointProb<=1?t.jointProb:null;
  // Any reduced ticket needs a fresh price. Exclude it even if another leg lost.
  const review=g.result==='Review'||g.legs.some(v=>v==='Push'||v==='Void');
  const result=g.result==='Pending'?'Pending':review?'Review':g.result;
  const net=outcome!==null&&!review&&t.role!=='research'&&t.isExplicitlyLocked&&t.bookAmerican!=null&&Number.isSafeInteger(t.bookAmerican)&&Math.abs(t.bookAmerican)>=100
    ?outcome*americanToDecimal(t.bookAmerican)-1:null;
  return {t,source,result,p,net,legs:g.legs};
 });
}
export function groupTickets(rows:ReturnType<typeof analyzeTickets>){
 const groups=new Map<string,typeof rows>();
 for(const r of rows){
  const key=r.source+' · '+r.t.legs.length+' legs';
  if(!groups.has(key))groups.set(key,[]);
  groups.get(key)!.push(r);
 }
 return [...groups].sort(([a],[b])=>a.localeCompare(b)).map(([label,g])=>{
  const wins=g.filter(r=>r.result==='Win').length,losses=g.filter(r=>r.result==='Loss').length;
  const odds=g.flatMap(r=>r.net==null?[]:[r.net]);
  const probs=g.flatMap(r=>r.p!=null&&['Win','Loss'].includes(r.result)?[r.p]:[]);
  const avg=(a:number[])=>a.length?a.reduce((s,n)=>s+n,0)/a.length:null;
  return {label,wins,losses,pending:g.filter(r=>r.result==='Pending').length,review:g.filter(r=>r.result==='Review').length,
   rate:wins+losses?wins/(wins+losses):null,expected:avg(probs),known:probs.length,roi:avg(odds),priced:odds.length};
 });
}
export function ticketCsv(rows:ReturnType<typeof analyzeTickets>){
 const csv=(v:unknown)=>'"'+String(v??'').replace(/"/g,'""')+'"';
 return ['Date,Source,Ticket_ID,Captured_UTC,Leg_count,Pool,View,Market_filter,Mode,Model_probability,Book_American,Outcome,Paper_net_units,Leg_results,Selection_details,Model_provenance',
 ...rows.map(({t,source,result,p,net,legs})=>[t.date,source,t.id,t.lockedAtUtc,t.legs.length,t.poolChoice,t.boardView,t.marketFilter,t.gameChoice,p,t.bookAmerican,result,net,legs.join(' / '),JSON.stringify(t.legs),JSON.stringify(t.modelProvenance)].map(csv).join(','))].join('\n');
}
