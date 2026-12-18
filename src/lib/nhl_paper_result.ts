import { officialNhlResult,type NhlBoxResult } from './nhl_data';
import type { LockedPaperParlay } from './potd_parlay';

// Compute a paper result from the exact game and player. Never write into a lock.
export function paperResult(t:LockedPaperParlay, boxes:Record<string,NhlBoxResult>) {
  const legs = t.legs.map(l=>{
    const box=boxes[String(l.gameId)];
    const outcome=officialNhlResult(box,{...l,date:t.date});
    if(!outcome || ((l as any).date&&(l as any).date!==t.date))return 'Pending';
    if(outcome.voided)return 'Void';
    const actual=outcome.actual as number;
    if(!Number.isFinite(actual) || !Number.isFinite(l.line) || !['OVER','UNDER'].includes(l.side)) return 'Pending';
    if(actual===l.line) return 'Push';
    return (actual>l.line)===(l.side==='OVER') ? 'Hit' : 'Miss';
  });
  const result=legs.length<2 || legs.includes('Pending') ? 'Pending' : legs.includes('Miss') ? 'Loss' :
    legs.every(x=>x==='Hit') ? 'Win' : 'Push or void · check book rules';
  return {legs,result};
}

// Final leg results live in a separate append-only record. A changed contract never reuses a grade.
export function recordedPaper(t:LockedPaperParlay,boxes:Record<string,NhlBoxResult>,persist=false){
  const live=paperResult(t,boxes);
  if(typeof localStorage==='undefined'||t.sport!=='nhl'||!t.id||t.legs.length<2||
    t.legs.some(l=>!l.gameId||!l.playerId||(l.date&&l.date!==t.date)))return live;
  const token=JSON.stringify([t.date,t.id,t.legs.map(l=>[l.gameId,l.playerId,l.team,l.opp,l.market,l.side,l.line])]);
  let hash=0;
  for(let i=0;i<token.length;i++)hash=(Math.imul(hash,31)+token.charCodeAt(i))>>>0;
  const key='gatekeep_ticket_grade_v1_'+t.date+'_'+hash;
  try{
    const raw=localStorage.getItem(key);
    if(raw){
      const r=JSON.parse(raw);
      if(r.token!==token||!Array.isArray(r.legs)||r.legs.length!==t.legs.length||!r.legs.every((x:any)=>['Hit','Miss','Push','Void'].includes(x)))return live;
      const legs=r.legs as typeof live.legs;
      if(live.legs.some((x,i)=>x!=='Pending'&&legs[i]!==x))return {legs,result:'Review'};
      return {legs,result:legs.includes('Miss')?'Loss':legs.every(x=>x==='Hit')?'Win':'Push or void · check book rules'};
    }
    if(persist&&live.result!=='Pending') localStorage.setItem(key,JSON.stringify({token,legs:live.legs,checkedAt:new Date().toISOString()}));
  }catch{
    if(persist&&typeof window!=='undefined')window.dispatchEvent(new Event('gatekeep_capture_error'));
  }
  return live;
}
