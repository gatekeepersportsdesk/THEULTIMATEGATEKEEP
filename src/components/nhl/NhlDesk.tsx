import {compareMarket} from '../../lib/context21';
import {priceLine} from '../../model/nhl_engine';
import {boundQuote} from '../../lib/nhl_evidence';
import { ContextComparison } from './ContextComparison';
import { getTodayIsoDate } from '../../lib/dates';
import { teamShotsAllowed, getNhl2026GoalieForTeam, getNhl2026GoalieGbg, getNhl2026SkaterPrior, getNhl2026PlayerLineCombo } from '../../lib/nhl_2026_priors';
import React, { useState, useEffect, useMemo } from 'react';
import { NhlSkaterProjection, NhlGameMatchup, NhlMarket, NhlOddsMap, NhlSettings, nhlOddsKey } from '../../types/nhl';
import { NhlPlayerRow } from './NhlPlayerRow';
import { Calendar, Zap, Search, X } from 'lucide-react';
import { evalNhlRow, marketOf } from '../../lib/nhl_board';
import { BettableConfig, getPotdGateConfig } from '../../lib/bettable';
import { rankDeskRows, DeskSortOption, DESK_SORT_LABELS, formSampleFromLogs } from '../../lib/desk_rank';
import { getNhlMarketVariance, MarketVarianceInfo } from '../../lib/market_variance';
import { getNhlPickOfTheDay, hasOddsImport } from '../../lib/pick_of_the_day';
import { PickOfTheDayCard } from '../common/PickOfTheDayCard';
import { TodaysPlaysSection, DeskPlayItem } from '../common/TodaysPlaysSection';
import { CardRow } from '../../lib/card_core';
import { calculateEdgePp, calculateEv } from '../../lib/odds';
import { computePlayerCardForm, isFormFightingLean } from '../../lib/player_card_form';
import { isMatchingPotd } from '../../lib/picker_grading';
import { buildCanonicalNhlOffer } from '../../lib/nhl_canonical';

interface NhlDeskProps {
  date: string;
  setDate: (d: string) => void;
  games: NhlGameMatchup[];
  projections: NhlSkaterProjection[];
  market: NhlMarket;
  setMarket: (m: NhlMarket) => void;
  oddsMap: NhlOddsMap;
  settings: NhlSettings;
  setShowStabsOnly: (v: boolean) => void;
  onOddsChange: (market: NhlMarket, playerId: number, line: number, side: 'over' | 'under', val: number | null) => void;
  onLogRows: () => void;
  onSnapshotAllPredictions?: () => void;
  onOpenScreenshotUpload: () => void;
  statusLines: string[];
  bet: BettableConfig;
  oddsPanel?: React.ReactNode;
  onLogBet?: (draft: { sport: 'nhl'; player: string; team?: string; opp?: string; market: string; side: 'OVER' | 'UNDER'; line: number; odds: number }) => void;
  cardRows?: CardRow[];
  onAddToTicket?: (play: DeskPlayItem) => void;
  onTriggerGrade?: () => Promise<void> | void;
}

export const NhlDesk: React.FC<NhlDeskProps> = ({
  date, setDate, games, projections, market, setMarket, oddsMap, settings,
  setShowStabsOnly, onOddsChange, onLogRows, onSnapshotAllPredictions, onOpenScreenshotUpload, statusLines,
  bet, oddsPanel, onLogBet, cardRows, onAddToTicket, onTriggerGrade
}) => {
  const historical = date < getTodayIsoDate();
  const [selectedGameId, setSelectedGameId] = useState<number | 'ALL'>('ALL');
  const [lines, setLines] = useState<Record<string, number>>({});
  const [fullModel, setFullModel] = useState(!bet.bettableOnly);
  const [pricedOnly, setPricedOnly] = useState(false);
  const [highVarianceOnly, setHighVarianceOnly] = useState(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [sortBy, setSortBy] = useState<DeskSortOption>('edge');
  const [deprioritizeWeakForm, setDeprioritizeWeakForm] = useState<boolean>(false);

  useEffect(() => { setFullModel(!bet.bettableOnly); }, [bet.bettableOnly]);

  const onBoard = projections.filter(p => marketOf(p, market) !== null);

  // every priced skater per team-game, so a row's drawer can run the game simulation
  const teamIndex = useMemo(() => {
    const m = new Map<string, NhlSkaterProjection[]>();
    projections.forEach(p => { const k = `${p.gameId ?? ''}|${p.team}`; (m.get(k) || m.set(k, []).get(k)!).push(p); });
    return m;
  }, [projections]);

  const entryFor = (m: NhlMarket, id: number, line: number) => oddsMap[nhlOddsKey(m, id, line)];

  const oddsLinesByMarketPlayer = useMemo(() => {
    const map = new Map<string, number[]>();
    for (const [k, entry] of Object.entries(oddsMap)) {
      if (!entry || (entry.over == null && entry.under == null)) continue;
      const parts = k.split(':');
      if (parts.length !== 3) continue;
      const l = parseFloat(parts[2]);
      if (!Number.isFinite(l)) continue;
      const mk = `${parts[0]}:${parts[1]}`;
      const arr = map.get(mk) || [];
      if (!arr.includes(l)) arr.push(l);
      map.set(mk, arr);
    }
    return map;
  }, [oddsMap]);

  const linesForPlayer = (m: NhlMarket, id: number, baseLines: number[]) => {
    const extra = oddsLinesByMarketPlayer.get(`${m}:${id}`);
    if (!extra || extra.length === 0) return baseLines;
    return Array.from(new Set([...baseLines, ...extra])).sort((a, b) => a - b);
  };

  const ranked = useMemo(() => rankDeskRows(onBoard, {
    sport: 'nhl', market, cfg: bet, sortBy, deprioritizeWeakForm,
    linesOf: p => linesForPlayer(market, p.playerId, marketOf(p, market)!.lines),
    defaultLine: p => marketOf(p, market)!.defaultLine,
    picked: p => lines[`${market}:${p.playerId}`],
    entryAt: (p, l) => entryFor(market, p.playerId, l),
    evalAt: (p, l) => {
      const r = evalNhlRow(p, market, l, entryFor(market, p.playerId, l), settings);
      if (!r) return null;
      const d = r.decision;
      return { hasMarket: d.hasMarket, evOver: d.evOver, evUnder: d.evUnder, edgeOver: d.edgeOver, edgeUnder: d.edgeUnder, pOver: r.pOver, pUnder: r.pUnder };
    },
    mu: p => marketOf(p, market)!.mu, pm: () => null, inputs: p => p.inputsSource, availability: p => p.availability,
    sideOf: (p, l) => {
      const d = evalNhlRow(p, market, l, entryFor(market, p.playerId, l), settings)?.decision;
      if (d?.tag === 'FADE') return 'under';
      if (d?.tag === 'STAB') return 'over';
      if (d && d.edgeUnder !== null && (d.edgeOver === null || d.edgeUnder > d.edgeOver)) return 'under';
      const mp = marketOf(p, market);
      if (mp && mp.mu < l) return 'under';
      return 'over';
    },
    formOf: (p, l, side) => formSampleFromLogs(market === 'sog' ? p.recentShots : p.recentPoints, l, side)
  }), [onBoard, projections, market, bet, lines, oddsMap, oddsLinesByMarketPlayer, settings, sortBy, deprioritizeWeakForm]);

  const lineFor = (p: NhlSkaterProjection) => ranked.find(r => r.p === p)?.line ?? marketOf(p, market)!.defaultLine;
  const tagOf = (p: NhlSkaterProjection) => evalNhlRow(p, market, lineFor(p), entryFor(market, p.playerId, lineFor(p)), settings)?.decision.tag ?? 'PASS';
  const plays = onBoard.filter(p => tagOf(p) !== 'PASS').length;

  const varianceMap = useMemo(() => {
    const map = new Map<number, MarketVarianceInfo>();
    onBoard.forEach(p => {
      const l = lineFor(p);
      const entry = entryFor(market, p.playerId, l);
      map.set(p.playerId, getNhlMarketVariance(p, market, l, entry));
    });
    return map;
  }, [onBoard, market, lines, oddsMap, ranked]);

  const highVarianceCount = useMemo(() => {
    return Array.from(varianceMap.values()).filter(v => v.isHighVariance).length;
  }, [varianceMap]);

  // Pick of the Day (Rule B): EV-ranked among Form >=70%, Model >=60% gated plays across NHL markets ('sog', 'pts')
  const potdCfg = getPotdGateConfig(bet);
  const pickOfTheDay = useMemo(() => {
    const verified = Object.fromEntries(Object.entries(oddsMap).filter(([,v])=>v?.book?.trim().toLowerCase()==='bet99'));
    return historical ? null : getNhlPickOfTheDay(projections, verified, {...settings,maxJuice:-Math.min(175,Math.abs(settings.maxJuice))}, bet, date);
  }, [projections, oddsMap, settings, bet, date]);

  // Multi-Market Today's Plays: Shots on Goal ('sog') AND Points ('pts')
  const todaysPlays: DeskPlayItem[] = useMemo(() => {
    const list: DeskPlayItem[] = [];
    const seen = new Set<string>();
    const nhlMarkets: NhlMarket[] = ['sog', 'pts'];

    for (const m of nhlMarkets) {
      for (const p of projections) {
        const mp = marketOf(p, m);
        if (!mp) continue;

        const candidateLines = linesForPlayer(m, p.playerId, mp.lines);
        const pricedLines = candidateLines.filter(l => {
          const e = entryFor(m, p.playerId, l);
          return !!e && (e.over != null || e.under != null);
        });
        if (pricedLines.length === 0) continue;

        // A rejected or untagged alternate must not hide a qualifying BET99 offer.
        const offers = pricedLines.map(l=>buildCanonicalNhlOffer(p,m,l,entryFor(m,p.playerId,l),settings,date))
          .filter((o): o is NonNullable<typeof o> => !!o)
          .sort((a,b)=>(b.ev ?? -Infinity)-(a.ev ?? -Infinity));
        const eligible = offers.filter(o=>o.sportsbook?.trim().toLowerCase()==='bet99' && (o.isActionableEdge || o.isSafe));
        const selected = lines[`${m}:${p.playerId}`];
        const offer = eligible[0] ?? offers.find(o=>o.line===selected) ?? offers[0];
        if (!offer) continue;

        const line = offer.line;
        const verified = offer.sportsbook?.trim().toLowerCase()==='bet99';
        const playId = `${p.playerId}:${m}:${line}`;
        if (seen.has(playId)) continue;
        seen.add(playId);

        const itemMarket = m === 'sog' ? 'shots' : 'points';

        list.push({
          id: offer.id,
          slateDate: date,
          startTimeUtc: games.find(g=>g.gameId===p.gameId)?.startTimeUtc,
          player: offer.playerName,
          playerId: offer.playerId,
          gameId: offer.gameId,
          team: offer.team,
          opp: offer.opp,
          market: itemMarket,
          marketLabel: offer.marketLabel,
          side: offer.side,
          line: offer.line,
          odds: offer.odds,
          overOdds: offer.overOdds,
          underOdds: offer.underOdds,
          bothOdds: {
            overOdds: offer.overOdds,
            underOdds: offer.underOdds
          },
          prob: offer.prob,
          pLean: offer.prob,
          pWin: offer.pWin,
          pPush: offer.pPush,
          pLoss: offer.pLoss,
          edge: offer.edge,
          ev: offer.ev,
          hasMarket: true,
          hasOdds: true,
          modelMu: offer.mu,
          mu: offer.mu,
          r: offer.dispersion,
          dispersion: offer.dispersion,
          inputsSource: offer.inputsSource,
          inputs: offer.inputsSource,
          availability: offer.availability,
          avail: offer.availability,
          sportsbook: offer.sportsbook,
          book: offer.book,
          quoteTime: offer.quoteTime,
          unit: offer.unit,
          form: offer.form,
          formWarning: offer.formWarning,
          isPotd: isMatchingPotd({ player: offer.playerName, market: itemMarket, side: offer.side, line: offer.line }, pickOfTheDay),
          engineTag: offer.engineTag,
          engineReason: offer.engineReason,
          exclusion: verified ? offer.gateReason??undefined : 'BET99 price unverified',
          isEngineQualified: offer.isEngineQualified,
          isEdge: verified && offer.isActionableEdge,
          isSafe: verified && offer.isSafe,
          bucket: verified ? offer.bucket : 'AVOID',
          filterSettings: offer.filterSettings
        });
      }
    }
    return list;
  }, [projections, lines, oddsMap, settings, pickOfTheDay, date, games]);

  const visibleRows = ranked.filter(r => {
    if (selectedGameId !== 'ALL' && r.p.gameId !== selectedGameId) return false;
    if (settings.showStabsOnly && tagOf(r.p) === 'PASS') return false;
    if (!fullModel && r.issue) return false;
    if (pricedOnly && !r.priced) return false;
    if (highVarianceOnly && !varianceMap.get(r.p.playerId)?.isHighVariance) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      const matchName = r.p.name.toLowerCase().includes(q);
      const matchTeam = r.p.team.toLowerCase().includes(q);
      const matchOpp = (r.p.opp || '').toLowerCase().includes(q);
      if (!matchName && !matchTeam && !matchOpp) return false;
    }
    return true;
  });

  const visible = visibleRows.map(r => r.p);
  const hidden = ranked.filter(r => (selectedGameId === 'ALL' || r.p.gameId === selectedGameId) && r.issue).length;
  const priced = Object.values(oddsMap).filter(e => e.over != null || e.under != null).length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 bg-[#121824] p-3.5 rounded-2xl border border-[#222d3e]">
        <div className="flex items-center gap-3 flex-wrap">
          <div className="flex items-center gap-2 text-sm text-[#8b97ac] font-mono">
            <Calendar className="w-4 h-4 text-cyan-400" />
            <input type="date" value={date} onChange={e => { if (e.target.value) setDate(e.target.value); }}
              className="bg-[#0b0f14] border border-[#222d3e] px-2.5 py-1 rounded-lg text-white font-mono text-xs outline-none focus:border-cyan-400" />
          </div>

          <span className="text-xs text-slate-300">{games.length} games · {priced} priced lines</span>
        </div>
        {!historical&&<button onClick={onOpenScreenshotUpload} className="text-xs text-cyan-300">Upload lines screenshot</button>}
      </div>
      {!historical&&<PriceResearch key={'prices-'+date} {...{date,projections,games,oddsMap,settings}}/>}
      <ContextComparison key={'comparison-' + date} date={date} games={games} projections={projections} />
      {!historical&&<section className="bg-[#121824] p-3 rounded-xl border border-slate-800 text-xs text-slate-300">
        <strong className="text-cyan-200">Lineups &amp; BET99 prices · {date}</strong>
        {oddsPanel}
      </section>}
      {statusLines.length>0&&<p className="text-xs text-slate-400">{statusLines.join(' · ')}</p>}
      {!historical&&(()=>{
        const rejected=todaysPlays.filter(p=>!p.isEdge&&!p.isSafe);
        const why=(p:DeskPlayItem)=>p.exclusion||p.engineReason||'No EDGE or SAFE classification';
        const reasons=new Map<string,number>();
        rejected.forEach(p=>reasons.set(why(p),(reasons.get(why(p))||0)+1));
        const counts=[...reasons].sort((a,b)=>b[1]-a[1]);
        const edge=todaysPlays.filter(p=>p.isEdge);
        return <section className="bg-slate-900 border border-slate-700 rounded-xl p-3 text-xs text-slate-300 space-y-2">
          <strong className="text-cyan-200">NHL screening · {date}</strong>
          <p>{games.length} games · {projections.length} projections · {todaysPlays.length} evaluated offers · {edge.length} EDGE across {new Set(edge.map(p=>p.gameId).filter(Boolean)).size} identified games · {rejected.length} outside EDGE and SAFE</p>
          <p>{!games.length?'No games loaded. Check the date and schedule feed.':!projections.length?'No projections loaded. Check player data and the feed status.':!todaysPlays.length?'No offers reached screening. Check BET99 price imports and player matching.':!edge.length?'No EDGE offers. Check verified prices, player availability and the reasons below.':"Offer counts precede final ticket and timing checks."}</p>
          {counts.length>0&&<details open><summary className="cursor-pointer">Review exclusions · {counts[0][0]} ({counts[0][1]})</summary>
            <div className="max-h-64 overflow-auto">{counts.map(([reason,n])=><p key={reason}>{n} × {reason}</p>)}<hr/>
            {rejected.map((p,i)=><p key={i}>{p.player} · {p.market} {p.side} {p.line} @ {p.odds} · {why(p)}</p>)}</div>
          </details>}
        </section>
      })()}
      {/* Today's Plays (Multi-Market: Shots + Points) */}
      <TodaysPlaysSection key={date}
        sportLabel="NHL"
        sportKey="nhl"
        plays={todaysPlays}
        pickOfTheDay={pickOfTheDay}
        date={date}
        cardRows={cardRows}
        onTriggerGrade={onTriggerGrade}
        onLogBet={onLogBet}
      />

      <details open className="space-y-3 rounded-xl bg-[#101927] border border-slate-800 p-3">
        <summary className="text-cyan-200 cursor-pointer text-sm">Player research & manual odds · individual lines and model details</summary>
        <p className="text-xs text-slate-400">These filters only change the research table. The shared picks and ticket filters are above.</p>
      {/* Pick of the Day (NHL Shots + Points) */}
      {!historical && <PickOfTheDayCard
        pick={pickOfTheDay}
        sportLabel="NHL Shots + Points"
        hasImportedOdds={hasOddsImport('nhl', date) || todaysPlays.some(p => p.hasMarket !== false && p.odds != null)}
        formFloor={potdCfg.formFloor}
        modelFloorPct={potdCfg.modelFloorPct}
        requireForm={potdCfg.requireForm}
        requireModelFloor={potdCfg.requireModelFloor}
      />}

      <div className="flex flex-wrap gap-2"><div className="flex flex-wrap gap-2">
          <div className="flex items-center gap-1 bg-[#0f1520] p-1 rounded-xl border border-[#222d3e]">
            {(['sog', 'pts'] as NhlMarket[]).map(m => (
              <button key={m} onClick={() => setMarket(m)}
                className={`px-3 py-1 text-xs font-mono font-semibold rounded-lg transition cursor-pointer ${market === m ? 'bg-cyan-500 text-slate-950 font-bold' : 'text-[#8b97ac] hover:text-white'}`}>
                {m === 'sog' ? 'Shots on Goal' : 'Points'}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto">
            <button onClick={() => setSelectedGameId('ALL')}
              className={`px-3 py-1 rounded-full text-xs font-mono cursor-pointer ${selectedGameId === 'ALL' ? 'bg-cyan-500 text-slate-950 font-bold' : 'bg-[#0f1520] text-[#8b97ac] border border-[#222d3e] hover:text-white'}`}>
              All ({onBoard.length})
            </button>
            {games.map(g => (
              <button key={g.gameId} onClick={() => setSelectedGameId(g.gameId)}
                className={`px-3 py-1 rounded-full text-xs font-mono whitespace-nowrap cursor-pointer ${selectedGameId === g.gameId ? 'bg-cyan-500 text-slate-950 font-bold' : 'bg-[#0f1520] text-[#8b97ac] border border-[#222d3e] hover:text-white'}`}>
                {g.awayTeam} @ {g.homeTeam}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <label className="flex items-center gap-1.5 text-xs font-mono text-[#8b97ac] cursor-pointer" title="Bettable = REAL inputs, known availability, real usage, sane juice. Off shows every modelled row.">
            <input type="checkbox" checked={fullModel} onChange={e => setFullModel(e.target.checked)} className="accent-cyan-400" />
            Full model{fullModel ? '' : ` (${hidden} hidden)`}
          </label>
          <label className="flex items-center gap-1.5 text-xs font-mono text-[#8b97ac] cursor-pointer">
            <input type="checkbox" checked={pricedOnly} onChange={e => setPricedOnly(e.target.checked)} className="accent-cyan-400" />
            Priced only
          </label>
          <label className="flex items-center gap-1.5 text-xs font-mono text-[#8b97ac] cursor-pointer">
            <input type="checkbox" checked={settings.showStabsOnly} onChange={e => setShowStabsOnly(e.target.checked)} className="accent-cyan-400" />
            Qualifying only ({plays})
          </label>
          <button
            onClick={() => setHighVarianceOnly(!highVarianceOnly)}
            className={`px-3 py-1.5 text-xs font-mono font-semibold rounded-xl border flex items-center gap-1.5 transition cursor-pointer ${
              highVarianceOnly
                ? 'bg-amber-950 text-amber-300 border-amber-500 font-bold shadow-sm shadow-amber-950/50'
                : 'bg-[#182232] text-[#8b97ac] border-[#222d3e] hover:text-white'
            }`}
            title="Filter lines flagged with high market variance or significant daily card shifts"
          >
            <Zap className={`w-3.5 h-3.5 ${highVarianceOnly ? 'text-amber-400 animate-pulse' : 'text-slate-400'}`} />
            <span>High Variance ({highVarianceCount})</span>
          </button>
          <button onClick={onLogRows} disabled={!priced}
            className="px-3 py-1.5 bg-[#182232] hover:bg-[#202d42] disabled:opacity-40 text-slate-400 hover:text-white border border-[#222d3e] text-xs font-mono rounded-xl transition cursor-pointer"
            title="Optional force re-log: Official priced snapshot is automatically captured upon odds import">
            Log priced rows (Optional)
          </button>
          {onSnapshotAllPredictions && (
            <button onClick={onSnapshotAllPredictions}
              className="px-3 py-1.5 bg-[#182232] hover:bg-[#202d42] text-slate-400 hover:text-white border border-[#222d3e] text-xs font-mono rounded-xl transition cursor-pointer flex items-center gap-1.5"
              title="Optional force snapshot: Daily card tracks model projections automatically">
              📸 Snapshot All (Optional)
            </button>
          )}
          <button onClick={onOpenScreenshotUpload}
            className="px-3.5 py-1.5 bg-[#182232] hover:bg-[#222d3e] text-cyan-300 border border-cyan-500/40 text-xs font-mono font-semibold rounded-xl transition cursor-pointer">
            📷 Upload Lines Screenshot
          </button>
        </div>
      </div>

      {/* Search, Sort and Reset Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-1">
        <div className="flex items-center gap-3 flex-wrap">
          <div className="relative flex items-center">
            <Search className="w-3.5 h-3.5 text-[#556277] absolute left-2.5" />
            <input
              type="text"
              placeholder="Search skater, team or opponent…"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              className="bg-[#0f1520] border border-[#222d3e] text-white text-xs pl-8 pr-7 py-1.5 rounded-xl font-mono focus:border-cyan-400 outline-none w-56 sm:w-72"
            />
            {searchQuery && (
              <button onClick={() => setSearchQuery('')} className="absolute right-2 text-[#556277] hover:text-white cursor-pointer" title="Clear search">
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          {/* Desk Sort Controls */}
          <div className="flex items-center gap-1 bg-[#0f1520] p-1 rounded-xl border border-[#222d3e] flex-wrap">
            <span className="text-[10px] font-mono text-[#556277] uppercase px-1.5 font-bold">Sort:</span>
            {(['edge', 'prob', 'combined', 'form', 'process'] as DeskSortOption[]).map(opt => (
              <button
                key={opt}
                onClick={() => setSortBy(opt)}
                className={`px-2.5 py-1 text-xs font-mono font-semibold rounded-lg transition cursor-pointer ${
                  sortBy === opt ? 'bg-cyan-500 text-slate-950 font-bold' : 'text-[#8b97ac] hover:text-white'
                }`}
              >
                {opt === 'edge' ? 'Edge'
                  : opt === 'prob' ? 'Model Prob'
                  : opt === 'combined' ? 'Combined'
                  : opt === 'form' ? 'Form (L10/L5)'
                  : 'Process'}
              </button>
            ))}
            <button
              onClick={() => setDeprioritizeWeakForm(v => !v)}
              className={`px-2 py-1 text-[11px] font-mono rounded-lg border transition cursor-pointer ${
                deprioritizeWeakForm
                  ? 'bg-amber-950/80 text-amber-300 border-amber-500/70 font-bold'
                  : 'bg-[#121824] text-[#8b97ac] border-[#222d3e] hover:text-white'
              }`}
              title="Push rows with L10 hit rate below 40% on the picked side below stronger-form rows"
            >
              L10 &lt;40% ↓
            </button>
            <span className="text-[10px] font-mono text-cyan-300 px-1.5" title="Active desk sort mode">
              Active: <strong>{DESK_SORT_LABELS[sortBy]}</strong>
            </span>
            {sortBy === 'process' && (
              <span className="text-[10px] font-mono text-emerald-300/90 px-1.5">
                Form &ge;70% first, then by Process score
              </span>
            )}
          </div>
        </div>

        {searchQuery && (
          <button
            onClick={() => setSearchQuery('')}
            className="text-[11px] font-mono text-cyan-400 hover:underline cursor-pointer"
          >
            Reset search
          </button>
        )}
      </div>

      {!historical && games.length>0 && <details open className="rounded-xl bg-[#121824] p-3 text-xs text-slate-300">
        <summary className="cursor-pointer text-cyan-300">MoneyPuck · team defense, goalie form and line usage · {date}</summary>
        <p className="py-2">Shots allowed per 60 minutes · season / L10 / L20. Goalie save percentage · L5 / L10 / L20. Most-used goalies and historical lines are unconfirmed for this slate.</p>
        {games.flatMap(g=>[g.homeTeam,g.awayTeam]).map(team=>{
          const goalie=getNhl2026GoalieForTeam(team);
          const form=goalie && getNhl2026GoalieGbg(goalie.goalieName);
          const skaters=projections.filter(p=>p.team===team);
          return <details key={team} className="border-t border-slate-700 py-2"><summary className="cursor-pointer">
            {team} · {(['season','10','20'] as const).map(w=>teamShotsAllowed(team,w)?.toFixed(2)??'—').join(' / ')}
            {' · '}{goalie?.goalieName ?? '—'} · {[form?.recentSavePctL5,form?.recentSavePctL10,form?.recentSavePctL20].map(v=>v==null?'—':(100*v).toFixed(1)+'%').join(' / ')}</summary>
            {skaters.map(p=>{
              const r=getNhl2026SkaterPrior(p.playerId), combo=getNhl2026PlayerLineCombo(p.name,team,p.playerId);
              return <p className="pl-3 pt-1" key={p.playerId}>{p.name} · {combo?.name ?? 'No verified line ID'} · SOG totals L10 / L20 {r?.l10Shots ?? '—'} / {r?.l20Shots ?? '—'}</p>
            })}
          </details>;
        })}
      </details>}
      <div className="space-y-2">
        {visible.length === 0 ? (
          <div className="p-8 text-center text-[#556277] bg-[#121824] rounded-2xl border border-[#222d3e] font-mono text-xs">
            {games.length === 0
              ? 'No NHL schedule loaded for this date (official NHL API unreachable or no games). Nothing is invented offline.'
              : searchQuery.trim()
                ? `No skaters match "${searchQuery.trim()}".`
                : fullModel ? 'No skaters match the current filter.' : `No bettable skaters match (${hidden} low-usage / unavailable / estimated rows are hidden: tick Full model to see them).`}
          </div>
        ) : visibleRows.map(({ p, best, issue }) => (
          <div key={`${p.playerId}_${p.gameId}`}>
            {(best || (fullModel && issue)) && (
              <div className="flex flex-wrap gap-1.5 px-2 pb-0.5 text-[10px] font-mono">
                {best && <span className={'px-1.5 py-0.5 rounded border '+(best.ev==null?'text-slate-400':best.ev<0?'text-red-300':'text-amber-200')}>{best.ev!=null&&best.ev<=0?'NO POSITIVE EV':'LINE COMPARISON'} {best.side.toUpperCase()} {best.line}{best.ev !== null ? ` · EV ${(best.ev * 100).toFixed(1)}%` : best.edge !== null ? ` · edge ${best.edge.toFixed(1)}pp` : ''}</span>}
                {fullModel && issue && <span className="px-1.5 py-0.5 rounded border border-amber-700 text-amber-300 bg-amber-950/30">not bettable: {issue}</span>}
              </div>
            )}
            <NhlPlayerRow
              projection={p}
              teammates={teamIndex.get(`${p.gameId ?? ''}|${p.team}`)}
              market={market}
              entryFor={entryFor}
              settings={settings}
              selectedLine={lineFor(p)}
              isPotd={pickOfTheDay != null && pickOfTheDay.market === market && pickOfTheDay.player === p.name && Math.abs(pickOfTheDay.line - lineFor(p)) < 1e-6}
              onOddsChange={onOddsChange}
              onSelectLine={(m, id, l) => setLines(prev => ({ ...prev, [`${m}:${id}`]: l }))}
              variance={varianceMap.get(p.playerId)}
              onLogBet={onLogBet}
            />
          </div>
        ))}
      </div>
      </details>
    </div>
  );
};

function PriceResearch({date,projections,games,oddsMap,settings}:Pick<NhlDeskProps,'date'|'projections'|'games'|'oddsMap'|'settings'>){
 const [search,find]=useState(''),[market,choose]=useState('all'),[status,filter]=useState('all');
 const [now,tick]=useState(Date.now);
 useEffect(()=>{const id=setInterval(()=>tick(Date.now()),15000);return ()=>clearInterval(id)},[]);
 const rows=useMemo(()=>Object.entries(oddsMap).flatMap(([key,q])=>{
   const [kind,id,l]=key.split(':'),line=Number(l);
   if((kind!=='sog'&&kind!=='pts')||!Number.isFinite(line))return [];
   const matches=projections.filter(p=>p.playerId===Number(id));
   if(matches.length!==1)return [];
   const p=matches[0],g=games.find(g=>g.gameId===p.gameId),mp=marketOf(p,kind);
   if(!g||!mp||!['PRE','FUT'].includes(g.state||'')||!(Date.parse(g.startTimeUtc)>Date.now()))return [];
   const age=Date.now()-Date.parse(q.asOf||'');
   const fresh=boundQuote(q,p,date)&&age>=0&&age<3600000;
   const availability=p.availability||'UNKNOWN';
   const real=p.inputsSource==='REAL'&&p.oppSource==='live';
   const valid=real&&['ACTIVE','UNKNOWN'].includes(availability);
   const alt=valid?compareMarket(p,kind):undefined;
   const b=alt?priceLine(alt.mean21,alt.r,line):null;
   const a=mp.probs[line]||priceLine(mp.mu,mp.r,line);
   const variance=getNhlMarketVariance(p,kind,line,q);
   const offer=buildCanonicalNhlOffer(p,kind,line,q,settings,date);
   const quote=fresh?Math.floor(age/60000)+'m old':age>=3600000?'Expired':'Unverified';
   const reason=!fresh?quote:availability!=='ACTIVE'?'Availability '+availability:!real?'Check inputs or opponent':offer?.gateReason||offer?.engineReason||'Review official board';
   const sides=(['OVER','UNDER'] as const).flatMap(side=>{
     const over=side==='OVER',price=over?q.over:q.under;
     if(price==null||Math.abs(price)<100)return [];
     const pa=over?a.p_over:a.p_under,pb=b?(over?b.p_over:b.p_under):null;
     const profit=price>0?price/100:100/-price;
     const ev=valid&&fresh?pa*profit-(1-pa-a.p_push):null;
     const eligible=availability==='ACTIVE'&&offer?.isActionableEdge&&offer.side===side;
     const logs=(kind==='sog'?p.recentShots:p.recentPoints)||[];
     const form=computePlayerCardForm(logs,line,side,{oppFactor:mp.oppFactor,edge:0,marketLabel:kind});
     return [{side,price,pa:valid?pa:null,pb,ev,eligible,form,profit}];
   });
   return sides.length?[{key,kind,p,line,availability,quote,reason,variance,mp,alt,sides,fresh}]:[];
 }),[date,projections,games,oddsMap,settings,now]);
 const shown=rows.filter(r=>(market==='all'||market===r.kind)&&(status==='all'||(status==='fresh'?r.fresh:status===r.availability))&&[r.p.name,r.p.team,r.p.opp].join(' ').toLowerCase().includes(search.trim().toLowerCase()));
 const pct=(x:number|null)=>x==null?'—':(100*x).toFixed(1)+'%';
 const css='bg-slate-950 border border-slate-700 p-2 rounded';
 if(!rows.length)return null;
 return <details open className="border border-cyan-900 rounded-xl bg-slate-900 p-3 text-xs text-slate-300">
 <summary className="cursor-pointer font-bold text-cyan-200">Priced research · {shown.length}/{rows.length} lines · {rows.filter(r=>r.fresh).length} verified · {date}</summary>
 <p className="my-2">Conditional on dressing. UNKNOWN stays unconfirmed. No projected lineup feed. Cash EV uses 2.0. Last column shows winnings if a $2 bonus wins and the stake is withheld. Check actual terms. Research only.</p>
 <div className="flex flex-wrap gap-2 mb-2"><input className={css} placeholder="Find priced skaters" value={search} onChange={e=>find(e.target.value)}/>
 <select aria-label="Research market" className={css} value={market} onChange={e=>choose(e.target.value)}><option value="all">Both markets</option><option value="sog">Shots</option><option value="pts">Points</option></select>
 <select aria-label="Research status" className={css} value={status} onChange={e=>filter(e.target.value)}><option value="all">All statuses</option><option value="fresh">Verified prices</option><option value="UNKNOWN">Unconfirmed</option><option value="ACTIVE">Active</option></select></div>
 <div className="overflow-auto max-h-80"><table className="w-full text-left tabular-nums"><thead className="sticky top-0 bg-slate-950"><tr>{['Player / details','Market','Price','2.0','2.1','Δ pp','L5 / L10','Cash EV','$2 win'].map(h=><th className="p-2 whitespace-nowrap" key={h}>{h}</th>)}</tr></thead>
 <tbody>{shown.map(r=><React.Fragment key={r.key}>
 <tr className="border-t border-slate-600"><td colSpan={9} className="py-2"><details><summary className="cursor-pointer"><b>{r.p.name}</b> · {r.p.team} v {r.p.opp} · {r.quote} · <span className={r.availability==='ACTIVE'?'text-cyan-200':r.availability==='UNKNOWN'?'text-amber-200':'text-red-300'}>{r.availability}</span> {r.variance.isHighVariance?' · HIGH VARIANCE':''}</summary>
 <p>{r.reason} · {r.variance.reasons.join(' · ')}</p>
 <p>2.0 · {r.mp.contextAdjustments?.map(f=>f.label).join(' · ')||'Neutral'}</p>
 <p>2.1 · {r.alt?r.alt.factors21.map(f=>f.label).join(' · ')||'Neutral':'Unavailable'}</p></details></td></tr>
 {r.sides.map(s=><tr key={s.side} className="whitespace-nowrap"><td>{s.side}</td><td>{r.kind.toUpperCase()} {r.line}</td><td>{s.price>0?'+':''}{s.price}</td><td>{pct(s.pa)}</td><td>{pct(s.pb)}</td><td>{s.pb!=null&&s.pa!=null?((s.pb-s.pa)*100).toFixed(1):'—'}</td>
 <td>{s.form?.l5.games?s.form.l5.hits+'/'+s.form.l5.games:'—'} · {s.form?.l10.games?s.form.l10.hits+'/'+s.form.l10.games:'—'}</td>
 <td className={s.ev==null||s.ev===0?'text-slate-400':s.ev<0?'text-red-300':s.eligible?'text-emerald-300':'text-amber-200'}>{pct(s.ev)}</td><td>{s.ev!=null?'$'+(2*s.profit).toFixed(2):'—'}</td></tr>)}
 </React.Fragment>)}</tbody></table></div></details>
}
