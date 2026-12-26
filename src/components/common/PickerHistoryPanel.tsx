import React, { useState, useMemo, useEffect } from 'react';
import {
  Crown,
  Flame,
  ShieldCheck,
  AlertCircle,
  CheckCircle2,
  XCircle,
  Clock,
  HelpCircle,
  Download,
  FileSpreadsheet,
  RefreshCw,
  Upload,
  FileText,
  Trash2,
  X
} from 'lucide-react';
import {
  getPickerPerformance, getPickerImportAudit,
  getPickerPlaysForInspection,
  getSeededGameByGameRollups,
  downloadPickerExport,
  exportPickerFullDatasetCsv,
  exportPickerGameByGameCsv,
  normalizeMarketKey,
  sweepPendingPickerGrades,
  getLastSweepMeta,
  countPendingPickerPlays,
  LastSweepMeta,
  InspectedPickerPlay,
  loadPickerSeedClient
} from '../../lib/picker_grading';
import { listUserPickerSnapshots, type SavedPickerSnapshot } from '../../lib/picker_contracts';
import {
  PICKER_CSV_IMPORT_KEY, scoreNhl,
  parsePickerCsv,
  savePickerCsvImport,
  clearPickerCsvImport
} from '../../lib/selector_history';
import { fmtAmerican } from '../../lib/odds';
import { getTodayIsoDate } from '../../lib/dates';

interface Props {
  sport: 'nhl' | 'nba';
  sportLabel: string;
}

export const PickerHistoryPanel: React.FC<Props> = ({ sport, sportLabel }) => {
  const [scope, setScope] = useState<'all' | '7d' | 'today'>('all');
  const [marketFilter, setMarketFilter] = useState<string>('all');
  const [bucketFilter, setBucketFilter] = useState<'all' | 'edge' | 'safe' | 'avoid'>('all');
  const [resultFilter, setResultFilter] = useState<'all' | 'HIT' | 'MISS' | 'PUSH' | 'VOID' | 'PENDING'>('all');
  const [potdOnly, setPotdOnly] = useState<boolean>(false);
  const [viewMode, setViewMode] = useState<'plays' | 'gbg'>('plays');
  const [selectedSnapshotId, setSelectedSnapshotId] = useState<string>('all');
  const [refreshNonce, setRefreshNonce] = useState<number>(0);
  const [sweepBusy, setSweepBusy] = useState<boolean>(false);
  const [lastSweep, setLastSweep] = useState<LastSweepMeta | null>(() => getLastSweepMeta());

  const [source,setSource]=useState<false|'imported'>('imported');
  const audit=getPickerImportAudit();
  const [breakdown,groupBy]=useState('Forecast');
  // Paste CSV Modal state
  const [showPasteModal, setShowPasteModal] = useState<boolean>(false);
  const [pasteText, setPasteText] = useState<string>('');
  const [pasteError, setPasteError] = useState<string>('');
  const [pasteSuccess, setPasteSuccess] = useState<string>('');
  const [isApplying, setIsApplying] = useState<boolean>(false);

  const todayIso = useMemo(() => getTodayIsoDate(), []);

  // Hydrate in-memory seed and custom CSV import on mount
  useEffect(() => {
    loadPickerSeedClient();
  }, []);

  useEffect(() => {
    const onGraded = () => {
      setRefreshNonce(n => n + 1);
      setLastSweep(getLastSweepMeta());
    };
    window.addEventListener('gatekeep_picker_graded', onGraded);
    window.addEventListener('gatekeep_odds_imported', onGraded);
    window.addEventListener('gatekeep_picker_csv_updated', onGraded);
    return () => {
      window.removeEventListener('gatekeep_picker_graded', onGraded);
      window.removeEventListener('gatekeep_odds_imported', onGraded);
      window.removeEventListener('gatekeep_picker_csv_updated', onGraded);
    };
  }, []);

  const allPlaysForMarkets = useMemo(() => {
    return getPickerPlaysForInspection(sport, scope, todayIso, 'all', 'all', 'all', false, undefined, source);
  }, [sport, scope, todayIso, source, refreshNonce]);

  const availableMarkets = useMemo(() => {
    const map = new Map<string, { key: string; label: string; count: number }>();
    for (const p of allPlaysForMarkets) {
      const k = normalizeMarketKey(p.market);
      const label = p.marketLabel || (k === 'shots' ? 'Shots' : k === 'points' ? 'Points' : k.toUpperCase());
      const cur = map.get(k);
      if (cur) cur.count++;
      else map.set(k, { key: k, label, count: 1 });
    }
    return Array.from(map.values());
  }, [allPlaysForMarkets]);

  const perf = useMemo(() => {
    return getPickerPerformance(sport, scope, todayIso, marketFilter, source);
  }, [sport, scope, todayIso, marketFilter, source, refreshNonce]);

  const userSnapshots = useMemo(() => listUserPickerSnapshots(sport), [sport, refreshNonce]);

  const plays = useMemo(() => {
    return getPickerPlaysForInspection(
      sport,
      scope,
      todayIso,
      bucketFilter,
      resultFilter,
      marketFilter,
      potdOnly,
      selectedSnapshotId === 'all' ? undefined : selectedSnapshotId,
      source
    );
  }, [sport, scope, todayIso, bucketFilter, resultFilter, marketFilter, potdOnly, selectedSnapshotId, source, refreshNonce]);

  const conflicts = useMemo(() => plays.filter(p => p.conflictFlag), [plays]);

  const rollups = useMemo(() => {
    return getSeededGameByGameRollups(sport);
  }, [sport, refreshNonce]);

  const liveStillPendingAll = useMemo(() => {
    return countPendingPickerPlays(undefined, todayIso);
  }, [todayIso, refreshNonce]);

  const handleForceSweep = async () => {
    setSweepBusy(true);
    try {
      await sweepPendingPickerGrades({ force: true, manual: true });
      setLastSweep(getLastSweepMeta());
      setRefreshNonce(n => n + 1);
    } finally {
      setSweepBusy(false);
    }
  };

  const handleOpenPasteModal = () => {
    try {
      const existing = localStorage.getItem(PICKER_CSV_IMPORT_KEY) || '';
      setPasteText(existing);
    } catch {
      setPasteText('');
    }
    setPasteError('');
    setPasteSuccess('');
    setShowPasteModal(true);
  };

  const handleApplyCsv = async () => {
    setPasteError('');
    setPasteSuccess('');
    if (!pasteText.trim()) {
      setPasteError('Please paste CSV rows before applying.');
      return;
    }
    setIsApplying(true);
    try {
      const parsed = parsePickerCsv(pasteText);
      if (parsed.length === 0) {
        setPasteError('Could not parse any valid rows. Please check headers and data columns.');
        return;
      }
      savePickerCsvImport(pasteText);
      await loadPickerSeedClient({ force: true });
      setPasteSuccess(`Successfully loaded ${parsed.length} row(s) directly into memory! Ledger & POTD stats updated.`);
      setRefreshNonce(n => n + 1);
    } catch (err: any) {
      setPasteError(err?.message || 'Failed to apply CSV import.');
    } finally {
      setIsApplying(false);
    }
  };

  const handleClearCsv = async () => {
    setIsApplying(true);
    try {
      clearPickerCsvImport();
      setPasteText('');
      setPasteError('');
      await loadPickerSeedClient({ force: true });
      setPasteSuccess('Custom CSV cleared. Restored public/data/gatekeep_picker_seed_full_clean.csv seed.');
      setRefreshNonce(n => n + 1);
    } finally {
      setIsApplying(false);
    }
  };

  return (
    <div className="bg-[#121824] p-5 rounded-2xl border border-[#222d3e] space-y-4 font-mono">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#222d3e] pb-3">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <Crown className="w-4 h-4 text-amber-400" />
            <h2 className="text-base font-bold uppercase tracking-wide text-white">
              {sportLabel} Picker Ledger &amp; Seeded History
            </h2>
            <span className="px-2 py-0.5 rounded bg-amber-950/70 text-amber-300 border border-amber-600/60 text-[10px] font-bold">
              Exclusive Edge &gt; Safe &gt; Avoid · POTD Tracked
            </span>
          </div>
          <p className="text-xs text-[#8b97ac] mt-0.5 font-sans">
            Historical decided picker plays and daily slate snapshots (multi-market, self-graded, idempotent).
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-1 bg-[#0b0f14] p-0.5 rounded-lg border border-[#222d3e] text-[11px]">
            <button
              onClick={() => setScope('all')}
              className={`px-2.5 py-1 rounded transition cursor-pointer ${scope === 'all' ? 'bg-cyan-500 text-slate-950 font-bold' : 'text-[#8b97ac] hover:text-white'}`}
            >
              All History
            </button>
            <button
              onClick={() => setScope('7d')}
              className={`px-2.5 py-1 rounded transition cursor-pointer ${scope === '7d' ? 'bg-cyan-500 text-slate-950 font-bold' : 'text-[#8b97ac] hover:text-white'}`}
            >
              Last 7 Days
            </button>
            <button
              onClick={() => setScope('today')}
              className={`px-2.5 py-1 rounded transition cursor-pointer ${scope === 'today' ? 'bg-cyan-500 text-slate-950 font-bold' : 'text-[#8b97ac] hover:text-white'}`}
            >
              Today
            </button>
          </div>

          <button
            onClick={handleForceSweep}
            disabled={sweepBusy}
            className="px-2.5 py-1 rounded-lg bg-emerald-950 hover:bg-emerald-900 border border-emerald-500 text-emerald-300 text-[11px] font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            title="Force full pending sweep across all historical dates (refresh=1)"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${sweepBusy ? 'animate-spin' : ''}`} />
            <span>{sweepBusy ? 'Sweeping…' : 'Grade all pending (force)'}</span>
          </button>
          <button
            onClick={() => {
              const csv = exportPickerGameByGameCsv(sport, scope, todayIso);
              downloadPickerExport(`gatekeep_${sport}_picker_gbg_${scope}_${todayIso}.csv`, csv);
            }}
            className="px-2.5 py-1 rounded-lg bg-[#182232] hover:bg-[#202d42] border border-[#222d3e] text-[#8b97ac] hover:text-white text-[11px] flex items-center gap-1 cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400" />
            <span>Game-by-Game CSV</span>
          </button>
          <button
            onClick={() => {
              const csv = exportPickerFullDatasetCsv(sport, scope, todayIso);
              downloadPickerExport(`gatekeep_${sport}_picker_full_${scope}_${todayIso}.csv`, csv);
            }}
            className="px-2.5 py-1 rounded-lg bg-[#182232] hover:bg-[#202d42] border border-[#222d3e] text-[#8b97ac] hover:text-white text-[11px] flex items-center gap-1 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-cyan-400" />
            <span>Full CSV</span>
          </button>
          <button
            onClick={handleOpenPasteModal}
            className="px-2.5 py-1 rounded-lg bg-sky-950/70 hover:bg-sky-900 border border-sky-500/80 text-sky-300 text-[11px] font-bold flex items-center gap-1.5 cursor-pointer"
            title="Paste custom CSV rows or export directly into memory and localStorage"
          >
            <Upload className="w-3.5 h-3.5 text-sky-400" />
            <span>Paste CSV</span>
          </button>
        </div>
      </div>

      <section className="text-xs text-slate-300 space-y-2">
        <label>Picker history · <select className="bg-slate-900 text-cyan-200 p-2" value={source||'daily'} onChange={e=>{
          setSource(e.target.value==='daily'?false:'imported');setMarketFilter('all');setSelectedSnapshotId('all');setViewMode('plays');
        }}><option value="imported">Imported history (bundled + custom)</option><option value="daily">Original daily cards</option></select></label>
        {source&&<p>All import files · {audit.input} rows read · {audit.duplicates} repeats ignored · {audit.conflicts.length} conflicting versions excluded</p>}
        {source&&audit.conflicts.length>0&&<details><summary>Review excluded rows</summary><pre className="overflow-auto max-h-56">{JSON.stringify(audit.conflicts,null,2)}</pre></details>}
        <p>Summary uses source, period and market. Snapshot, bucket and result filters apply to individual rows only. Game-by-game rollups are a separate archive. Existing header exports use their own scope.</p>
        {viewMode==='plays'&&<button className="text-cyan-300" disabled={!plays.length} onClick={()=>{
          const data=plays.map(p=>({...p,historySource:source|| (selectedSnapshotId==='all'?'daily':'snapshot')} as Record<string,unknown>));
          const keys=Array.from(new Set(data.flatMap(p=>Object.keys(p))));
          const cell=(v:unknown)=>{const x=v==null?'':typeof v==='object'?JSON.stringify(v):String(v);
            return '"'+(typeof v==='string'&&/^\s*[=+@-]/.test(x)&&!Number.isFinite(Number(x))?"'":"")+x.replace(/"/g,'""')+'"';};
          downloadPickerExport('picker_'+sport+'_'+(source||'original')+'_'+todayIso+'.csv',[keys.join(','),...data.map(p=>keys.map(k=>cell(p[k])).join(','))].join('\r\n'));
        }}>Download filtered CSV ({plays.length})</button>}
      </section>
      {sport==='nhl'&&viewMode==='plays'&&(()=>{
        const sample=plays.filter(p=>!p.conflictFlag);
        const stats=scoreNhl(sample);
        const fmt=(v:number|null,pct=false)=>v==null?'—':pct?(100*v).toFixed(2)+'%':v.toFixed(4);
        const bins=new Map<string,typeof plays>();
        for(const p of sample){
          const k=breakdown==='Market'?p.market:breakdown==='Side'?p.side:breakdown==='Date'?p.date:breakdown==='Line'?p.market+' '+p.line:
            breakdown==='Price'?p.odds==null?'Unknown':p.odds<-175?'Below -175':p.odds<-130?'-175 to -131':p.odds<0?'-130 to -100':'Plus odds':
            breakdown==='Pool'?p.isEdge?'EDGE':p.isSafe?'SAFE':p.isAvoid?'AVOID':'Other':
            p.prob==null?'Unknown':Math.min(95,Math.floor(p.prob*20)*5)+'–'+Math.min(100,Math.floor(p.prob*20)*5+5)+'%';
          if(!bins.has(k))bins.set(k,[]);bins.get(k)!.push(p);
        }
        return <details className="rounded-xl bg-slate-900 p-3 text-xs text-slate-300">
          <summary className="cursor-pointer text-cyan-200">NHL calibration · {stats.n} forecasts · Brier {fmt(stats.brier)} · paper ROI {fmt(stats.roi,true)}</summary>
          <p className="py-2">Current filtered rows · {plays.length-sample.length} flagged conflicts excluded · {stats.decided} decisions · {stats.priced} priced. Hit rate and scores use half-line decisions with forecasts. ROI uses one unit per priced decision. Excludes pending, push and void results. Clear result filters before evaluating.</p>
          <label>Group by <select className="bg-slate-800 p-1" value={breakdown} onChange={e=>groupBy(e.target.value)}>{['Forecast','Market','Side','Line','Price','Pool','Date'].map(x=><option key={x}>{x}</option>)}</select></label>
          <div className="overflow-auto max-h-72"><table className="w-full text-left whitespace-nowrap"><thead><tr>{['Group','Scored','Observed','Forecast','Brier','Log loss','Priced','Paper ROI'].map(h=><th className="p-2" key={h}>{h}</th>)}</tr></thead>
          <tbody>{[['Overall',sample] as const,...Array.from(bins).sort(([a],[b])=>a.localeCompare(b,undefined,{numeric:true}))].map(([k,v])=>{
            const a=scoreNhl(v);return <tr key={k}>{[k,a.n,fmt(a.hit,true),fmt(a.mean,true),fmt(a.brier),fmt(a.loss),a.priced,fmt(a.roi,true)].map((x,i)=><td className="p-2" key={i}>{x}</td>)}</tr>
          })}</tbody></table></div>
          <p>Log loss clips · {stats.clips}. Lower scores are better. Matched BET99 pairs · {stats.pairs}. {stats.pairs?'Brier scores · model '+fmt(stats.model)+' · no-vig market '+fmt(stats.book)+' · 50/50 blend '+fmt(stats.blend):'No eligible paired quotes. Single-price imports cannot establish a no-vig benchmark.'}</p>
          <p>Descriptive research only. Filtered and overlapping samples can bias results. No live settings change.</p>
        </details>
      })()}
      {source && sport === 'nhl' && scope === 'all' && (
        <p className="text-xs text-amber-300">November NHL sample · 13 disputed shot counts affect 3 outcomes. 42 contracts repeat across Nov 8 and 9. Original grades are preserved. Check Review in Full CSV before calculating returns.</p>
      )}
      {/* Honest Sweep Status & Per-Date Diagnostics */}
      {(lastSweep || liveStillPendingAll > 0) && (
        <div className="bg-[#0b0f14] px-3 py-2 rounded-xl border border-[#222d3e] text-[11px] space-y-1">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[#8b97ac]">
            <div>
              {lastSweep ? (
                <>
                  Last sweep: <span className="text-cyan-300 font-bold">{new Date(lastSweep.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                  {' · '}graded <span className="text-emerald-300 font-bold">{lastSweep.totalGraded}</span>
                  {' · '}still pending <span className={`font-bold ${liveStillPendingAll > 0 ? 'text-amber-300' : 'text-emerald-300'}`}>{liveStillPendingAll}</span>
                  {' · '}dates: [{(lastSweep.dates || []).slice(0, 6).join(', ')}{(lastSweep.dates?.length || 0) > 6 ? `, +${lastSweep.dates.length - 6}` : ''}]
                  {lastSweep.dateSkewCopies > 0 && (
                    <span className="text-sky-300"> · dupe backfill {lastSweep.dateSkewCopies}</span>
                  )}
                </>
              ) : (
                <>
                  Pending backlog: <span className="text-amber-300 font-bold">{liveStillPendingAll}</span> undecided play(s) awaiting sweep
                </>
              )}
            </div>
            {liveStillPendingAll === 0 && lastSweep && (
              <span className="text-emerald-400 font-bold">all settled</span>
            )}
          </div>
          {lastSweep?.perDate && lastSweep.perDate.some(d => d.sport === sport && (d.stillPending > 0 || d.graded > 0 || d.voided > 0 || d.dateSkewCopies > 0)) && (
            <div className="flex flex-wrap gap-2 text-[10px] text-[#6b798e]">
              {lastSweep.perDate
                .filter(d => d.sport === sport && (d.stillPending > 0 || d.graded > 0 || d.voided > 0 || d.dateSkewCopies > 0))
                .slice(0, 6)
                .map(d => (
                  <span key={`${d.sport}_${d.date}`} className="px-1.5 py-0.5 rounded bg-[#121824] border border-[#1d2738]">
                    {d.date}: sched {d.scheduleGames} · boxes {d.finalBoxes} · graded {d.graded} · void {d.voided} · pending {d.stillPending}
                    {d.dateSkewCopies > 0 ? ` · skew-copy ${d.dateSkewCopies}` : ''}
                  </span>
                ))}
            </div>
          )}
        </div>
      )}

      {/* Contract Conflict Warning Banner */}
      <div className="text-xs font-mono text-slate-300" data-testid="history-02b">
        Filtered records · {plays.length} total · {plays.filter(p=>p.result==='HIT'||p.result==='MISS').length} decided · {plays.filter(p=>p.result===null).length} pending · {plays.filter(p=>p.result==='PUSH').length} push · {plays.filter(p=>p.result==='VOID').length} void
        <div>Imported pending rows stay as recorded. Live grading uses separate verified records.</div>
      </div>
      {conflicts.length > 0 && (
        <div className="p-3 rounded-xl bg-amber-950/80 border border-amber-500/80 text-amber-200 text-xs flex items-center justify-between font-mono animate-fadeIn gap-3">
          <div className="flex items-center gap-2 flex-wrap">
            <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
            <span>
              <strong>⚠️ Contract Outcome Conflict ({conflicts.length} play{conflicts.length === 1 ? '' : 's'}):</strong> The supplied stat differs from the recorded result. Review the original record. Totals retain the recorded outcome.
            </span>
          </div>
        </div>
      )}

      {/* Exclusive Bucket + POTD KPI Row */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
        <div
          onClick={() => setBucketFilter(b => (b === 'edge' ? 'all' : 'edge'))}
          className={`p-3 rounded-xl border cursor-pointer transition ${
            bucketFilter === 'edge' ? 'bg-emerald-950/60 border-emerald-500' : 'bg-[#0f1520] border-[#222d3e] hover:border-emerald-500/60'
          }`}
        >
          <div className="text-[10px] uppercase text-emerald-400 font-bold flex items-center gap-1">
            <Flame className="w-3 h-3" /> Edge Bucket
          </div>
          <div className="text-xl font-bold text-white mt-0.5">
            {perf.edge.hitRate !== null ? `${perf.edge.hitRate.toFixed(1)}%` : '—'}
          </div>
          <div className="text-[10px] text-[#8b97ac]">
            {perf.edge.hits}W - {perf.edge.misses}L ({perf.edge.decided} decided)
          </div>
        </div>

        <div
          onClick={() => setBucketFilter(b => (b === 'safe' ? 'all' : 'safe'))}
          className={`p-3 rounded-xl border cursor-pointer transition ${
            bucketFilter === 'safe' ? 'bg-cyan-950/60 border-cyan-500' : 'bg-[#0f1520] border-[#222d3e] hover:border-cyan-500/60'
          }`}
        >
          <div className="text-[10px] uppercase text-cyan-400 font-bold flex items-center gap-1">
            <ShieldCheck className="w-3 h-3" /> Safe Bucket
          </div>
          <div className="text-xl font-bold text-white mt-0.5">
            {perf.safe.hitRate !== null ? `${perf.safe.hitRate.toFixed(1)}%` : '—'}
          </div>
          <div className="text-[10px] text-[#8b97ac]">
            {perf.safe.hits}W - {perf.safe.misses}L ({perf.safe.decided} decided)
          </div>
        </div>

        <div
          onClick={() => setBucketFilter(b => (b === 'avoid' ? 'all' : 'avoid'))}
          className={`p-3 rounded-xl border cursor-pointer transition ${
            bucketFilter === 'avoid' ? 'bg-rose-950/60 border-rose-500' : 'bg-[#0f1520] border-[#222d3e] hover:border-rose-500/60'
          }`}
        >
          <div className="text-[10px] uppercase text-rose-400 font-bold flex items-center gap-1">
            <AlertCircle className="w-3 h-3" /> Avoid Bucket
          </div>
          <div className="text-xl font-bold text-[#8b97ac] mt-0.5">
            {perf.avoid.hitRate !== null ? `${perf.avoid.hitRate.toFixed(1)}%` : '—'}
          </div>
          <div className="text-[10px] text-[#8b97ac]">
            {perf.avoid.hits}W - {perf.avoid.misses}L ({perf.avoid.decided} decided)
          </div>
        </div>

        <div
          onClick={() => setPotdOnly(v => !v)}
          className={`p-3 rounded-xl border cursor-pointer transition ${
            potdOnly ? 'bg-amber-950/60 border-amber-400' : 'bg-[#0f1520] border-[#222d3e] hover:border-amber-400/60'
          }`}
        >
          <div className="text-[10px] uppercase text-amber-300 font-bold flex items-center gap-1">
            <Crown className="w-3 h-3 text-amber-400" /> POTD Record
          </div>
          <div className="text-xl font-bold text-amber-300 mt-0.5">
            {perf.potd && perf.potd.hitRate !== null ? `${perf.potd.hitRate.toFixed(1)}%` : '—'}
          </div>
          <div className="text-[10px] text-[#8b97ac]">
            {perf.potd ? `${perf.potd.hits}W - ${perf.potd.misses}L (${perf.potd.decided} decided)` : '0 decided'}
          </div>
        </div>
      </div>

      {/* Filters Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-[#0b0f14] p-2.5 rounded-xl border border-[#222d3e] text-xs">
        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            onClick={() => setViewMode('plays')}
            className={`px-2.5 py-1 rounded-lg transition cursor-pointer ${viewMode === 'plays' ? 'bg-cyan-500 text-slate-950 font-bold' : 'bg-[#182232] text-[#8b97ac] hover:text-white'}`}
          >
            Play-by-Play ({plays.length})
          </button>
          <button
            onClick={() => setViewMode('gbg')}
            className={`px-2.5 py-1 rounded-lg transition cursor-pointer ${viewMode === 'gbg' ? 'bg-cyan-500 text-slate-950 font-bold' : 'bg-[#182232] text-[#8b97ac] hover:text-white'}`}
          >
            Game Rollups ({rollups.length})
          </button>

          {availableMarkets.length > 0 && viewMode === 'plays' && (
            <div className="flex items-center gap-1 ml-2 flex-wrap">
              <span className="text-[10px] text-[#556277] uppercase font-bold">Mkt:</span>
              <button
                onClick={() => setMarketFilter('all')}
                className={`px-2 py-0.5 rounded text-[11px] cursor-pointer ${marketFilter === 'all' ? 'bg-sky-500 text-slate-950 font-bold' : 'bg-[#182232] text-[#8b97ac] hover:text-white'}`}
              >
                All ({allPlaysForMarkets.length})
              </button>
              {availableMarkets.map(m => (
                <button
                  key={m.key}
                  onClick={() => setMarketFilter(m.key)}
                  className={`px-2 py-0.5 rounded text-[11px] cursor-pointer ${marketFilter === m.key ? 'bg-sky-500 text-slate-950 font-bold' : 'bg-[#182232] text-[#8b97ac] hover:text-white'}`}
                >
                  {m.label} ({m.count})
                </button>
              ))}
            </div>
          )}
        </div>

        {viewMode === 'plays' && (
          <div className="flex items-center gap-2 flex-wrap">
            {!source && userSnapshots.length > 0 && (
              <select
                value={selectedSnapshotId}
                onChange={e => setSelectedSnapshotId(e.target.value)}
                className="bg-[#182232] text-cyan-300 font-mono text-[11px] border border-[#222d3e] rounded-lg px-2 py-1 outline-none cursor-pointer"
              >
                <option value="all">Original daily cards</option>
                {userSnapshots.map(s => (
                  <option key={s.snapshotId} value={s.snapshotId}>
                    {s.slateDate} {s.bucket.toUpperCase()}{s.view === 'focused' ? ' Focused' : ''} ({s.lockTimeFormatted || s.snapshotId.slice(-6)})
                  </option>
                ))}
              </select>
            )}
            <select
              value={bucketFilter}
              onChange={e => setBucketFilter(e.target.value as any)}
              className="bg-[#182232] text-white text-[11px] border border-[#222d3e] rounded-lg px-2 py-1 outline-none cursor-pointer"
            >
              <option value="all">All Buckets</option>
              <option value="edge">Edge Only</option>
              <option value="safe">Safe Only</option>
              <option value="avoid">Avoid Only</option>
            </select>
            <select
              value={resultFilter}
              onChange={e => setResultFilter(e.target.value as any)}
              className="bg-[#182232] text-white text-[11px] border border-[#222d3e] rounded-lg px-2 py-1 outline-none cursor-pointer"
            >
              <option value="all">All Results</option>
              <option value="HIT">WON</option>
              <option value="MISS">LOST</option>
              <option value="VOID">VOID</option>
              <option value="PENDING">PENDING</option>
            </select>
            <button
              onClick={() => setPotdOnly(v => !v)}
              className={`px-2.5 py-1 text-[11px] rounded-lg border flex items-center gap-1 transition cursor-pointer ${
                potdOnly ? 'bg-amber-400 text-slate-950 border-amber-300 font-bold' : 'bg-[#182232] text-amber-300 border-[#222d3e]'
              }`}
            >
              <Crown className="w-3 h-3" /> POTD Only
            </button>
          </div>
        )}
      </div>

      {/* Table / Rows */}
      {viewMode === 'gbg' ? (
        <div className="max-h-96 overflow-y-auto space-y-1.5 pr-1 text-xs">
          {rollups.length === 0 ? (
            <div className="p-6 text-center text-[#556277] bg-[#0b0f14] rounded-xl border border-[#222d3e]">
              No game-by-game rollups seeded yet.
            </div>
          ) : rollups.map((g, idx) => (
            <div key={`${g.date}_${g.matchup}_${idx}`} className="p-2.5 rounded-xl bg-[#0b0f14] border border-[#222d3e] flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#182232] text-cyan-300 border border-[#222d3e]">{g.date}</span>
                <span className="font-bold text-white">{g.matchup}</span>
                <span className="text-[10px] text-[#8b97ac]">{g.totalPlays} plays · Edge {g.edgePlays} · Safe {g.safePlays}</span>
              </div>
              <div className="flex items-center gap-3">
                <span className="text-white">{g.hits}W - {g.misses}L</span>
                <span className={`font-bold ${(g.winRatePct ?? 0) >= 55 ? 'text-emerald-400' : 'text-amber-300'}`}>
                  {g.winRatePct !== null ? `${g.winRatePct.toFixed(1)}%` : '—'}
                </span>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="max-h-96 overflow-y-auto space-y-1.5 pr-1 text-xs">
          {plays.length === 0 ? (
            <div className="p-6 text-center text-[#556277] bg-[#0b0f14] rounded-xl border border-[#222d3e]">
              No picker plays match the active filters.
            </div>
          ) : plays.slice(0, 150).map((p: InspectedPickerPlay, idx) => {
            const sideStr = p.side.toUpperCase();
            return (
              <div
                key={`${p.date}_${p.id}_${idx}`}
                className={`p-2.5 rounded-xl flex items-center justify-between gap-2 flex-wrap ${
                  p.isPotd ? 'bg-amber-950/20 border border-amber-500/70' : 'bg-[#0b0f14] border border-[#222d3e]'
                }`}
              >
                <div className="flex items-center gap-2 flex-wrap min-w-0">
                  <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#182232] text-cyan-300 border border-[#222d3e]">{p.date}</span>
                  {p.isPotd && (
                    <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-400 text-slate-950 inline-flex items-center gap-1">
                      <Crown className="w-3 h-3 fill-current" /> POTD
                    </span>
                  )}
                  <span className="font-bold text-white truncate">{p.player}</span>
                  <span className="text-[10px] text-[#8b97ac]">{p.matchup || `${p.team} vs ${p.opp}`}</span>
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#182232] text-sky-300">{p.marketLabel || p.market}</span>
                  {p.isEdge && <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-emerald-950 text-emerald-300 border border-emerald-700">EDGE</span>}
                  {!p.isEdge && p.isSafe && <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-cyan-950 text-cyan-300 border border-cyan-700">SAFE</span>}
                  {p.reportingBucket==='UNCLASSIFIED' && <span className="text-amber-300 text-xs">UNCLASSIFIED</span>}
                  {p.originalBucket?.trim().toUpperCase()==='EDGE+SAFE' && <span className="text-slate-300 text-xs">Legacy EDGE+SAFE</span>}
                  {p.isAvoid && <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-rose-950 text-rose-300 border border-rose-700">AVOID</span>}
                  {(p.formL5Pct != null || p.formL10Pct != null) && (
                    <span
                      className="px-1.5 py-0.5 rounded text-[9px] bg-[#182232] text-slate-300 border border-[#222d3e]"
                      title="Pre-game AT-LOCK form snapshot"
                    >
                      Lock {p.formL5Pct != null ? `L5 ${Math.round(p.formL5Pct)}%` : 'L5 —'} / {p.formL10Pct != null ? `L10 ${Math.round(p.formL10Pct)}%` : 'L10 —'}
                    </span>
                  )}
                  {p.conflictFlag && (
                    <span
                      className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-amber-950 text-amber-300 border border-amber-500 inline-flex items-center gap-1"
                      title={p.conflictReason}
                    >
                      <AlertCircle className="w-3 h-3 text-amber-400" /> Conflict Flagged
                    </span>
                  )}
                  {p.conflictFlag && <span className="text-xs text-amber-200">{p.conflictReason}</span>}
                </div>

                <div className="flex items-center gap-2.5 shrink-0 flex-wrap justify-end">
                  <span className={`px-2 py-0.5 rounded font-bold text-[11px] ${sideStr === 'OVER' ? 'text-emerald-400 bg-emerald-950/60 border border-emerald-700/50' : 'text-orange-400 bg-orange-950/60 border border-orange-700/50'}`}>
                    {sideStr} {p.line}
                  </span>
                  <span className="text-white font-bold min-w-[40px] text-right">{p.odds != null ? fmtAmerican(p.odds) : '—'}</span>
                  <span className="text-[#8b97ac] min-w-[42px] text-right">{(p.prob * 100).toFixed(1)}%</span>
                  {p.breakEvenProb != null && (
                    <span className="text-[#8b97ac] min-w-[42px] text-right text-[10px]" title="Break-even probability (1/d)">
                      BE {(p.breakEvenProb * 100).toFixed(1)}%
                    </span>
                  )}
                  <span className={`min-w-[50px] text-right ${p.edge >= 0 ? 'text-emerald-400' : 'text-[#8b97ac]'}`}>
                    {p.edge >= 0 ? `+${p.edge.toFixed(1)}pp` : `${p.edge.toFixed(1)}pp`}
                  </span>
                  {p.unitProfit != null && (
                    <span
                      className={`min-w-[44px] text-right font-mono text-[10.5px] font-bold ${
                        p.unitProfit > 0 ? 'text-emerald-400' : p.unitProfit < 0 ? 'text-rose-400' : 'text-slate-400'
                      }`}
                      title="Unit profit per 1u risked (+d-1 on HIT, -1.0 on MISS, 0.0 on PUSH/VOID)"
                    >
                      {p.unitProfit >= 0 ? `+${p.unitProfit.toFixed(2)}u` : `${p.unitProfit.toFixed(2)}u`}
                    </span>
                  )}
                  <div className="min-w-[110px] text-right">
                    {p.result === 'HIT' && (
                      <span className="px-2 py-0.5 rounded bg-emerald-950 text-emerald-300 border border-emerald-500 font-bold text-[10px] inline-flex items-center gap-1">
                        <CheckCircle2 className="w-3 h-3" /> WON ({p.actual ?? '—'})
                      </span>
                    )}
                    {p.result === 'MISS' && (
                      <span className="px-2 py-0.5 rounded bg-rose-950 text-rose-300 border border-rose-500 font-bold text-[10px] inline-flex items-center gap-1">
                        <XCircle className="w-3 h-3" /> LOST ({p.actual ?? '—'})
                      </span>
                    )}
                    {p.result === 'VOID' && (
                      <span className="px-2 py-0.5 rounded bg-slate-900 text-[#8b97ac] border border-slate-700 text-[10px] inline-flex items-center gap-1">
                        <HelpCircle className="w-3 h-3" /> VOID
                      </span>
                    )}
                    {p.result === 'PUSH' && (
                      <span className="px-2 py-0.5 rounded bg-slate-900 text-slate-300 border border-slate-600 text-[10px] font-bold">
                        PUSH ({p.actual ?? '—'})
                      </span>
                    )}
                    {p.result === null && (
                      <span className="px-2 py-0.5 rounded bg-amber-950/70 text-amber-300 border border-amber-600/60 text-[10px] inline-flex items-center gap-1">
                        <Clock className="w-3 h-3" /> PENDING
                      </span>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
          {plays.length > 150 && (
            <div className="text-center text-[11px] text-[#8b97ac] py-2">
              Showing first 150 of {plays.length} plays (use Market/Bucket/Result filters or Download filtered CSV).
            </div>
          )}
        </div>
      )}

      {/* Paste CSV Modal */}
      {showPasteModal && (
        <div
          className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4"
          onClick={e => {
            if (e.target === e.currentTarget) setShowPasteModal(false);
          }}
        >
          <div className="bg-[#121824] border border-[#222d3e] rounded-2xl w-full max-w-2xl max-h-[90vh] flex flex-col shadow-2xl overflow-hidden font-mono">
            {/* Modal Header */}
            <div className="flex items-center justify-between p-4 border-b border-[#222d3e] bg-[#0b0f14]">
              <div className="flex items-center gap-2">
                <FileText className="w-5 h-5 text-sky-400" />
                <h3 className="text-sm font-bold text-white uppercase tracking-wide">
                  Paste Picker Graded History CSV
                </h3>
              </div>
              <button
                onClick={() => setShowPasteModal(false)}
                className="p-1 rounded-lg text-[#8b97ac] hover:text-white hover:bg-[#182232] cursor-pointer"
                title="Close"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-4 space-y-3 overflow-y-auto flex-1 text-xs">
              <div className="p-3 rounded-xl bg-[#0b0f14] border border-[#222d3e] text-[#8b97ac] space-y-1.5 font-sans">
                <p className="text-white font-medium">
                  Loads graded history CSV rows directly into memory and saves to <code className="text-sky-300 font-mono">localStorage['gatekeep_picker_csv_import_v1']</code>.
                </p>
                <p>
                  Bypasses storage size limits and instantly powers <strong>Play-by-Play</strong>, <strong>Game Rollups</strong>, and <strong>POTD / Bucket stats</strong>.
                </p>
                <div className="text-[10.5px] text-slate-400 font-mono bg-[#182232] p-2 rounded border border-[#222d3e] break-all select-all">
                  Date,Sport,Matchup,Player,Team,Opponent,Market,Side,Line,Odds,Model_Win_Prob,Model_Mu,Edge_pp,Buckets,Result,Actual_Stat,Is_POTD
                </div>
              </div>

              {pasteError && (
                <div className="p-3 rounded-xl bg-rose-950/80 border border-rose-500 text-rose-200 text-xs flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" />
                  <span>{pasteError}</span>
                </div>
              )}

              {pasteSuccess && (
                <div className="p-3 rounded-xl bg-emerald-950/80 border border-emerald-500 text-emerald-200 text-xs flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
                  <span>{pasteSuccess}</span>
                </div>
              )}

              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-300 uppercase tracking-wider">
                  CSV Content
                </label>
                <textarea
                  value={pasteText}
                  onChange={e => setPasteText(e.target.value)}
                  placeholder="Date,Sport,Matchup,Player,Team,Opponent,Market,Side,Line,Odds,Model_Win_Prob,Model_Mu,Edge_pp,Buckets,Result,Actual_Stat,Is_POTD&#10;2026-12-16,NHL,NYR vs PHI,Mika Zibanejad,NYR,PHI,Points,OVER,0.5,-155,69.8%,1.21,13.0,EDGE,WON,1,POTD"
                  className="w-full h-48 bg-[#0b0f14] text-slate-200 font-mono text-[11px] p-3 rounded-xl border border-[#222d3e] focus:border-sky-500 outline-none resize-none leading-relaxed"
                />
              </div>
            </div>

            {/* Modal Footer */}
            <div className="p-4 border-t border-[#222d3e] bg-[#0b0f14] flex items-center justify-between gap-2">
              <button
                onClick={handleClearCsv}
                disabled={isApplying}
                className="px-3 py-1.5 rounded-lg border border-[#222d3e] bg-[#182232] hover:bg-rose-950/50 hover:border-rose-800 text-slate-300 hover:text-rose-300 text-xs flex items-center gap-1.5 cursor-pointer transition disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Clear CSV</span>
              </button>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setShowPasteModal(false)}
                  className="px-3 py-1.5 rounded-lg border border-[#222d3e] bg-[#182232] hover:bg-[#202d42] text-slate-300 text-xs cursor-pointer"
                >
                  Close
                </button>
                <button
                  onClick={handleApplyCsv}
                  disabled={isApplying}
                  className="px-4 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer transition shadow-lg shadow-sky-500/20 disabled:opacity-50"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>{isApplying ? 'Applying…' : 'Apply CSV'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};