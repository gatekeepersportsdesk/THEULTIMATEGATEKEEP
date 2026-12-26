import { getNhlContextAdjustments } from './nhl_context_priors';
import { getTodayIsoDate } from './dates';
import { cutoff, provenance } from './nhl_evidence';
import { officialNhlResult, normalizeNhlTeam, type NhlBoxResult } from './nhl_data';
import { priceLine } from '../model/nhl_engine';
import type { NhlGameMatchup, NhlMarket, NhlSkaterProjection } from '../types/nhl';

export const revision = 'context-2.1-a';
export const studyLines = { sog: [1.5,2.5,3.5,4.5,5.5], pts: [0.5,1.5,2.5] };

// Each record holds both forecasts for one player, game and market.
// Rebuild the product before clipping. Dividing the clipped 2.0 value would be wrong.
export function compareMarket(p:NhlSkaterProjection, market:NhlMarket) {
  const old = p[market];
  if (!old) return;
  const ctx = getNhlContextAdjustments(p.name,p.team,p.opp,p.pos,p.playerId,market);
  const mu = Math.max(.02, old.mu0 * old.oppFactor * ctx.totalFactor);
  if (![old.mu, old.r, old.mu0, old.oppFactor, mu].every(v=>Number.isFinite(v) && v>0)) return;
  const lines = studyLines[market].map(line=>({
    line, control:old.probs[line]?.p_over, candidate:priceLine(mu,old.r,line).p_over
  }));
  if (!lines.every(l=>[l.control,l.candidate].every(x=>Number.isFinite(x) && x>=0 && x<=1))) return;
  return {market, lines, r:old.r, baseMean:old.mu0, opponent:old.oppFactor,
    mean20:old.mu, mean21:mu, context20:old.contextFactor, context21:ctx.totalFactor,
    factors20:old.contextAdjustments, factors21:ctx.adjustments};
}

export function collectPairs(date:string,games:NhlGameMatchup[],players:NhlSkaterProjection[],
  now=Date.now(),today=getTodayIsoDate()) {
  const source = provenance();
  const rows: Array<NonNullable<ReturnType<typeof compareMarket>> & {
    id:string; revision:string; date:string; gameId:number; playerId:number; name:string;
    team:string; opp:string; start:string; captured:string; source:typeof source;
    inputs:'REAL'; availability:'ACTIVE'; oppSource:string;
  }> = [];
  if (date!==today || date<=cutoff || !Number.isFinite(now)) return rows;
  for (const p of players) {
    if (p.availability!=='ACTIVE' || p.inputsSource!=='REAL' || p.oppSource!=='live' ||
        !Number.isSafeInteger(p.playerId) || p.playerId<=0 || !p.name?.trim() ||
        !p.team || !p.opp || p.team===p.opp) continue;
    const matches=games.filter(g=>g.gameId===p.gameId);
    const g=matches[0];
    if (matches.length!==1 || !Number.isSafeInteger(g.gameId) || g.gameId<=0 ||
        !['FUT','PRE'].includes(g.state || '') || !/(Z|[+-]\d\d:\d\d)$/.test(g.startTimeUtc) ||
        !(Date.parse(g.startTimeUtc)>now)) continue;
    const teams=[g.homeTeam,g.awayTeam].map(normalizeNhlTeam);
    if (!teams.includes(p.team) || !teams.includes(p.opp)) continue;
    for (const market of ['sog','pts'] as const) {
      const forecast=compareMarket(p,market);
      if (!forecast) continue;
      rows.push({...forecast, id:[revision,g.gameId,p.playerId,market].join('/'),
        revision,date,gameId:g.gameId,playerId:p.playerId,name:p.name,team:p.team,opp:p.opp,
        start:g.startTimeUtc,captured:new Date(now).toISOString(),source,
        inputs:p.inputsSource,availability:p.availability,oppSource:p.oppSource});
    }
  }
  const seen=new Set<string>(),duplicates=new Set<string>();
  for (const row of rows) {
    if (seen.has(row.id)) duplicates.add(row.id);
    seen.add(row.id);
  }
  return rows.filter(row=>!duplicates.has(row.id));
}
export type Pair=ReturnType<typeof collectPairs>[number];
export type Result={id:string; actual:number|null; recorded:string};
export type Entry=Pair & {result?:Result};

export function matchFinal(row:Pair, box?:NhlBoxResult, now=Date.now()):Result|undefined {
  if (!box || box.gameId!==String(row.gameId) || box.matchup?.length!==2 ||
      !(Date.parse(row.captured)<Date.parse(row.start) && Date.parse(row.start)<=now) ||
      (!box.voided && box.teams?.[String(row.playerId)]!==row.team)) return;
  const grade=officialNhlResult(box,row);
  if (grade) return {id:row.id,actual:grade.voided?null:grade.actual,recorded:new Date(now).toISOString()};
}

export function score(rows:Entry[],market:NhlMarket,line:number,under:boolean,
    version:'control'|'candidate',band?:number) {
  let n=0,expected=0,hits=0,brier=0,logLoss=0;
  const days=new Set<string>();
  for (const row of rows) {
    const actual=row.result?.actual;
    if (row.market!==market || row.revision!==revision || actual==null ||
        !Number.isSafeInteger(actual) || actual<0 || actual===line) continue;
    const over=row.lines.find(l=>l.line===line)?.[version];
    if (over==null || !Number.isFinite(over)) continue;
    const p=under?1-over:over;
    if (band!=null && (p<(band-2.5)/100 || p>=(band+2.5)/100)) continue;
    const y=Number(under?actual<line:actual>line);
    n++; expected+=p; hits+=y; days.add(row.date);
    brier+=(p-y)**2;
    logLoss-=Math.log(Math.max(1e-15,y?p:1-p));
  }
  return n?{n,days:days.size,hits,mean:expected/n,observed:hits/n,brier:brier/n,logLoss:logLoss/n}:null;
}

// Independent IndexedDB. Atomic add-only operations also protect against two open tabs.
export async function journal(pairs:Pair[]=[],results:Result[]=[]):Promise<Entry[]> {
  const db=await new Promise<IDBDatabase>((resolve,reject)=>{
    const open=indexedDB.open('gatekeep-context21',1);
    open.onupgradeneeded=()=>{
      for (const name of ['forecasts','outcomes']) open.result.createObjectStore(name,{keyPath:'id'});
    };
    open.onerror=()=>reject(open.error);
    open.onsuccess=()=>resolve(open.result);
  });
  try {
    return await new Promise<Entry[]>((resolve,reject)=>{
      const tx=db.transaction(['forecasts','outcomes'],'readwrite');
      tx.onabort=()=>reject(tx.error || Error('Study storage failed'));
      const forecasts=tx.objectStore('forecasts'),outcomes=tx.objectStore('outcomes');
      function insert(store:IDBObjectStore, value:Pair|Result) {
        const request=store.add(value);
        request.onerror=event=>{
          if (request.error?.name==='ConstraintError') event.preventDefault();
        };
      }
      for (const row of pairs) if (Date.parse(row.start)>Date.now()) insert(forecasts,row);
      for (const result of results) insert(outcomes,result);
      const saved=forecasts.getAll(), grades=outcomes.getAll();
      tx.oncomplete=()=>{
        const byId=new Map<string,Result>(grades.result.map(g=>[g.id,g]));
        resolve(saved.result.filter(v=>v.revision===revision).map(v=>({...v,result:byId.get(v.id)})));
      };
    });
  } finally {db.close();}
}
