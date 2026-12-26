import React, {useEffect, useMemo, useState} from 'react';
import {getTodayIsoDate} from "../../lib/dates";
import {compareMarket, revision, collectPairs, journal, matchFinal, score, studyLines, type Entry} from '../../lib/context21';
import {fetchNhlBoxes} from '../../lib/nhl_data';
import type {NhlGameMatchup,NhlMarket,NhlSkaterProjection} from '../../types/nhl';

type Props={date:string; games:NhlGameMatchup[]; projections:NhlSkaterProjection[]};
const pct=(p:number)=>(p*100).toFixed(1)+'%';
const control='border border-slate-700 bg-slate-950 rounded-lg py-1.5 px-2';
function download(rows:Entry[]) {
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob([JSON.stringify({schema:'context21-1',probabilities:'over',rows})],
    {type:'application/json'}));
  link.download='Gatekeep_2.1_forecasts_'+new Date().toISOString().slice(0,10)+'.json';
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),10000);
}

// Isolate optional research failures from the desk and picker.
export class ContextComparison extends React.Component<Props,{failed:boolean}> {
  state={failed:false};
  static getDerivedStateFromError(){return {failed:true};}
  render(){return this.state.failed?<p role="alert">2.1 comparison unavailable. Official picks still use 2.0.</p>:<Panel {...this.props}/>;}
}

function Panel({date,games,projections}:Props) {
  const [rows,setRows]=useState<Entry[]>([]);
  const [problem,setProblem]=useState('');
  const [retry,setRetry]=useState(0);
  const [market,setMarket]=useState<NhlMarket>('sog');
  const [line,setLine]=useState(2.5);
  const [under,setUnder]=useState(false);
  const [band,setBand]=useState(70);
  const [query,setQuery]=useState('');
  const [tick,refresh]=useState(0);
  useEffect(()=>{
    const id=setInterval(()=>setRetry(v=>v+1),15*60*1000);
    return ()=>clearInterval(id);
  },[]);
  const live=useMemo(()=>collectPairs(date,games,projections),[date,games,projections,tick]);
  useEffect(()=>{
    const starts=live.map(r=>Date.parse(r.start));
    if (!starts.length) return;
    const id=setTimeout(()=>refresh(t=>t+1),Math.max(1,Math.min(...starts)-Date.now()+1));
    return ()=>clearTimeout(id);
  },[live]);
  useEffect(()=>{
    let alive=true;
    async function update(){
      const saved=await journal(live);
      if (!alive) return;
      setRows(saved);
      setProblem('');
      const ids=[...new Set(saved.filter(r=>!r.result && Date.parse(r.start)<=Date.now()).map(r=>r.gameId))];
      if (!ids.length) return;
      const boxes=await fetchNhlBoxes(ids);
      if (!alive) return;
      if (!boxes) {setProblem('NHL results unavailable. Ungraded forecasts remain pending.');return;}
      const results=saved.flatMap(r=>{
        const grade=!r.result && matchFinal(r,boxes[String(r.gameId)]);
        return grade?[grade]:[];
      });
      if (results.length) {
        const next=await journal([],results);
        if (alive) setRows(next);
      }
    }
    update().catch(()=>{if(alive)setProblem('Could not update the study. Check browser storage and refresh. New records may be missing.');});
    return ()=>{alive=false;};
  },[live,retry]);

  const today=date===getTodayIsoDate();
  const coverage=games.map(g=>{
    const saved=rows.filter(r=>r.date===date&&r.gameId===g.gameId);
    const current=projections.filter(p=>p.gameId===g.gameId);
    const active=current.filter(p=>p.availability==='ACTIVE');
    const eligible=live.filter(r=>r.gameId===g.gameId);
    const missing=eligible.filter(r=>!saved.some(e=>e.id===r.id)).length;
    const shots=saved.filter(r=>r.market==='sog').length;
    const pts=saved.filter(r=>r.market==='pts').length;
    const closed=!['PRE','FUT'].includes(g.state||'')||!(Date.parse(g.startTimeUtc)>Date.now());
    const status=closed||date<getTodayIsoDate()?saved.length?'Closed · see saved counts':'Closed · no record, cause unknown':
      !today?'Checks start on game day':!current.length?'No projections · check feeds':
      !active.length?'No confirmed skaters · check roster feed':
      !active.some(p=>p.inputsSource==='REAL'&&p.oppSource==='live')?'Check player inputs and team feed':
      !eligible.length?'No eligible pairs · check identity and timing':
      missing?missing+' eligible records awaiting save':
      eligible.length<2*active.length?'Partial · check inputs':'Current eligible rows saved';
    return {g,shots,pts,status,active:active.length,eligible:eligible.length};
  });
  const filtered=live.filter(r=>r.market===market && [r.name,r.team,r.opp].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  const [day,setDay]=useState('');
  const [search,setSearch]=useState('');
  const [scope,setScope]=useState('all');
  const sample=rows.filter(r=>r.revision===revision && r.market===market && (!day||r.date===day));
  const within=(v:number)=>{const n=under?1-v:v;return n>=(band-2.5)/100&&n<(band+2.5)/100};
  const records=sample.filter(r=>{
    const x=r.lines.find(l=>l.line===line);
    return x && [r.name,r.team,r.opp,r.gameId,r.playerId].join(' ').toLowerCase().includes(search.trim().toLowerCase())
      && (scope==='all'||(scope==='graded'&&r.result?.actual!=null)||(scope==='pending'&&!r.result)||(scope==='void'&&r.result?.actual===null)
       ||(scope==='band'&&r.result?.actual!=null&&(within(x.control)||within(x.candidate))));
  }).sort((a,b)=>b.captured.localeCompare(a.captured)||a.name.localeCompare(b.name));
  const advance=useMemo(()=>{
    const now=Date.now();
    if(date<getTodayIsoDate())return [];
    const seen=new Set<string>();
    return projections.flatMap(p=>{
      if(p.availability!=='UNKNOWN'||p.inputsSource!=='REAL'||p.oppSource!=='live'||!p.playerId||!p.name)return [];
      const g=games.find(g=>g.gameId===p.gameId);
      if(!g||!['PRE','FUT'].includes(g.state||'')||!(Date.parse(g.startTimeUtc)>now))return [];
      const id=g.gameId+'/'+p.playerId;
      if(seen.has(id))return [];
      seen.add(id);
      const f=compareMarket(p,market);
      const x=f?.lines.find(l=>l.line===line);
      return x?[{id,p,x,start:g.startTimeUtc}]:[];
    }).sort((a,b)=>a.p.name.localeCompare(b.p.name));
  },[date,games,projections,market,line,tick]);
  useEffect(()=>{
    if(!advance.length)return;
    const timer=setTimeout(()=>refresh(t=>t+1),Math.min(86400000,Math.max(1,Math.min(...advance.map(a=>Date.parse(a.start)))-Date.now()+1)));
    return ()=>clearTimeout(timer);
  },[advance]);
  const watch=advance.filter(({p})=>[p.name,p.team,p.opp].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  const value=(p:number)=>pct(under?1-p:p);
  return <section className="rounded-xl border border-cyan-900 bg-[#101923] p-3 text-xs text-slate-300">
    <details open>
      <summary className="cursor-pointer text-cyan-200 font-semibold">2.1 forecast comparison · {live.filter(r=>r.market==='sog').length} active skaters · Official picks use 2.0</summary>
      <details className="mt-2" open={coverage.some(c=>!c.shots||!c.pts)}>
        <summary className="cursor-pointer text-cyan-200">Forecast coverage · {date} · {coverage.filter(c=>c.shots&&c.pts).length}/{coverage.length} games with both markets started</summary>
        <p>Keep Gatekeep open with today's NHL date selected. Other app tabs can stay open. Sleep or browser suspension can interrupt collection. Counts are saved players per market, including pending grades.</p>
        {!games.length?<p>No schedule loaded. Check the date and Refresh Games.</p>:<div className="max-h-52 overflow-auto">
          <table className="w-full text-left tabular-nums"><thead className="sticky top-0 bg-slate-900"><tr>
            {['Game','Local start','Active now','SOG saved','PTS saved','Current status'].map(h=><th key={h}>{h}</th>)}
          </tr></thead><tbody>{coverage.map(({g,shots,pts,status,active})=>
            <tr key={g.gameId} className="border-t border-slate-800"><td>{g.awayTeam} @ {g.homeTeam}</td>
            <td>{new Date(g.startTimeUtc).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}</td>
            <td>{active||'—'}</td><td>{shots}</td><td>{pts}</td><td className={!shots||!pts?'text-amber-200':''}>{status}</td></tr>)}</tbody></table></div>}
        <p>Both markets started means at least one saved skater per market. Check counts for partial coverage. Closed games are never reconstructed.</p>
      </details>
      <p className="mt-3">2.1 drops the assumed starter in both markets. Shots also skip fixed power-play and high-danger adjustments. Points keep those factors and team goals allowed. Team shot suppression, even-strength usage, line chemistry and recent form stay in both.</p>
      <div className="my-3 flex flex-wrap gap-2">
        <select aria-label="Study market" className={control} value={market} onChange={e=>{setMarket(e.target.value as NhlMarket);setLine(e.target.value==='sog'?2.5:.5);}}>
          <option value="sog">Shots on goal</option><option value="pts">Points</option>
        </select>
        <select aria-label="Study side" className={control} value={under?'Under':'Over'} onChange={e=>setUnder(e.target.value==='Under')}><option>Over</option><option>Under</option></select>
        <select aria-label="Study line" className={control} value={line} onChange={e=>setLine(+e.target.value)}>{studyLines[market].map(l=><option key={l}>{l}</option>)}</select>
        <input aria-label="Study skater" className={control} placeholder="Search live + advance" value={query} onChange={e=>setQuery(e.target.value)}/>
      </div>
      <h4 className="font-semibold text-slate-100">Current pregame estimates · {date}</h4>
      <p className="my-2">Today only. Confirmed active skaters with REAL inputs and live opponent factors. No price required. Each version uses the same data.</p>
      {!filtered.length?<p>No matching skaters. Check the date, lineup confirmations and team feed.</p>:
      <div className="max-h-40 overflow-auto"><table className="w-full text-right tabular-nums">
        <thead className="sticky top-0 bg-[#101923]"><tr><th className="text-left">Player</th><th>2.0</th><th className="text-cyan-200">2.1</th><th>Mean 2.0 → 2.1</th></tr></thead>
        <tbody>{filtered.map(r=>{
          const x=r.lines.find(l=>l.line===line)!;
          return <tr key={r.id} className="border-t border-slate-800"><td className="text-left py-2">
            <details><summary className="cursor-pointer">{r.name} · {r.team} v {r.opp}</summary>
            <p>2.0 · {r.factors20?.map(a=>a.label).join(' · ')||'Neutral'}</p>
            <p>2.1 · {r.factors21.map(a=>a.label).join(' · ')||'Neutral'}</p></details></td>
            <td>{value(x.control)}</td><td className="text-cyan-200">{value(x.candidate)}</td><td>{r.mean20.toFixed(2)} → {r.mean21.toFixed(2)}</td></tr>;
        })}</tbody>
      </table></div>}
      {date>=getTodayIsoDate()&&<details className="mt-3 text-amber-200">
        <summary className="cursor-pointer font-semibold">Advance research · {watch.length} unconfirmed · {date}</summary>
        <p className="my-2">If dressed only · UNKNOWN availability. Injury coverage can be incomplete. Same market, side, line and search as above. No odds check. Excluded from study and official picks while unconfirmed.</p>
        <div className="max-h-48 overflow-auto"><table className="w-full text-left"><thead><tr><th>Player</th><th>Game</th><th>2.0</th><th>2.1</th></tr></thead>
        <tbody>{watch.map(({p,id,x})=><tr key={id}><td>{p.name}</td><td>{p.team} v {p.opp}</td><td>{value(x.control)}</td><td>{value(x.candidate)}</td></tr>)}</tbody></table></div>
      </details>}
      <div className="border-t border-slate-700 mt-4 pt-3 flex items-center gap-2 flex-wrap">
        <strong>Saved forecasts · {market==='sog'?'Shots':'Points'} {under?'under':'over'} {line}</strong>
        <select aria-label="Saved date" className={control} value={day} onChange={e=>setDay(e.target.value)}><option value="">All saved dates</option>{Array.from(new Set(rows.map(r=>r.date))).sort().reverse().map(d=><option key={d}>{d}</option>)}</select>
        <select aria-label="Probability band" className={control} value={band} onChange={e=>setBand(+e.target.value)}>
          {[50,55,60,65,70,75,80,85,90,95].map(x=><option key={x} value={x}>Near {x}%</option>)}
        </select>
      </div>
      <p className="my-2">{sample.length} first forecasts saved · {sample.filter(r=>!r.result).length} pending · {sample.filter(r=>r.result?.actual===null).length} void. Results use final NHL box scores. Missing or mismatched results stay pending.</p>
      <div className="grid sm:grid-cols-2 gap-2">{(['control','candidate'] as const).map(v=>{
        const all=score(sample,market,line,under,v);
        const part=score(sample,market,line,under,v,band);
        return <div className="p-3 rounded-lg bg-slate-950 space-y-1" key={v}>
          <strong className="text-cyan-200">{v==='control'?'2.0 · Official':'2.1 · Research'}</strong>
          <p>{part?'Near '+band+'% · predicted '+pct(part.mean)+' · hit '+pct(part.observed)+' ('+part.hits+'/'+part.n+', '+part.days+' dates)':'0 graded in this band. See overall results below.'}</p>
          <p>{all?'All '+all.n+' graded · predicted '+pct(all.mean)+' · hit '+pct(all.observed)+' ('+all.hits+'/'+all.n+') · Brier '+all.brier.toFixed(5)+' · log loss '+all.logLoss.toFixed(5):'Waiting for graded games.'}</p>
        </div>;
      })}</div>
      <p className="my-2">Band from {band-2.5}% to below {band+2.5}%. Each version can place different players in this band. Lower Brier and log loss are better. Small samples can mislead.</p>
      <details className="mb-3">
        <summary className="cursor-pointer font-semibold text-cyan-200">View forecast log · {sample.length} records · shots and points saved separately</summary>
        <div className="my-2 flex gap-2 flex-wrap">
          <input aria-label="Search log" className={control} placeholder="Player, ID or team" value={search} onChange={e=>setSearch(e.target.value)}/>
          <select aria-label="Log filter" className={control} value={scope} onChange={e=>setScope(e.target.value)}>
            <option value="all">All records</option><option value="graded">Graded</option><option value="pending">Pending</option><option value="void">Void</option><option value="band">Graded near {band}% in either model</option>
          </select>
        </div>
        <p>{records.length} shown · Log filters leave scores unchanged. * In selected band. Expand a name for inputs and local times.</p>
        <div className="max-h-72 overflow-auto"><table className="w-full text-left tabular-nums">
        <thead className="sticky top-0 bg-slate-900"><tr>{['Date','Player / game','2.0','2.1','Actual','Outcome'].map(h=><th key={h}>{h}</th>)}</tr></thead>
        <tbody>{records.map(r=>{
          const x=r.lines.find(l=>l.line===line)!;
          const a=r.result?.actual;
          return <tr key={r.id} className="border-t border-slate-800 align-top"><td>{r.date}</td>
          <td className="py-1"><details><summary className="cursor-pointer">{r.name} · {r.team} v {r.opp}</summary>
          <p>Player {r.playerId} · Game {r.gameId} · {r.revision}</p>
          <p>Saved {new Date(r.captured).toLocaleString()} · Start {new Date(r.start).toLocaleString()} · Graded {r.result?new Date(r.result.recorded).toLocaleString():'—'}</p>
          <p>{r.availability} · {r.inputs} · Opponent {r.oppSource} × {r.opponent.toFixed(3)} · Base {r.baseMean.toFixed(2)} · r {r.r}</p>
          <p>2.0 mean {r.mean20.toFixed(2)} · {r.factors20?.map(f=>f.label).join(' · ')||'Neutral'}</p>
          <p>2.1 mean {r.mean21.toFixed(2)} · {r.factors21.map(f=>f.label).join(' · ')||'Neutral'}</p>
          </details></td><td>{value(x.control)}{within(x.control)?'*':''}</td><td>{value(x.candidate)}{within(x.candidate)?'*':''}</td>
          <td>{a??'—'}</td><td>{a===undefined?'Pending':a===null?'Void':(under?a<line:a>line)?'Hit':'Miss'}</td></tr>;
        })}</tbody></table></div>
      </details>
      <p>First eligible pregame estimates save in this browser while Gatekeep runs with today's NHL date selected. Open this panel to update grades. This separate study covers player forecasts, including unpriced lines. It does not grade bets. Export before clearing site data or moving accounts.</p>
      <div className="mt-2 flex gap-2">
        <button type="button" className={control} onClick={()=>setRetry(v=>v+1)}>Check finals</button>
        <button type="button" className={control+' disabled:opacity-50'} disabled={!rows.length} onClick={()=>download(rows)}>Export 2.1 study</button>
      </div>
    </details>
    {problem&&<p role="alert" className="text-amber-300 mt-2">{problem}</p>}
  </section>;
}
