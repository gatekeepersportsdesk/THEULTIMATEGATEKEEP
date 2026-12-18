// Only carry history. Never copy keys, odds caches, preferences or account credentials.
const historyKeys=/^gatekeep_(?:personal_bets_v1|parlay_paper_v1|(?:nhl|nba|mlb|nfl)_card_v1|nhl_ledger_v2|nba_ledger_v1|mlb_ledger_v59|nfl_(?:snapshots|bets|actuals)_v15|(?:picker_snap_v1|picker_dates_v1|user_snap_v2|user_snaps_idx_v2|user_snaps_date_v2|locked_paper_parlays_v1|nhl_frozen_potd_parlay_v1|potd_last_preview_v1|selector_first_v1|ticket_grade_v1)_[\w.:-]+)$/;
export function historyBackup(store:Storage){
  const records:Record<string,string>={};
  for(let i=0;i<store.length;i++){
    const key=store.key(i);
    if(!key || !historyKeys.test(key)) continue;
    const raw=store.getItem(key);
    if(raw!==null) records[key]=raw;
  }
  return {format:'gatekeep-history-1',created:new Date().toISOString(),records};
}
export function downloadHistory(){
  const backup=historyBackup(localStorage);
  if(!Object.keys(backup.records).length) throw Error('No saved history here. Open the original app in its original browser.');
  const a=document.createElement('a');
  a.download='Gatekeep_private_'+backup.created.replace(/[:.]/g,'-')+'.json';
  a.href=URL.createObjectURL(new Blob([JSON.stringify(backup)],{type:'application/json'}));
  a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
}
// END EXPORT
type Change={key:string; before:string|null; after:string};
type Row=Record<string,any>;
const obj=(v:any):v is Row=>!!v && typeof v==='object' && !Array.isArray(v);
const dateOK=(x:any)=>typeof x==='string' && /^\d{4}-\d\d-\d\d$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;
const same=(a:any,b:any)=>JSON.stringify(a)===JSON.stringify(b);
function validate(k:string,v:any){
  const leg=(p:any)=>obj(p)&&typeof p.player==='string'&&typeof p.market==='string'&&typeof p.side==='string'&&Number.isFinite(p.line);
  if(k.startsWith('gatekeep_ticket_grade_v1_')){
    try{
      const [day,id,legs]=JSON.parse(v.token);
      let hash=0;
      for(let i=0;i<v.token.length;i++)hash=(Math.imul(hash,31)+v.token.charCodeAt(i))>>>0;
      return dateOK(day)&&id&&k==='gatekeep_ticket_grade_v1_'+day+'_'+hash&&Array.isArray(legs)&&legs.length>=2&&legs.length<=5&&Array.isArray(v.legs)&&v.legs.length===legs.length&&v.legs.every((x:any)=>['Hit','Miss','Push','Void'].includes(x));
    }catch{return false}
  }
  if(k.startsWith('gatekeep_picker_snap_v1_'))return obj(v)&&dateOK(v.date)&&k==='gatekeep_picker_snap_v1_'+v.sport+'_'+v.date&&Array.isArray(v.plays)&&v.plays.every(leg)&&(!v.originalPlays||Array.isArray(v.originalPlays)&&v.originalPlays.every(leg));
  if(k.startsWith('gatekeep_user_snap_v2_'))return obj(v)&&dateOK(v.slateDate)&&typeof v.sport==='string'&&k==='gatekeep_user_snap_v2_'+v.snapshotId&&Array.isArray(v.legs)&&v.legs.every(leg);
  if(k.startsWith('gatekeep_locked_paper_parlays_v1_'))return Array.isArray(v)&&v.every(t=>obj(t)&&t.id&&dateOK(t.date)&&k==='gatekeep_locked_paper_parlays_v1_'+t.sport+'_'+t.date&&Array.isArray(t.legs)&&t.legs.length>=2&&t.legs.every((l:any)=>leg(l)&&(!l.date||l.date===t.date)));
  if(k.includes('potd_last_preview')||k.includes('selector_first'))return obj(v)&&dateOK(v.date)&&Array.isArray(v.legs)&&v.legs.every(leg);
  if(k.includes('frozen_potd'))return obj(v);
  if(k.includes('nfl_actuals')||k.includes('nfl_bets'))return obj(v)&&Object.values(v).every(obj);
  if(!Array.isArray(v))return false;
  if(k.includes('picker_dates')||k.includes('user_snaps_'))return v.every(x=>typeof x==='string');
  if(k==='gatekeep_personal_bets_v1')return v.every(x=>leg(x)&&typeof x.id==='string'&&x.id&&dateOK(x.date)&&
    ['nhl','nba','nfl','mlb'].includes(x.sport)&&['OVER','UNDER'].includes(x.side)&&
    ['HIT','MISS','PUSH','VOID','PENDING'].includes(x.result)&&Number.isSafeInteger(x.odds)&&Math.abs(x.odds)>=100&&
    (x.stakeType==null||['bonus','cash'].includes(x.stakeType))&&[x.stakeCents,x.promoStakeCents,x.payoutCents].every(c=>c==null||Number.isSafeInteger(c)&&c>=0)&&
    (x.stakeCents>0||x.promoStakeCents>0||Number.isFinite(x.stake)&&x.stake>0)&&
    (!x.isParlay||Array.isArray(x.legs)&&x.legs.length>=2)&&(!x.legs||Array.isArray(x.legs)&&x.legs.every(leg)));
  if(k==='gatekeep_parlay_paper_v1')return v.every(x=>obj(x)&&x.id&&dateOK(x.date)&&Array.isArray(x.legs));
  return v.every(obj);
}
export function planHistory(store:Storage,raw:string){
  const backup=JSON.parse(raw);
  if(backup?.format!=='gatekeep-history-1'||!obj(backup.records)||!Object.keys(backup.records).length) throw Error('Choose a Gatekeep history backup.');
  const changes:Change[]=[],issues:string[]=[];
  let bets=0,locks=0,copies=0,days=0,first=0;
  for(const [key,val] of Object.entries(backup.records)){
    if(!historyKeys.test(key)||typeof val!=='string')throw Error('Unrecognized backup field. Nothing imported.');
    let incoming:any,prior:any;
    const before=store.getItem(key);
    try{incoming=JSON.parse(val);prior=before===null?null:JSON.parse(before)}catch{issues.push(key+' · unreadable');continue}
    if(!validate(key,incoming)){issues.push(key+' · unsupported format');continue}
    if(Array.isArray(incoming)){
      const ids=incoming.filter(obj).map(x=>x.id).filter(x=>x!=null);
      if(new Set(ids).size!==ids.length){issues.push(key+' · duplicate IDs. Check the original backup.');continue}
    }
    if(key.includes('personal_bets'))bets+=incoming.length;
    if(key.includes('locked_paper'))locks+=incoming.length;
    if(key.includes('user_snap_'))copies++;
    if(key.includes('picker_snap_'))days++;
    if(key.includes('selector_first'))first++;
    if(before===val||same(prior,incoming))continue;
    let after=val;
    if(before!==null){
      if((key.includes('nfl_actuals')||key.includes('nfl_bets'))&&obj(prior)){
        const merged={...prior};
        for(const [id,item] of Object.entries(incoming)){
          if(Object.hasOwn(prior,id)){if(!same(prior[id],item))issues.push(key+' · kept existing '+id)}
          else if(!['__proto__','constructor','prototype'].includes(id))merged[id]=item;
        }
        if(same(merged,prior))continue;
        after=JSON.stringify(merged);
      }else if(Array.isArray(prior)&&Array.isArray(incoming)){
        const merged=[...prior];
        for(const item of incoming){
          if(typeof item==='string'){if(!merged.includes(item))merged.push(item);continue}
          const found=merged.find(x=>item.id!=null?x?.id===item.id:same(x,item));
          if(found){if(!same(found,item))issues.push(key+' · kept existing '+item.id);continue}
          if(item.id==null&&prior.length){issues.push(key+' · missing ID');continue}
          merged.push(item);
        }
        if(merged.length===prior.length)continue;
        after=JSON.stringify(merged);
      }else{
        if(key.includes('picker_snap_')&&same(incoming.plays,prior?.plays)&&same(incoming.originalPlays,prior?.originalPlays))continue;
        issues.push(key+' · kept existing');continue;
      }
    }
    changes.push({key,before,after});
  }
  return {changes,issues,bets,locks,copies,days,first};
}
export function applyHistory(store:Storage,plan:ReturnType<typeof planHistory>){
  const written:Change[]=[];
  try{
    for(const c of [...plan.changes].sort((a,b)=>a.after.length-b.after.length)){
      if(store.getItem(c.key)!==c.before)throw Error('Data changed during preview. Open your backup again.');
      store.setItem(c.key,c.after);written.push(c);
      if(store.getItem(c.key)!==c.after)throw Error('Could not verify saved records.');
    }
  }catch(e){
    for(const c of written.reverse())if(store.getItem(c.key)===c.after){
      if(c.before===null)store.removeItem(c.key);else store.setItem(c.key,c.before);
    }
    throw e;
  }
}
