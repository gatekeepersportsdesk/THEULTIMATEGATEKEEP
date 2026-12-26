import type {LockedPaperParlay as Ticket} from './potd_parlay';
import type {NhlBoxResult} from './nhl_data';
import {identity,freshQuote,provenance} from './nhl_evidence';
import {recordedPaper} from './nhl_paper_result';
import {americanToDecimal} from './odds';

export const BENCH='gatekeep_selector_benchmark_v1_nhl_';
type Builder=typeof import('./potd_parlay').buildOfficialParlayOfTheDay;
type Candidate=Parameters<Builder>[0]['edgePlays'][number];
export function benchmark(date:string,edgePlays:Candidate[],safePlays:Candidate[],build:Builder,threshold:number,session='primary'){
 const now=Date.now(),utc=new Date(now).toISOString(),proof=provenance();
 const input=[...edgePlays,...safePlays];
 if(input.some(p=>p.slateDate!==date||!freshQuote(p.quoteTime,now)||!(Date.parse(p.startTimeUtc||'')>now)))throw Error('Refresh pregame prices.');
 const id='bench_'+date+'_'+session+'_'+now;
 const games=new Set(input.map(p=>String(p.gameId))).size;
 const sizes=[2,3,4,5].map(n=>{
   const out=build({sport:'nhl',date,edgePlays,safePlays,poolChoice:'mixed',gameChoice:'cross',legsCount:n});
   const legs=out?.ticket?.legs;
   if(!out||!legs||out.fallbackTo2Leg||legs.length!==n||new Set(legs.map(l=>l.gameId)).size!==n||new Set(legs.map(l=>l.playerId)).size!==n)
     return {n,reason:games<n?'Too few eligible games':'No exact cross-game ticket passed the builder'};
   const ticket={id:id+'_'+n,sport:'nhl',date,lockedAtMs:now,lockedAtUtc:utc,lockedAtFormatted:utc,
    role:'research',isExplicitlyLocked:false,legsCount:n,poolChoice:'mixed',gameChoice:'cross',marketFilter:'all',
    boardView:'Benchmark '+session,modelProvenance:proof,jointProb:out.jointProb,fairAmerican:out.fairAmerican,
    ticketExplanation:out.ticketExplanation,legs:legs.map((l,i)=>({...l,player:l.playerName,date,prob:l.pLean*(1-(l.pPush??0)),
      pWin:l.pLean*(1-(l.pPush??0)),pPush:l.pPush??0,odds:l.side==='OVER'?l.overOdds:l.underOdds,reason:out.legExplanations?.[i]?.reason}))};
   return {n,ticket};
 });
 return {version:1,date,session,id,utc,proof,threshold,games,count:input.length,rule:'Mixed cross-game exact size • independence estimate',input,sizes};
}
export function saveBenchmark(store:Storage,b:ReturnType<typeof benchmark>){
 const key=BENCH+b.date+'_'+b.session;
 if(store.getItem(key)!==null)return false;
 const raw=JSON.stringify(b);
 if(raw.length>350000)throw Error('Comparison exceeds the storage limit.');
 if(b.input.some(p=>!freshQuote(p.quoteTime)||!(Date.parse(p.startTimeUtc||'')>Date.now())))throw Error('Price or game expired.');
 store.setItem(key,raw);
 if(store.getItem(key)!==raw)throw Error('Unable to verify comparison.');
 return true;
}
export const FIRST='gatekeep_selector_first_v1_nhl_';
export function captureFirst(store:Storage,t:Ticket,now:number){
 const key=FIRST+t.date+'_'+t.legs.length;
 if(t.sport!=='nhl'||t.isExplicitlyLocked||t.legs.length!==t.legsCount||t.legs.length<2||t.legs.length>5||
    !t.legs.every(l=>(!l.date||l.date===t.date)&&l.playerId&&l.gameId&&Date.parse(l.startTimeUtc??'')>now)||store.getItem(key)!==null)return false;
 store.setItem(key,JSON.stringify({...t,id:'first_'+t.date+'_'+t.legs.length}));
 return true;
}
export function readTickets(store:Storage,date:string,scope:'today'|'7d'|'all',market:string){
 const reports:string[]=[];
 const tickets:Ticket[]=[],seen=new Set<string>();let skipped=0;
 const lock='gatekeep_locked_paper_parlays_v1_nhl_';
 for(let i=0;i<store.length;i++){
  const k=store.key(i);
  if(k?.startsWith(BENCH)){
    try{
      const b=JSON.parse(store.getItem(k)||'null');
      if(!b||b.version!==1||!['primary','later'].includes(b.session)||k!==BENCH+b.date+'_'+b.session||!Array.isArray(b.sizes)||b.sizes.length!==4||!Number.isFinite(Date.parse(b.date)))throw Error();
      const age=(Date.parse(date)-Date.parse(b.date))/86400000;
      if(scope!=='all'&&(age<0||age>(scope==='today'?0:6)))continue;
      for(const [i,s] of b.sizes.entries()){
        const t=s.ticket;
        if(s.n!==i+2){skipped++;continue}
        if(!t){if(market==='all')reports.push(b.date+' · '+b.session+' · '+s.n+' legs · '+s.reason+' · '+b.count+' candidates / '+b.games+' games');continue}
        if(t.date!==b.date||t.id!==b.id+'_'+s.n||t.sport!=='nhl'||t.role!=='research'||t.isExplicitlyLocked!==false||!Array.isArray(t.legs)||t.legs.length!==s.n||
          !t.legs.every((l:any)=>l?.date===b.date&&l.playerId&&l.gameId&&typeof l.market==='string'&&Date.parse(l.startTimeUtc)>Date.parse(b.utc))){skipped++;continue}
        if(market!=='all'&&!t.legs.every((l:any)=>(market==='shots'?['sog','shots']:['pts','points']).includes(l.market.toLowerCase())))continue;
        tickets.push({...t,boardView:'Benchmark '+b.session,bookAmerican:undefined});
      }
    }catch{skipped++}
    continue;
  }
  if(!k||(!k.startsWith(FIRST)&&!k.startsWith(lock)))continue;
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
 return {reports,tickets:tickets.sort((a,b)=>b.date.localeCompare(a.date)),skipped};
}
export function analyzeTickets(tickets:Ticket[],boxes:Record<string,NhlBoxResult>,persist=true){
 return tickets.map(t=>{
  const g=recordedPaper(t,boxes,persist);
  const source=String(t.id).startsWith('bench_')&&t.role==='research'&&!t.isExplicitlyLocked?String(t.boardView):!t.isExplicitlyLocked?'First shown':t.role==='main'?'Locked main':t.role==='alternative'?'Locked alternative':t.role==='research'?'Research only':'Legacy lock';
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
   total:g.length,decided:wins+losses,
   pushes:g.filter(r=>r.legs.includes('Push')).length,voids:g.filter(r=>r.legs.includes('Void')).length,
   ...forecastStats(g),
   rate:wins+losses?wins/(wins+losses):null,expected:avg(probs),known:probs.length,roi:avg(odds),priced:odds.length};
 });
}
export function forecastStats(rows:ReturnType<typeof analyzeTickets>){
 const decided=rows.filter(r=>r.result==='Win'||r.result==='Loss').sort((a,b)=>
    a.t.date.localeCompare(b.t.date)||(Date.parse(a.t.lockedAtUtc)||0)-(Date.parse(b.t.lockedAtUtc)||0)||a.t.id.localeCompare(b.t.id));
 const matched=decided.filter(r=>r.p!==null);
 const decimals=decided.flatMap(r=>r.net===null?[]:[americanToDecimal(r.t.bookAmerican!)]);
 const mean=(a:number[])=>a.length?a.reduce((x,y)=>x+y,0)/a.length:null;
 let run=0,longest=0;
 for(const r of decided){run=r.result==='Loss'?run+1:0;longest=Math.max(longest,run)}
 const errors=matched.map(r=>Number(r.result==='Win')-r.p!);
 return {longest,gap:mean(errors),brier:mean(errors.map(x=>x*x)),decimal:mean(decimals)};
}
export function ticketCsv(rows:ReturnType<typeof analyzeTickets>){
 const csv=(v:unknown)=>'"'+String(v??'').replace(/"/g,'""')+'"';
 return ['Date,Source,Ticket_ID,Captured_UTC,Leg_count,Pool,View,Market_filter,Mode,Model_probability,Book_American,Outcome,Paper_net_units,Leg_results,Selection_details,Model_provenance',
 ...rows.map(({t,source,result,p,net,legs})=>[t.date,source,t.id,t.lockedAtUtc,t.legs.length,t.poolChoice,t.boardView,t.marketFilter,t.gameChoice,p,t.bookAmerican,result,net,legs.join(' / '),JSON.stringify(t.legs),JSON.stringify(t.modelProvenance)].map(csv).join(','))].join('\n');
}

type Observation=import('./picker_grading').InspectedPickerPlay;
export function scoreNhl(rows:Observation[]){
 const decided=rows.filter(r=>r.result==='HIT'||r.result==='MISS');
 const valid=(o:unknown):o is number=>Number.isSafeInteger(o)&&Math.abs(Number(o))>=100;
 const priced=decided.filter(r=>valid(r.odds));
 const avg=(a:number[])=>a.length?a.reduce((x,y)=>x+y,0)/a.length:null;
 const scored=decided.flatMap(r=>{
   const p=r.prob;
   if(p==null||!Number.isFinite(p)||p<0||p>1||!Number.isSafeInteger(r.line*2)||Number.isInteger(r.line))return [];
   const y=Number(r.result==='HIT'),over=r.overOdds??r.bothOdds?.overOdds,under=r.underOdds??r.bothOdds?.underOdds;
   const both=valid(over)&&valid(under)&&r.odds===(r.side==='OVER'?over:under)&&
    !!r.gameId&&!!r.playerId&&!!r.quoteTime&&Number.isFinite(Date.parse(r.quoteTime))&&
    (r.sportsbook??r.book)?.toLowerCase()==='bet99'&&!String(r.id).startsWith('seed:');
   const market=both?(1/americanToDecimal(r.odds!))/(1/americanToDecimal(over!)+1/americanToDecimal(under!)):null;
   return [{p,y,market}];
 });
 const paired=scored.filter(x=>x.market!==null);
 return {total:rows.length,n:scored.length,decided:decided.length,priced:priced.length,wins:decided.filter(r=>r.result==='HIT').length,
   hit:avg(scored.map(x=>x.y)),mean:avg(scored.map(x=>x.p)),brier:avg(scored.map(x=>(x.p-x.y)**2)),
   clips:scored.filter(x=>x.p<1e-12||x.p>1-1e-12).length,
   loss:avg(scored.map(({p,y})=>{const q=Math.min(1-1e-12,Math.max(1e-12,p));return -Math.log(y?q:1-q)})),
   roi:avg(priced.map(r=>(r.result==='HIT'?americanToDecimal(r.odds!):0)-1)),
   pairs:paired.length,model:avg(paired.map(x=>(x.p-x.y)**2)),book:avg(paired.map(x=>(x.market!-x.y)**2)),
   blend:avg(paired.map(x=>((x.market!+x.p)/2-x.y)**2))};
}
export const PICKER_CSV_IMPORT_KEY = 'gatekeep_picker_csv_import_v1';

export interface PickerImportRow {
  date: string;
  sport: string;
  matchup: string;
  player: string;
  team: string;
  opponent: string;
  market: string;
  side: 'OVER' | 'UNDER';
  line: number;
  odds: number | null;
  modelWinProb: number;
  modelMu: number | null;
  edgePp: number;
  buckets: string;
  originalBucket?: string;
  result: 'HIT' | 'MISS' | 'PUSH' | 'VOID' | 'PENDING' | null;
  actualStat: number | null;
  isPotd: boolean;
}

export function parsePickerCsv(csvText: string): PickerImportRow[] {
  if (!csvText || typeof csvText !== 'string') return [];
  const lines = csvText.split(/\r?\n/).map(l => l.trim()).filter(l => l.length > 0 && !l.startsWith('#'));
  if (lines.length === 0) return [];

  const parseLine = (line: string): string[] => {
    const out: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  };

  const rawHeader = parseLine(lines[0]);
  const normKey = (s: string) => s.toLowerCase().replace(/[\s_-]/g, '');

  const colMap: Record<string, number> = {};
  rawHeader.forEach((h, idx) => {
    const nk = normKey(h);
    if (nk === 'date') colMap.date = idx;
    else if (nk === 'sport') colMap.sport = idx;
    else if (nk === 'matchup') colMap.matchup = idx;
    else if (nk === 'player') colMap.player = idx;
    else if (nk === 'team') colMap.team = idx;
    else if (nk === 'opponent' || nk === 'opp') colMap.opponent = idx;
    else if (nk === 'market') colMap.market = idx;
    else if (nk === 'side') colMap.side = idx;
    else if (nk === 'line') colMap.line = idx;
    else if (nk === 'odds') colMap.odds = idx;
    else if (nk === 'modelwinprob' || nk === 'modelprob' || nk === 'prob') colMap.modelWinProb = idx;
    else if (nk === 'modelmu' || nk === 'mu') colMap.modelMu = idx;
    else if (nk === 'edgepp' || nk === 'edge') colMap.edgePp = idx;
    else if (nk === 'buckets' || nk === 'bucket') colMap.buckets = idx;
    else if (nk === 'result' || nk === 'outcome') colMap.result = idx;
    else if (nk === 'actualstat' || nk === 'actual') colMap.actualStat = idx;
    else if (nk === 'ispotd' || nk === 'potd') colMap.isPotd = idx;
  });

  const hasHeader = colMap.player !== undefined || colMap.date !== undefined || colMap.sport !== undefined;
  const startIdx = hasHeader ? 1 : 0;

  const getVal = (cols: string[], field: string, fallbackPos: number): string => {
    if (colMap[field] !== undefined) return cols[colMap[field]] ?? '';
    return cols[fallbackPos] ?? '';
  };

  const rows: PickerImportRow[] = [];

  for (let i = startIdx; i < lines.length; i++) {
    const cols = parseLine(lines[i]);
    if (cols.length < 3) continue;

    const dateStr = getVal(cols, 'date', 0);
    const sportStr = (getVal(cols, 'sport', 1) || 'nhl').toLowerCase();
    const matchupStr = getVal(cols, 'matchup', 2);
    const playerStr = getVal(cols, 'player', 3);
    const teamStr = getVal(cols, 'team', 4);
    const oppStr = getVal(cols, 'opponent', 5);
    const marketStr = (getVal(cols, 'market', 6) || 'shots').toLowerCase();
    const sideRaw = (getVal(cols, 'side', 7) || 'OVER').toUpperCase();
    const side: 'OVER' | 'UNDER' = sideRaw === 'UNDER' ? 'UNDER' : 'OVER';

    const lineVal = parseFloat(getVal(cols, 'line', 8));
    const line = Number.isFinite(lineVal) ? lineVal : 0.5;

    const rawOdds = getVal(cols, 'odds', 9).replace(/^\+/, '').trim();
    const parsedOdds = rawOdds ? Number(rawOdds) : NaN;
    const odds = Number.isFinite(parsedOdds) && parsedOdds !== 0 ? Math.round(parsedOdds) : null;

    const probRaw = getVal(cols, 'modelWinProb', 10).replace('%', '').trim();
    const parsedProb = parseFloat(probRaw);
    let modelWinProb = 0.5;
    if (Number.isFinite(parsedProb)) {
      modelWinProb = parsedProb > 1 ? parsedProb / 100 : parsedProb;
    }

    const muVal = parseFloat(getVal(cols, 'modelMu', 11));
    const modelMu = Number.isFinite(muVal) ? muVal : null;

    const edgeVal = parseFloat(getVal(cols, 'edgePp', 12).replace('%', '').trim());
    const edgePp = Number.isFinite(edgeVal) ? edgeVal : 0;

    const originalBucket = hasHeader && colMap.buckets === undefined ? '' : getVal(cols, 'buckets', 13);
    const label = originalBucket.trim().toUpperCase();
    const buckets = label === 'EDGE+SAFE' ? 'EDGE' :
      ['EDGE','SAFE','AVOID'].includes(label) ? label : 'UNCLASSIFIED';

    const resRaw = getVal(cols, 'result', 14).toUpperCase().trim();
    let result: PickerImportRow['result'] = null;
    if (['HIT', 'WON', 'WIN'].includes(resRaw)) result = 'HIT';
    else if (['MISS', 'LOST', 'LOSS'].includes(resRaw)) result = 'MISS';
    else if (resRaw === 'PUSH') result = 'PUSH';
    else if (['VOID', 'DNP'].includes(resRaw)) result = 'VOID';
    else if (resRaw === 'PENDING') result = 'PENDING';

    const actRaw = getVal(cols, 'actualStat', 15);
    const actVal = actRaw !== '' ? parseFloat(actRaw) : NaN;
    const actualStat = Number.isFinite(actVal) ? actVal : null;

    const potdRaw = hasHeader && colMap.isPotd === undefined ? '' : getVal(cols, 'isPotd', 16).toLowerCase().trim();
    const isPotd = ['true', '1', 'yes', 'y', 'potd'].includes(potdRaw);

    if (!playerStr && !dateStr) continue;

    rows.push({
      date: dateStr,
      sport: sportStr,
      matchup: matchupStr || (teamStr && oppStr ? `${teamStr} vs ${oppStr}` : ''),
      player: playerStr,
      team: teamStr,
      opponent: oppStr,
      market: marketStr,
      side,
      line,
      odds,
      modelWinProb,
      modelMu,
      edgePp,
      buckets, originalBucket,
      result,
      actualStat,
      isPotd
    });
  }

  return rows;
}

export function readPickerCsvImport(store?: Storage): PickerImportRow[] {
  try {
    const s = store ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!s) return [];
    const raw = s.getItem(PICKER_CSV_IMPORT_KEY);
    if (!raw) return [];
    return parsePickerCsv(raw);
  } catch {
    return [];
  }
}

export function savePickerCsvImport(csvText: string, store?: Storage): void {
  const s = store ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!s) return;
  s.setItem(PICKER_CSV_IMPORT_KEY, csvText);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('gatekeep_picker_csv_updated'));
    window.dispatchEvent(new CustomEvent('gatekeep_picker_graded'));
  }
}

export function clearPickerCsvImport(store?: Storage): void {
  const s = store ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!s) return;
  s.removeItem(PICKER_CSV_IMPORT_KEY);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('gatekeep_picker_csv_updated'));
    window.dispatchEvent(new CustomEvent('gatekeep_picker_graded'));
  }
}
