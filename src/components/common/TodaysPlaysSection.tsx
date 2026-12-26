import {freshQuote,provenance} from '../../lib/nhl_evidence';
import {SelectorResults} from './SelectorResults';
import {benchmark,saveBenchmark,BENCH} from '../../lib/selector_history';
import {buildOfficialParlayOfTheDay,loadPotdParlayPrefs,savePotdParlayPrefs} from '../../lib/potd_parlay';
import { nhlBucket } from '../../lib/picker_grading';
import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  Copy, Check, Flame, ShieldCheck, AlertCircle, ArrowUpDown, Plus, Trophy, Crown,
  SlidersHorizontal, RotateCcw, Eye, X, CheckCircle2, XCircle, Clock, HelpCircle, RefreshCw,
  Download, FileSpreadsheet, Lock, Unlock
} from 'lucide-react';
import { getEdgeColorClass, PlayerCardForm, isFormFightingLean } from '../../lib/player_card_form';
import { fmtAmerican } from '../../lib/odds';
import { CardRow } from '../../lib/card_core';
import { getTodayIsoDate } from '../../lib/dates';
import { getOddsImportMeta, PickOfTheDay } from '../../lib/pick_of_the_day';
import { CopyBucket, formatCopiedPlaysBlock, formatCopiedSnapshotBlock } from '../../lib/copy_plays';
import {
  saveUserPickerSnapshot,
  calculateContractPricing,
  rankFocusedEdgePlays,
  formatLockTimeWithZone,
  type SavedPickerSnapshot,
  type SavedPickerLeg
} from '../../lib/picker_contracts';
import { getCanonicalGameId } from '../../lib/parlay_core';
import { PotdParlayCard } from './PotdParlayCard';
import { SlateDiagnosticFunnel } from './SlateDiagnosticFunnel';
import {
  freezePickerSnapshot,
  gradePickerWithCardRows,
  getPickerPerformance,
  clearDailyPickerSnapshot,
  getPickerPlaysForInspection,
  getAllSportsPickerPerformance,
  InspectedPickerPlay,
  getLastSweepMeta,
  LastSweepMeta,
  sweepPendingPickerGrades,
  getDailyPickerSnapshot,
  downloadPickerExport,
  exportPickerFullDatasetCsv,
  exportPickerGameByGameCsv,
  classifyPickerBucketWithReason,
  isMatchingPotd,
  normalizeMarketKey,
  getSeededGameByGameRollups,
  countPendingPickerPlays,
  formatLockTime,
  unlockPickerSnapshot,
  restoreOriginalPickerSnapshot,
  DailyPickerSnapshot
} from '../../lib/picker_grading';

export interface PlayItem {
  slateDate?: string;
  startTimeUtc?: string;
  id: string | number;
  player: string;
  playerId?: string | number;
  gameId?: string;
  team: string;
  opp: string;
  market: string;
  marketLabel?: string;
  side: 'OVER' | 'UNDER' | 'over' | 'under';
  line: number;
  odds: number | null;
  overOdds?: number | null;
  underOdds?: number | null;
  bothOdds?: {
    overOdds: number | null;
    underOdds: number | null;
  };
  pLean?: number; // 0..1
  prob?: number; // 0..1
  pWin?: number;
  pPush?: number;
  pLoss?: number;
  edge: number; // percentage points, e.g. 6.2
  ev?: number | null;
  hasMarket?: boolean;
  hasOdds?: boolean;
  modelMu?: number | null;
  mu?: number | null;
  r?: number | null;
  dispersion?: number | null;
  inputsSource?: string;
  inputs?: string;
  availability?: string;
  avail?: string;
  sportsbook?: string;
  book?: string;
  quoteTime?: string;
  bucket?: string;
  isEdge?: boolean;
  isSafe?: boolean;
  engineTag?: 'STAB' | 'FADE' | 'PASS' | string;
  engineReason?: string;
  exclusion?:string;
  isEngineQualified?: boolean;
  unit?: string;
  form?: PlayerCardForm;
  formWarning?: boolean;
  isPotd?: boolean;
  processScore?: number | null;
  filterSettings?: any;
}

export type DeskPlayItem = PlayItem;

interface Props {
  sportLabel: string;
  sportKey?: 'nhl' | 'nba' | 'nfl' | 'mlb' | string;
  plays: PlayItem[];
  pickOfTheDay?: PickOfTheDay | null;
  date?: string;
  cardRows?: CardRow[];
  onSelectPlay?: (play: PlayItem) => void;
  onAddToTicket?: (play: PlayItem) => void;
  onTriggerGrade?: () => Promise<void> | void;
  onLogBet?: (draft: any) => void;
}

const SAFE_THRESHOLDS = [
  { val: 0.55, label: '55%' },
  { val: 0.58, label: '58% (Default)' },
  { val: 0.60, label: '60%' },
  { val: 0.62, label: '62%' },
  { val: 0.65, label: '65%' },
  { val: 0.70, label: '70%' }
];

export const TodaysPlaysSection: React.FC<Props> = ({
  sportLabel,
  sportKey,
  plays,
  pickOfTheDay,
  date,
  cardRows = [],
  onSelectPlay,
  onAddToTicket,
  onTriggerGrade,
  onLogBet
}) => {
  const sport = (sportKey || sportLabel.toLowerCase().slice(0, 3)).toLowerCase();
  const todayStr = date || getTodayIsoDate();

  const [summaryFallback, setSummaryFallback] = useState<string | null>(null);
  const [copiedBucket, setCopiedBucket] = useState<CopyBucket | 'focused' | null>(null);
  const [copyToast, setCopyToast] = useState<{ message: string; isEmpty: boolean } | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [ticketAdded, setTicketAdded] = useState<string | number | null>(null);
  const [activeGroup, setActiveGroup] = useState<'all' | 'edge' | 'safe' | 'avoid'>('all');
  const [board,setBoard]=useState<'mixed'|'edge'|'focused'|'safe'>(()=>sport==='nhl'?loadPotdParlayPrefs().poolChoice:'mixed');
  const [ticketIds,markLegs]=useState<string[]>([]);
  const [report,setReport]=useState('Waiting for verified pregame prices and active players.');
  const [resultTab,setResultTab]=useState<'board'|'singles'|'tickets'>('board');
  const results=resultTab!=='board';
  const ticketsOpen=sport==='nhl'&&resultTab==='tickets';

  const [edgeView, setEdgeView] = useState<'full' | 'focused'>('full');
  const [clipboardFailedSnap, setClipboardFailedSnap] = useState<SavedPickerSnapshot | null>(null);
  const [lastSavedSnapshot, setLastSavedSnapshot] = useState<SavedPickerSnapshot | null>(null);
  const [marketFilter, setMarketFilter] = useState<string>('all');
  const [scope, setScope] = useState<'today' | '7d' | 'all'>('7d');

  // Clear / Reset snapshot state
  const [resetNonce, setResetNonce] = useState(0);
  const [clearNotice, setClearNotice] = useState(false);
  const [lastSweep, setLastSweep] = useState<LastSweepMeta | null>(() => getLastSweepMeta());
  const [manualLive, setIsUnlocked] = useState(false);
  const historical = sport === 'nhl' && todayStr < getTodayIsoDate();
  const isUnlocked = sport === 'nhl' ? !historical : manualLive;
  const [pickerSnapshot, setPickerSnapshot] = useState<DailyPickerSnapshot | null>(() => getDailyPickerSnapshot(sport, todayStr));
  const liveStillPending = useMemo(() => countPendingPickerPlays(undefined, getTodayIsoDate()), [resetNonce, lastSweep]);

  // Sync snapshot state when sport, todayStr or resetNonce changes
  useEffect(() => {
    setIsUnlocked(false);
    setPickerSnapshot(getDailyPickerSnapshot(sport, todayStr));
  }, [sport, todayStr, resetNonce]);

  useEffect(() => {
    const onLockChanged = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail && detail.sport === sport && detail.date === todayStr) {
        setIsUnlocked(!detail.isLocked);
        setPickerSnapshot(getDailyPickerSnapshot(sport, todayStr));
      }
    };
    window.addEventListener('gatekeep_picker_lock_changed', onLockChanged);
    return () => window.removeEventListener('gatekeep_picker_lock_changed', onLockChanged);
  }, [sport, todayStr]);

  // Performance Inspection Modal state
  const [isInspectionOpen, setIsInspectionOpen] = useState(false);
  const [inspectSport, setInspectSport] = useState<'current' | 'all'>('current');
  const [inspectBucket, setInspectBucket] = useState<'all' | 'edge' | 'safe' | 'avoid'>('all');
  const [inspectMarket, setInspectMarket] = useState<string>('all');
  const [inspectResult, setInspectResult] = useState<'all' | 'HIT' | 'MISS' | 'PUSH' | 'VOID' | 'PENDING'>('all');
  const [inspectPotdOnly, setInspectPotdOnly] = useState<boolean>(false);
  const [inspectView, setInspectView] = useState<'plays' | 'gbg'>('plays');
  const [gradingBusy, setGradingBusy] = useState(false);

  useEffect(() => {
    setMarketFilter('all');
    setInspectMarket('all');
  }, [sport]);

  // Persisted Safe Threshold per sport (default 0.58)
  const [safeThreshold, setSafeThreshold] = useState<number>(() => {
    try {
      const v = localStorage.getItem(`gatekeep_safe_thresh_${sport}`);
      if (v) {
        const n = parseFloat(v);
        if (!isNaN(n) && n >= 0.50 && n <= 0.85) return n;
      }
    } catch { /* ignore */ }
    return 0.58;
  });

  const handleSafeThresholdChange = (newVal: number) => {
    setSafeThreshold(newVal);
    try {
      localStorage.setItem(`gatekeep_safe_thresh_${sport}`, newVal.toString());
    } catch { /* ignore */ }
  };

  const probOf = (p: PlayItem): number => p.pLean ?? p.prob ?? 0.5;

  const handleClearTodayPicker = () => {
    clearDailyPickerSnapshot(sport, todayStr);
    setIsUnlocked(false);
    setPickerSnapshot(null);
    setResetNonce(n => n + 1);
    setClearNotice(true);
    setTimeout(() => setClearNotice(false), 3500);
  };

  const compareSizes=async(session:'primary'|'later')=>{
    if(sport!=='nhl'||todayStr!==getTodayIsoDate())return;
    try{
      const key=BENCH+todayStr+'_'+session;
      if(localStorage.getItem(key)!==null){setReport(session+' comparison already saved.');return}
      const verified=plays.filter(p=>p.slateDate===todayStr&&p.playerId&&p.gameId&&p.team&&p.opp&&
        (p.inputsSource??p.inputs)==='REAL'&&(p.availability??p.avail)==='ACTIVE'&&
        (p.sportsbook??p.book)?.toLowerCase()==='bet99'&&freshQuote(p.quoteTime)&&Date.parse(p.startTimeUtc||'')>Date.now()&&
        Number.isSafeInteger(p.odds)&&Math.abs(p.odds!)>=100);
      if(!verified.length){setReport('Waiting for active players with verified pregame prices.');return}
      if(!navigator.locks){setReport('Comparison paused. Browser locking unavailable.');return}
      const edge=verified.filter(p=>nhlBucket(p,safeThreshold).isEdge).sort((a,b)=>Math.abs(b.edge-a.edge)>.5?b.edge-a.edge:probOf(b)-probOf(a));
      const safe=verified.filter(p=>nhlBucket(p,safeThreshold).isSafe).sort((a,b)=>Math.abs(probOf(b)-probOf(a))>.005?probOf(b)-probOf(a):b.edge-a.edge);
      if(session==='primary'&&!edge.length&&!safe.length){setReport('No eligible board yet. Waiting for the first qualifying batch.');return}
      const data=benchmark(todayStr,edge as any,safe as any,buildOfficialParlayOfTheDay,safeThreshold,session);
      await navigator.locks.request(key,{ifAvailable:true},lock=>{
        if(!lock||!saveBenchmark(localStorage,data)){setReport('Comparison already saved or in progress.');return}
        setReport(session+' saved · '+data.sizes.map(s=>s.n+' legs '+(s.ticket?'✓':'pass')).join(' · '));
        window.dispatchEvent(new Event('gatekeep_benchmark'));
      });
    }catch(e){setReport('Comparison not saved. '+String(e))}
  };
  React.useEffect(()=>{if(sport==='nhl'&&!historical)void compareSizes('primary')},[sport,todayStr,plays,safeThreshold,historical]);

  // Auto-freeze official snapshot on first view or when plays are available
  useEffect(() => {
    if (!historical && plays.length > 0 && (sport!=='nhl'||plays.some(p=>{
      const b=nhlBucket(p,safeThreshold);return b.isEdge||b.isSafe;
    }))) {
      // Guard against stale plays from a previous or different date
      const isMismatched = plays.some(p => {
        const gid = String(p.gameId || '');
        const dateMatch = gid.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
        return (sport==='nhl'&&(p as any).slateDate!==todayStr)||dateMatch && dateMatch[1] !== todayStr;
      });
      if (isMismatched) {
        return;
      }
      const existing = getDailyPickerSnapshot(sport, todayStr);
      if (!existing || existing.plays.length === 0) {
        const nextSnap = freezePickerSnapshot(sport, todayStr, plays, safeThreshold, false, pickOfTheDay, { enforceForm: true });
        if (nextSnap) {
          setPickerSnapshot(nextSnap);
        }
      } else {
        setPickerSnapshot(existing);
      }
    }
  }, [sport, todayStr, plays, safeThreshold, resetNonce, pickOfTheDay]);

  const handleUnlockAndRefresh = () => {
    const unlocked = unlockPickerSnapshot(sport, todayStr);
    setIsUnlocked(true);
    if (unlocked) setPickerSnapshot(unlocked);
  };

  const handleRestoreLockedSnapshot = () => {
    const restored = restoreOriginalPickerSnapshot(sport, todayStr);
    setIsUnlocked(false);
    if (restored) setPickerSnapshot(restored);
  };

  const handleLockRefreshedCard = () => {
    const newSnap = freezePickerSnapshot(sport, todayStr, plays, safeThreshold, true, pickOfTheDay, { enforceForm: true });
    setIsUnlocked(false);
    if (newSnap) setPickerSnapshot(newSnap);
    setResetNonce(n => n + 1);
  };

  // Listen for odds imports or grading sweep events
  useEffect(() => {
    const onOddsImported = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail && detail.sport === sport && detail.date === todayStr) {
        setResetNonce(n => n + 1);
      }
    };
    const onGraded = () => {
      setResetNonce(n => n + 1);
      setLastSweep(getLastSweepMeta());
    };
    window.addEventListener('gatekeep_odds_imported', onOddsImported);
    window.addEventListener('gatekeep_picker_graded', onGraded);
    return () => {
      window.removeEventListener('gatekeep_odds_imported', onOddsImported);
      window.removeEventListener('gatekeep_picker_graded', onGraded);
    };
  }, [sport, todayStr]);

  // Auto-grade against cardRows
  useEffect(() => {
    if (cardRows && cardRows.length > 0) {
      gradePickerWithCardRows(sport, cardRows);
    }
  }, [sport, cardRows, resetNonce]);

  const sourcePlaysForMarkets = useMemo(() => {
    if (!isUnlocked && pickerSnapshot && pickerSnapshot.plays.length > 0) {
      return pickerSnapshot.plays;
    }
    return plays;
  }, [isUnlocked, pickerSnapshot, plays]);

  const availableMarkets = useMemo(() => {
    const map = new Map<string, { key: string; label: string; count: number }>();
    for (const p of sourcePlaysForMarkets) {
      const key = normalizeMarketKey(p.market);
      const label = p.marketLabel || (key === 'shots' ? 'Shots' : key === 'points' ? 'Points' : key.toUpperCase());
      const cur = map.get(key);
      if (cur) cur.count++;
      else map.set(key, { key, label, count: 1 });
    }
    return Array.from(map.values());
  }, [sourcePlaysForMarkets]);

  useEffect(()=>{
    if(!ticketsOpen&&sport==='nhl'&&marketFilter!=='all'&&!availableMarkets.some(m=>m.key===marketFilter))setMarketFilter('all');
  },[availableMarkets,marketFilter,sport,ticketsOpen]);
  const marketFilteredPlays = useMemo(() => {
    if (marketFilter === 'all') return plays;
    return plays.filter(p => normalizeMarketKey(p.market) === marketFilter);
  }, [plays, marketFilter]);

  // Partition plays using STRICTLY MUTUALLY EXCLUSIVE rules with Form + Model + μ hard gates:
  // In locked mode, uses the exact frozen plays from the official snapshot so data refreshes never alter EDGE.
  type DecoratedPlay = PlayItem & {
    _bothStrong?: boolean;
    _gateReason?: string | null;
    result?: 'HIT' | 'MISS' | 'PUSH' | 'VOID' | null;
    actual?: number | null;
  };
  const groups = useMemo(() => {
    // 1. LOCKED SNAPSHOT MODE (Default): Display official frozen card plays
    if (!isUnlocked && pickerSnapshot && pickerSnapshot.plays.length > 0) {
      const edgePlays: DecoratedPlay[] = [];
      const safePlays: DecoratedPlay[] = [];
      const avoidPlays: DecoratedPlay[] = [];

      for (const p of pickerSnapshot.plays) {
        if (marketFilter !== 'all' && normalizeMarketKey(p.market) !== marketFilter) continue;
        const prob = p.prob ?? 0.5;
        const bothStrong = Boolean(
          p.bothStrong ?? (p.formL5Pct != null && p.formL5Pct >= 70 && p.formL10Pct != null && p.formL10Pct >= 70)
        );
        const dec: DecoratedPlay = {
          ...p,
          id: p.id,
          player: p.player,
          playerId: p.playerId,
          gameId: p.gameId,
          team: p.team,
          opp: p.opp,
          market: p.market,
          marketLabel: p.marketLabel,
          side: p.side,
          line: p.line,
          odds: p.odds,
          overOdds: (p as any).overOdds ?? p.bothOdds?.overOdds,
          underOdds: (p as any).underOdds ?? p.bothOdds?.underOdds,
          bothOdds: p.bothOdds,
          sportsbook: p.sportsbook || (p as any).book,
          quoteTime: p.quoteTime || (p as any).quotedAt,
          inputsSource: (p.inputs || (p as any).inputsSource) as any,
          inputs: (p.inputs || (p as any).inputsSource) as any,
          availability: p.availability,
          avail: p.availability,
          prob,
          pLean: prob,
          pWin: p.pWin,
          pPush: p.pPush,
          pLoss: p.pLoss,
          edge: p.edge,
          ev: p.ev ?? null,
          hasMarket: true,
          hasOdds: p.odds != null,
          modelMu: p.modelMu ?? null,
          mu: p.modelMu ?? null,
          r: p.r ?? p.dispersion ?? null,
          dispersion: p.dispersion ?? p.r ?? null,
          unit: p.unit ?? '',
          form: p.form ?? (p.formL5Games ? {
            l5: { games: p.formL5Games, hits: Math.round(((p.formL5Pct ?? 0) / 100) * p.formL5Games), hitRatePct: p.formL5Pct ?? 0, avgStat: p.formL5Avg ?? 0 },
            l10: { games: p.formL10Games ?? 0, hits: Math.round(((p.formL10Pct ?? 0) / 100) * (p.formL10Games ?? 0)), hitRatePct: p.formL10Pct ?? 0, avgStat: p.formL10Avg ?? 0 },
            hasForm: true,
            whyThisLean: '',
            oppTier: 'neutral' as const,
            oppBadge: ''
          } : undefined),
          formWarning: false,
          isPotd: Boolean(p.isPotd),
          engineTag: p.engineTag,
          engineReason: p.engineReason,
          isEngineQualified: p.isEngineQualified,
          isEdge: Boolean(p.isEdge || (p as any).bucket === 'EDGE'),
          isSafe: Boolean(p.isSafe || (p as any).bucket === 'SAFE'),
          bucket: (p as any).bucket,
          filterSettings: (p as any).filterSettings,
          _bothStrong: bothStrong,
          _gateReason: p.gateReason ?? null,
          result: p.result,
          actual: p.actual
        };

        if (p.isEdge) edgePlays.push(dec);
        else if (p.isSafe) safePlays.push(dec);
        else avoidPlays.push(dec);
      }

      edgePlays.sort((a, b) => {
        const edgeDiff = b.edge - a.edge;
        if (Math.abs(edgeDiff) > 0.5) return edgeDiff;
        if (Boolean(b._bothStrong) !== Boolean(a._bothStrong)) return b._bothStrong ? 1 : -1;
        return (b.prob ?? 0.5) - (a.prob ?? 0.5);
      });
      safePlays.sort((a, b) => {
        const probDiff = (b.prob ?? 0.5) - (a.prob ?? 0.5);
        if (Math.abs(probDiff) > 0.005) return probDiff;
        if (Boolean(b._bothStrong) !== Boolean(a._bothStrong)) return b._bothStrong ? 1 : -1;
        return b.edge - a.edge;
      });

      return { edgePlays, safePlays, avoidPlays, isFromSnapshot: true };
    }

    // 2. LIVE / REFRESHED MODE: Classify live marketFilteredPlays
    const edgePlays: DecoratedPlay[] = [];
    const safePlays: DecoratedPlay[] = [];
    const avoidPlays: DecoratedPlay[] = [];

    for (const p of marketFilteredPlays) {
      const prob = probOf(p);
      const hasOdds = (p.hasMarket !== false) && (p.hasOdds !== false) && p.odds != null;
      const { isEdge, isSafe, gateReason, bothStrong } = sport === 'nhl' ? nhlBucket(p, safeThreshold) : classifyPickerBucketWithReason(
        prob,
        p.edge,
        hasOdds,
        safeThreshold,
        {
          form: p.form,
          mu: p.modelMu,
          line: p.line,
          side: p.side,
          enforceForm: true
        }
      );

      if (isEdge) {
        edgePlays.push({ ...p, _bothStrong: bothStrong, _gateReason: null });
      } else if (isSafe) {
        safePlays.push({ ...p, _bothStrong: bothStrong, _gateReason: null });
      } else {
        avoidPlays.push({ ...p, _bothStrong: bothStrong, _gateReason: p.exclusion||gateReason });
      }
    }

    edgePlays.sort((a, b) => {
      const edgeDiff = b.edge - a.edge;
      if (Math.abs(edgeDiff) > 0.5) return edgeDiff;
      if (Boolean(b._bothStrong) !== Boolean(a._bothStrong)) return b._bothStrong ? 1 : -1;
      return probOf(b) - probOf(a);
    });
    safePlays.sort((a, b) => {
      const probDiff = probOf(b) - probOf(a);
      if (Math.abs(probDiff) > 0.005) return probDiff;
      if (Boolean(b._bothStrong) !== Boolean(a._bothStrong)) return b._bothStrong ? 1 : -1;
      return b.edge - a.edge;
    });

    return { edgePlays, safePlays, avoidPlays, isFromSnapshot: false };
  }, [isUnlocked, pickerSnapshot, marketFilter, marketFilteredPlays, safeThreshold]);

  // Focused EDGE (Paper Trial): top <= 10 plays ranked by EV ($p·d - 1$) descending, model % tie-break, stable ID tie-break
  const focusedEdgePlays = useMemo(() => {
    return rankFocusedEdgePlays(groups.edgePlays, {
      maxJuice: 175,
      cap: 10,
      sport
    });
  }, [groups.edgePlays, sport]);

  // Both displays use the very same contracts from the selected board.
  const parlayEdgePlays=useMemo(()=>historical||board==='safe'?[]:board==='focused'?focusedEdgePlays:groups.edgePlays,[historical,board,focusedEdgePlays,groups]);
  const parlaySafePlays=useMemo(()=>historical||board==='edge'||board==='focused'?[]:groups.safePlays,[historical,board,groups]);

  // Picker performance stats for the selected scope & market filter
  const perf = useMemo(() => {
    return getPickerPerformance(sport, scope, todayStr, marketFilter);
  }, [sport, scope, todayStr, marketFilter, cardRows, plays, resetNonce,results,lastSweep]);

  // Handle clipboard copy for Edge Plays or Safe Plays (saves immutable contract snapshot first)
  const handleCopyBucket = async (bucket: CopyBucket, explicitView?: 'full' | 'focused') => {
    if (historical) { setCopyToast({message:'Historical slate is read-only. Use the results export.',isEmpty:true}); return; }
    const viewToUse = bucket === 'edge' ? (explicitView ?? edgeView) : 'full';
    const targetPlays = bucket === 'edge'
      ? (viewToUse === 'focused' ? focusedEdgePlays : groups.edgePlays)
      : groups.safePlays;

    if (!targetPlays.length || (sport === 'nhl' && targetPlays.some(p => p.slateDate !== todayStr || !freshQuote(p.quoteTime) || !(Date.parse(p.startTimeUtc || '') > Date.now())))) {
      setCopyToast({message:'No current pregame rows to copy. Check the selected date.',isEmpty:true}); return;
    }
    // Read quote details from the same frozen row used by the locked view.
    const frozenRows = new Map((groups.isFromSnapshot ? pickerSnapshot?.plays ?? [] : []).map(row => [row.id, row] as const));

    // Convert target plays into immutable contract legs
    const legs: SavedPickerLeg[] = targetPlays.map((p, idx) => {
      const prob = probOf(p);
      const quote = frozenRows.get(p.id) ?? p;
      const pricing = calculateContractPricing(quote.pWin ?? prob * (1-(quote.pPush ?? 0)), p.odds, quote.pPush ?? 0);
      const inputs = ((p as any).inputsSource || (p as any).inputs || 'UNKNOWN') as 'REAL' | 'ESTIMATED' | 'UNKNOWN';
      const availability = String((p as any).availability || (p as any).avail || 'UNKNOWN');
      const bucketTag = p.isEdge ? 'EDGE' : (p.isSafe ? 'SAFE' : ((p as any).bucket || (bucket === 'edge' ? 'EDGE' : 'SAFE')));
      const gameId = getCanonicalGameId(p.team, p.opp, (p as any).gameId, todayStr);
      const pushAwareEv = p.ev != null && Number.isFinite(p.ev) ? p.ev : pricing.ev;
      return {
        position: idx + 1,
        legId: String(p.id || `${p.player}_${p.market}_${p.line}_${p.side}`),
        id: p.id,
        playerId: (p as any).playerId ?? undefined,
        gameId,
        player: p.player,
        team: p.team,
        opp: p.opp,
        market: p.market,
        marketLabel: p.marketLabel,
        side: (p.side.toUpperCase() === 'OVER' ? 'OVER' : 'UNDER') as 'OVER' | 'UNDER',
        line: p.line,
        sport,
        scheduledStart:p.startTimeUtc,
        sportsbook: quote.sportsbook || quote.book || undefined,
        odds: p.odds,
        bothOdds: {
          overOdds: quote.bothOdds?.overOdds ?? quote.overOdds ?? null,
          underOdds: quote.bothOdds?.underOdds ?? quote.underOdds ?? null
        },
        modelProb: prob,
        breakEvenProb: pricing.breakEvenProb,
        edgeBreakEven: pricing.edgeBreakEven,
        edge: p.edge,
        ev: pushAwareEv,
        decimalPrice: pricing.decimalPrice,
        decimalOdds: pricing.decimalPrice,
        inputs,
        availability,
        bucket: bucketTag,
        formL5Pct: p.form?.l5?.hitRatePct,
        formL10Pct: p.form?.l10?.hitRatePct,
        formL5Hits: p.form?.l5?.hits ?? (p as any).formL5Hits,
        formL10Hits: p.form?.l10?.hits ?? (p as any).formL10Hits,
        formL5Avg: p.form?.l5?.avgStat,
        formL10Avg: p.form?.l10?.avgStat,
        formL5Games: p.form?.l5?.games,
        formL10Games: p.form?.l10?.games,
        modelMu: p.modelMu ?? (p as any).mu ?? null,
        r: (p as any).r ?? (p as any).dispersion ?? null,
        dispersion: (p as any).dispersion ?? (p as any).r ?? null,
        quoteTime: quote.quoteTime ?? (quote as any).quotedAt ?? undefined,
        bothStrong: Boolean((p as any)._bothStrong),
        gateReason: (p as any)._gateReason ?? null,
        isPotd: Boolean(p.isPotd),
        result: (p as any).result ?? null,
        actual: (p as any).actual ?? null,
        unitProfit: (p as any).result === 'HIT' ? (pricing.decimalPrice ? pricing.decimalPrice - 1 : 0.909) : (p as any).result === 'MISS' ? -1.0 : 0.0
      };
    });

    let savedSnap: SavedPickerSnapshot;
    try {
      const activeMaxJuice = (targetPlays[0] as any)?.filterSettings?.maxJuice ?? 175;
      savedSnap = saveUserPickerSnapshot({
        snapshotId: '',
        sport,
        sourceSlateId: `slate_${sport}_${todayStr}`,
        slateDate: todayStr,
        capturedAtUtc: new Date().toISOString(),
        capturedAtMs: Date.now(),
        lockTimezone: 'UTC',
        lockTimeFormatted: formatLockTimeWithZone(Date.now()),
        bucket,
        marketFilter,
        view: viewToUse,
        activeFilters: {
          maxJuice: activeMaxJuice,
          safeThreshold,
          enforceForm: true
        },
        rankingVersion: 'v2',
        modelProvenance: sport==='nhl'?provenance():{modelVersion:'v1.4',dataVersion:'official'},
        isUserSelection: true,
        legs
      });
      setLastSavedSnapshot(savedSnap);
    } catch (err: any) {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      setCopyToast({ message: 'Error: Failed to persist card snapshot. Card was not locked.', isEmpty: true });
      copyTimerRef.current = setTimeout(() => setCopyToast(null), 3500);
      return;
    }

    const { text, toast, count } = formatCopiedSnapshotBlock(savedSnap);

    const writeWithFallback = async (): Promise<boolean> => {
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text);
          return true;
        }
      } catch {
        // Fallback below
      }
      try {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        const success = document.execCommand('copy');
        document.body.removeChild(textarea);
        return success;
      } catch {
        return false;
      }
    };

    const copiedOk = await writeWithFallback();

    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    if (!copiedOk) {
      setClipboardFailedSnap(savedSnap);
      setCopyToast({
        message: `Snapshot locked (${savedSnap.lockTimeFormatted || savedSnap.snapshotId.slice(-6)}), but clipboard access was denied.`,
        isEmpty: true
      });
      copyTimerRef.current = setTimeout(() => setCopyToast(null), 4000);
    } else {
      setClipboardFailedSnap(null);
      setCopiedBucket(viewToUse === 'focused' ? 'focused' : bucket);
      setCopyToast({
        message: toast || `Copied ${count} plays`,
        isEmpty: count === 0
      });
      copyTimerRef.current = setTimeout(() => {
        setCopiedBucket(null);
        setCopyToast(null);
      }, 2800);
    }
  };

  const handleCopySnapshotAgain = async (snap: SavedPickerSnapshot) => {
    const { text } = formatCopiedSnapshotBlock(snap);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        setClipboardFailedSnap(null);
        setCopyToast({ message: `Copied snapshot (${snap.lockTimeFormatted}) to clipboard!`, isEmpty: false });
        return;
      }
    } catch {
      // fallback
    }
    const textarea = document.createElement('textarea');
    textarea.value = text;
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand('copy');
    document.body.removeChild(textarea);
    setClipboardFailedSnap(null);
    setCopyToast({ message: `Copied snapshot (${snap.lockTimeFormatted}) to clipboard!`, isEmpty: false });
  };

  const handleTicketAdd = (p: PlayItem) => {
    if (!onAddToTicket) return;
    onAddToTicket(p);
    setTicketAdded(p.id);
    setTimeout(() => setTicketAdded(null), 1800);
  };

  const displayedList = useMemo(() => {
    if(sport==='nhl'){
      if(historical)return [...groups.edgePlays,...groups.safePlays,...groups.avoidPlays];
      return [...parlayEdgePlays,...parlaySafePlays];
    }
    if (activeGroup === 'edge') {
      return edgeView === 'focused' ? focusedEdgePlays : groups.edgePlays;
    }
    if (activeGroup === 'safe') return groups.safePlays;
    if (activeGroup === 'avoid') return groups.avoidPlays;
    return [...groups.edgePlays, ...groups.safePlays, ...groups.avoidPlays];
  }, [activeGroup, edgeView, focusedEdgePlays, groups,sport,historical,parlayEdgePlays,parlaySafePlays]);

  const handleCopyResults = async () => {
    const scopeLabel = scope === 'all' ? 'Cumulative' : scope === '7d' ? 'Last 7 Days' : 'Today';
    const lines = [`Gatekeep — ${sport.toUpperCase()} Picker Results | ${scopeLabel} | Desk date: ${todayStr} | Market: ${marketFilter}`];
    for (const bucket of ['edge', 'safe', 'avoid', 'potd'] as const) {
      const stats = perf[bucket];
      if (!stats) continue;
      const rate = stats.hitRate == null ? '—' : `${stats.hitRate.toFixed(1)}%`;
      lines.push(`${bucket.toUpperCase()}: ${stats.hits}W - ${stats.misses}L | ${stats.decided} decided | Hit rate: ${rate} | Pending: ${stats.pending}`);
    }
    const text = lines.join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setSummaryFallback(null);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      setCopiedBucket(null);
      setCopyToast({ message: 'Copied picker results', isEmpty: false });
      copyTimerRef.current = setTimeout(() => setCopyToast(null), 2800);
    } catch {
      setSummaryFallback(text);
    }
  };

  const handleExportFull = (sportTarget: string = sportKey || sport || 'all') => {
    const csv = exportPickerFullDatasetCsv(sportTarget, scope, todayStr);
    const fname = `gatekeep_${sportTarget}_picker_full_dataset_${scope}_${todayStr}.csv`;
    if (!csv.includes('\n')) {
      window.alert(`No individual picker records found for ${sportTarget.toUpperCase()} in this date range.`);
      return;
    }
    downloadPickerExport(fname, csv);
  };

  const handleExportGameByGame = (sportTarget: string = sportKey || sport || 'all') => {
    const csv = exportPickerGameByGameCsv(sportTarget, scope, todayStr);
    const fname = `gatekeep_${sportTarget}_picker_game_by_game_${scope}_${todayStr}.csv`;
    if (!csv.includes('\n')) {
      window.alert(`No individual picker records found for ${sportTarget.toUpperCase()} in this date range.`);
      return;
    }
    downloadPickerExport(fname, csv);
  };

  return (
    <div className="bg-[#121824] rounded-2xl border border-[#222d3e] p-4 space-y-3 font-mono">
      {sport==='nhl'&&<>
        <div className="flex items-center gap-2 flex-wrap text-sm">
          <button className={results?'text-slate-400':'text-cyan-300 font-bold'} onClick={()=>setResultTab('board')}>{historical?'Saved slate':'Picks + ticket'}</button>
          <span className="text-slate-500">/</span>
          <button className={resultTab==='singles'?'text-cyan-300 font-bold':'text-slate-400'} onClick={()=>setResultTab('singles')}>Picker results</button>
          <button className={ticketsOpen?'text-cyan-300 font-bold':'text-slate-400'} onClick={()=>setResultTab('tickets')}>Parlay results</button>
          <span className="ml-auto text-xs text-slate-400">{todayStr}</span>
        </div>
      {todayStr===getTodayIsoDate()&&<div className="text-xs text-slate-300">
        Research · {report} <button className="text-cyan-300 underline" onClick={()=>{
          try{if(!localStorage.getItem(BENCH+todayStr+'_primary')){setReport('Wait for a primary comparison first.');return}}
          catch{setReport('Storage unavailable.');return}
          if(window.confirm('Save the current board as today’s single later research session?'))void compareSizes('later');
        }}>Save later comparison</button>
      </div>}
      {!ticketsOpen && availableMarkets.length > 1 && (
        <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
          <span className="text-[10px] text-[#8b97ac] uppercase font-bold mr-1">Market:</span>
          <button
            onClick={() => setMarketFilter('all')}
            className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition cursor-pointer ${
              marketFilter === 'all'
                ? 'bg-cyan-500 text-slate-950 border-cyan-400 font-bold'
                : 'bg-[#0f1520] text-[#8b97ac] border-[#222d3e] hover:text-white'
            }`}
          >
            All ({sourcePlaysForMarkets.length})
          </button>
          {availableMarkets.map(m => (
            <button
              key={m.key}
              onClick={() => setMarketFilter(m.key)}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition cursor-pointer ${
                marketFilter === m.key
                  ? 'bg-cyan-500 text-slate-950 border-cyan-400 font-bold'
                  : 'bg-[#0f1520] text-[#8b97ac] border-[#222d3e] hover:text-white'
              }`}
            >
              {m.label} ({m.count})
            </button>
          ))}
        </div>
      )}


        {!results&&<div className="flex flex-wrap gap-2 text-xs">
        {(['mixed','edge','focused','safe'] as const).filter(k=>!historical||k!=='focused').map(k=>
          <button key={k} className={'rounded-lg px-3 py-2 '+(board===k?'bg-cyan-300 text-slate-950 font-semibold':'bg-slate-800 text-slate-200')}
            onClick={()=>{setBoard(k);if(!historical)savePotdParlayPrefs({...loadPotdParlayPrefs(),poolChoice:k==='focused'?'edge':k})}}>
            {historical?'Preview · ':''}{k==='mixed'?'Mixed':k==='edge'?'Full EDGE':k==='focused'?'Focused EDGE':'SAFE'}
            {!historical&&' · '+(k==='mixed'?groups.edgePlays.length+groups.safePlays.length:k==='edge'?groups.edgePlays.length:k==='focused'?focusedEdgePlays.length:groups.safePlays.length)}
          </button>)}
        </div>}
      </>}
      <div className={results?'hidden':'space-y-3'}>
      {/* Official Selectable Parlay of the Day (NHL Desk) */}
      {sportKey === 'nhl' && (
        <PotdParlayCard
          boardView={board} marketFilter={marketFilter} markLegs={markLegs}
          edgePlays={parlayEdgePlays as any}
          safePlays={parlaySafePlays as any}
          visible={!results} sport="nhl"
          date={date || todayStr}
          onLogBet={onLogBet}
        />
      )}

      {/* Header bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#222d3e] pb-3">
        <div className="flex items-center gap-2">
          <Flame className="w-4 h-4 text-emerald-400" />
          <h3 className="text-sm font-bold text-white uppercase tracking-wider">
            {sport === 'nhl' ? (historical ? 'Saved plays · ' : 'Live pregame · ') + todayStr : 'Today’s Plays'} ({sportLabel})
          </h3>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {/* Safe Threshold Selector */}
          {(!historical||sport!=='nhl')&&<>
          <div className="flex items-center gap-1.5 bg-[#0b0f14] px-2.5 py-1 rounded-xl border border-[#222d3e] text-xs">
            <SlidersHorizontal className="w-3.5 h-3.5 text-cyan-400" />
            <span className="text-[11px] text-[#8b97ac]">Min Safe:</span>
            <select
              value={safeThreshold}
              onChange={e => handleSafeThresholdChange(parseFloat(e.target.value))}
              className="bg-[#182232] text-cyan-300 font-bold border border-[#222d3e] rounded px-1.5 py-0.5 text-xs outline-none cursor-pointer"
            >
              {SAFE_THRESHOLDS.map(t => (
                <option key={t.val} value={t.val}>
                  {t.label}
                </option>
              ))}
            </select>
          </div>

          </>}
          {/* Action Button: Clear Today's Picker */}
          <button
            hidden={sport === 'nhl'} onClick={handleClearTodayPicker}
            className="px-2.5 py-1.5 rounded-xl bg-[#182232] hover:bg-[#202d42] border border-amber-500/40 text-amber-300 hover:text-amber-200 text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer shadow-sm"
            title="Clear today's saved picker snapshot to recalculate and re-freeze with corrected odds"
          >
            <RotateCcw className="w-3.5 h-3.5 text-amber-400" />
            <span>Clear Today&apos;s Card</span>
          </button>

          {/* Action Button: One-click Copy Today's Edge Plays */}
          <button
            disabled={historical} onClick={() => handleCopyBucket('edge', 'full')}
            className={`px-3 py-1.5 rounded-xl bg-[#182232] hover:bg-[#202d42] border border-emerald-500/40 text-emerald-300 hover:text-emerald-200 text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer shadow-sm ${
              groups.edgePlays.length === 0 ? 'opacity-65 hover:opacity-95' : ''
            }`}
            title="Copy the full EDGE list with locked prices"
          >
            {copiedBucket === 'edge' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5 text-emerald-400" />}
            <span>{copiedBucket === 'edge' ? 'Copied!' : `Copy Full EDGE (${groups.edgePlays.length})`}</span>
          </button>

          {/* Action Button: One-click Copy Today's Edge Plays */}
          <button
            disabled={historical} onClick={() => handleCopyBucket('edge', 'focused')}
            className={`px-3 py-1.5 rounded-xl bg-[#182232] hover:bg-[#202d42] border border-emerald-500/40 text-emerald-300 hover:text-emerald-200 text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer shadow-sm ${
              focusedEdgePlays.length === 0 ? 'opacity-65 hover:opacity-95' : ''
            }`}
            title="Copy the ranked Focused EDGE list with locked prices"
          >
            {copiedBucket === 'focused' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5 text-emerald-400" />}
            <span>{copiedBucket === 'focused' ? 'Copied!' : `Copy Focused EDGE (${focusedEdgePlays.length})`}</span>
          </button>

          {/* Action Button: One-click Copy Today's Safe Plays */}
          <button
            disabled={historical} onClick={() => handleCopyBucket('safe')}
            className={`px-3 py-1.5 rounded-xl bg-[#182232] hover:bg-[#202d42] border border-cyan-500/40 text-cyan-300 hover:text-cyan-200 text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer shadow-sm ${
              groups.safePlays.length === 0 ? 'opacity-65 hover:opacity-95' : ''
            }`}
            title="Copy Safe plays with full picker context and L5/L10 form to clipboard"
          >
            {copiedBucket === 'safe' ? <Check className="w-3.5 h-3.5 text-cyan-400" /> : <Copy className="w-3.5 h-3.5 text-cyan-400" />}
            <span>{copiedBucket === 'safe' ? 'Copied!' : `Copy Safe Plays (${groups.safePlays.length})`}</span>
          </button>
        </div>
      </div>

      {clearNotice && (
        <div className="p-2.5 rounded-xl bg-amber-950/80 border border-amber-600/70 text-amber-200 text-xs flex items-center justify-between font-mono animate-fadeIn">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-amber-400" />
            <span>Today&apos;s picker snapshot cleared. Re-evaluated fresh plays from the current board.</span>
          </div>
          <button onClick={() => setClearNotice(false)} className="text-amber-400 hover:text-white cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Official EDGE Locked Indicator Banner */}
      {sport !== 'nhl' && !isUnlocked && pickerSnapshot && pickerSnapshot.plays.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-2.5 rounded-xl bg-[#0b1420] border border-cyan-500/50 text-xs shadow-sm">
          <div className="flex items-center gap-2.5 flex-wrap">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg font-bold text-xs bg-cyan-950 text-cyan-300 border border-cyan-500/70 font-mono tracking-wide shadow-inner">
              <Lock className="w-3.5 h-3.5 text-cyan-400" />
              EDGE locked at {lastSavedSnapshot?.lockTimeFormatted || pickerSnapshot.lockedAtFormatted || '08:34'}
            </span>
            <span className="text-[#8b97ac] text-[11.5px]">
              Official card frozen for today ({groups.edgePlays.length} Edge play{groups.edgePlays.length === 1 ? '' : 's'}). Later line refreshes will not alter this list.
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={handleUnlockAndRefresh}
              className="px-3 py-1.5 rounded-xl bg-[#182232] hover:bg-[#223048] border border-amber-500/50 text-amber-300 hover:text-amber-200 text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer shadow-sm"
              title="Inspect live re-filtered lines from current books. Official snapshot remains preserved for grading."
            >
              <Unlock className="w-3.5 h-3.5 text-amber-400" />
              <span>Unlock / refresh EDGE</span>
            </button>
          </div>
        </div>
      )}

      {/* Live / Refreshed EDGE View Banner */}
      {sport !== 'nhl' && isUnlocked && (
        <div className="flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-2.5 rounded-xl bg-amber-950/40 border border-amber-500/60 text-xs shadow-sm animate-fadeIn">
          <div className="flex items-center gap-2.5 flex-wrap">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg font-bold text-xs bg-amber-950 text-amber-300 border border-amber-500/80 font-mono tracking-wide">
              <Unlock className="w-3.5 h-3.5 text-amber-400" />
              Viewing Live Refreshed Lines
            </span>
            <span className="text-amber-200/90 text-[11.5px]">
              Official card was locked at {pickerSnapshot?.originalLockedAtFormatted || pickerSnapshot?.lockedAtFormatted || '—'} ({pickerSnapshot?.originalPlays?.filter(p => p.isEdge).length || 0} Edge plays). Original snapshot is permanently preserved for grading.
            </span>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <button
              onClick={handleRestoreLockedSnapshot}
              className="px-3 py-1.5 rounded-xl bg-[#182232] hover:bg-[#202d42] border border-cyan-500/50 text-cyan-300 hover:text-cyan-200 text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer shadow-sm"
              title="Return to the official locked snapshot"
            >
              <Lock className="w-3.5 h-3.5 text-cyan-400" />
              <span>Restore Locked Card</span>
            </button>
            <button
              onClick={handleLockRefreshedCard}
              className="px-3 py-1.5 rounded-xl bg-emerald-950/90 hover:bg-emerald-900 border border-emerald-500/60 text-emerald-300 hover:text-emerald-200 text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer shadow-sm"
              title="Lock current live plays as the active card (original snapshot remains archived for calibration)"
            >
              <Check className="w-3.5 h-3.5 text-emerald-400" />
              <span>Lock New Card</span>
            </button>
          </div>
        </div>
      )}


      {sport!=='nhl'&&<>      {/* Multi-Market Filter Pills (when slate has > 1 market) */}
      {availableMarkets.length > 1 && (
        <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
          <span className="text-[10px] text-[#8b97ac] uppercase font-bold mr-1">Market:</span>
          <button
            onClick={() => setMarketFilter('all')}
            className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition cursor-pointer ${
              marketFilter === 'all'
                ? 'bg-cyan-500 text-slate-950 border-cyan-400 font-bold'
                : 'bg-[#0f1520] text-[#8b97ac] border-[#222d3e] hover:text-white'
            }`}
          >
            All ({sourcePlaysForMarkets.length})
          </button>
          {availableMarkets.map(m => (
            <button
              key={m.key}
              onClick={() => setMarketFilter(m.key)}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition cursor-pointer ${
                marketFilter === m.key
                  ? 'bg-cyan-500 text-slate-950 border-cyan-400 font-bold'
                  : 'bg-[#0f1520] text-[#8b97ac] border-[#222d3e] hover:text-white'
              }`}
            >
              {m.label} ({m.count})
            </button>
          ))}
        </div>
      )}

</>}
      {sport==='nhl'&&<details open className="text-xs text-slate-300"><summary className="cursor-pointer">Eligibility and diagnostics</summary>
        <SlateDiagnosticFunnel plays={marketFilteredPlays} focusedEdgePlays={focusedEdgePlays} sport={sport} cardRows={cardRows} date={todayStr}/>
      </details>}
      {sport!=='nhl'&&<>
      {/* Gate Rule Note */}
      <div className="flex items-center justify-between flex-wrap gap-2 text-[11px] text-[#8b97ac] bg-[#0b0f14] px-3 py-1.5 rounded-xl border border-[#222d3e]">
        <span>Form ≥70% (L5 or L10); L5 &lt;60% excluded.</span>
        <span className="text-[#556277]">Model ≥60% for Edge · Safe ≥{(safeThreshold * 100).toFixed(0)}% · Clear μ required</span>
      </div>

      {/* Slate Diagnostic Funnel & Calibration Audit */}
      <SlateDiagnosticFunnel
        plays={marketFilteredPlays}
        focusedEdgePlays={focusedEdgePlays}
        sport={sportKey || sport}
        cardRows={cardRows}
        date={date || todayStr}
      />

      {/* 4 Exclusive Bucket Selector Tabs */}
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 pt-1">
        <button
          onClick={() => setActiveGroup('edge')}
          className={`p-2.5 rounded-xl border text-left transition cursor-pointer ${
            activeGroup === 'edge'
              ? 'bg-emerald-950/70 border-emerald-500 text-white shadow-md'
              : 'bg-[#0f1520] border-[#222d3e] text-[#8b97ac] hover:text-white'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-emerald-400 flex items-center gap-1">
              <Flame className="w-3 h-3 text-emerald-400" /> Edge Plays
            </span>
            <span className="text-xs font-bold px-1.5 py-0.5 rounded bg-emerald-950 text-emerald-300 border border-emerald-700">
              {groups.edgePlays.length}
            </span>
          </div>
          <p className="text-[10px] text-[#8b97ac] mt-1">High edge + model &ge; 60% + form &ge; 70%</p>
        </button>

        <button
          onClick={() => setActiveGroup('safe')}
          className={`p-2.5 rounded-xl border text-left transition cursor-pointer ${
            activeGroup === 'safe'
              ? 'bg-cyan-950/70 border-cyan-500 text-white shadow-md'
              : 'bg-[#0f1520] border-[#222d3e] text-[#8b97ac] hover:text-white'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-cyan-400 flex items-center gap-1">
              <ShieldCheck className="w-3 h-3 text-cyan-400" /> Safe Plays
            </span>
            <span className="text-xs font-bold px-1.5 py-0.5 rounded bg-cyan-950 text-cyan-300 border border-cyan-700">
              {groups.safePlays.length}
            </span>
          </div>
          <p className="text-[10px] text-[#8b97ac] mt-1">Model &ge; {(safeThreshold * 100).toFixed(0)}% + form &ge; 70%, non-Edge</p>
        </button>

        <button
          onClick={() => setActiveGroup('avoid')}
          className={`p-2.5 rounded-xl border text-left transition cursor-pointer ${
            activeGroup === 'avoid'
              ? 'bg-rose-950/70 border-rose-500 text-white shadow-md'
              : 'bg-[#0f1520] border-[#222d3e] text-[#8b97ac] hover:text-white'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-rose-400 flex items-center gap-1">
              <AlertCircle className="w-3 h-3 text-rose-400" /> Avoid
            </span>
            <span className="text-xs font-bold px-1.5 py-0.5 rounded bg-rose-950 text-rose-300 border border-rose-700">
              {groups.avoidPlays.length}
            </span>
          </div>
          <p className="text-[10px] text-[#8b97ac] mt-1">Rejected by form, μ, or model/odds gate</p>
        </button>

        <button
          onClick={() => setActiveGroup('all')}
          className={`p-2.5 rounded-xl border text-left transition cursor-pointer ${
            activeGroup === 'all'
              ? 'bg-purple-950/70 border-purple-500 text-white shadow-md'
              : 'bg-[#0f1520] border-[#222d3e] text-[#8b97ac] hover:text-white'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-purple-300 flex items-center gap-1">
              <ArrowUpDown className="w-3 h-3 text-purple-400" /> All Plays
            </span>
            <span className="text-xs font-bold px-1.5 py-0.5 rounded bg-[#182232] text-white border border-[#222d3e]">
              {marketFilteredPlays.length}
            </span>
          </div>
          <p className="text-[10px] text-[#8b97ac] mt-1">All priced plays ({marketFilter === 'all' ? 'every market' : marketFilter})</p>
        </button>
      </div>

      {/* Focused EDGE Paper Trial Toggle (visible when EDGE tab selected) */}
      {activeGroup === 'edge' && (
        <div className="flex items-center justify-between gap-2 bg-[#0b0f14] px-3 py-2 rounded-xl border border-emerald-500/40 text-xs">
          <div className="flex items-center gap-2">
            <span className="text-[11px] text-[#8b97ac] uppercase font-bold">EDGE View:</span>
            <div className="flex items-center gap-1 bg-[#121824] p-0.5 rounded-lg border border-[#222d3e]">
              <button
                onClick={() => setEdgeView('full')}
                className={`px-2.5 py-1 text-[11px] font-mono rounded transition cursor-pointer ${
                  edgeView === 'full' ? 'bg-emerald-600 text-white font-bold' : 'text-[#8b97ac] hover:text-white'
                }`}
              >
                Full EDGE ({groups.edgePlays.length})
              </button>
              <button
                onClick={() => setEdgeView('focused')}
                className={`px-2.5 py-1 text-[11px] font-mono rounded transition cursor-pointer flex items-center gap-1 ${
                  edgeView === 'focused' ? 'bg-emerald-500 text-slate-950 font-bold' : 'text-[#8b97ac] hover:text-white'
                }`}
              >
                <span>Focused EDGE (Trial)</span>
                <span className="px-1 py-0.2 rounded text-[10px] bg-slate-950/40 text-emerald-300 font-bold">
                  {focusedEdgePlays.length}
                </span>
              </button>
            </div>
          </div>
          <span className="text-[10px] text-[#8b97ac] hidden sm:inline">
            {edgeView === 'focused' ? 'Predeclared ranking: EV ($p·d - 1$) descending, model %, stable ID, max 1 per game/market.' : 'Full list of all plays clearing EDGE gates.'}
          </span>
        </div>
      )}

      </>}
      {sport==='nhl'&&<div className="text-sm text-cyan-200 font-bold">{historical?'Original daily card · all groups':'Players in this pool'} · {displayedList.length}
        {!historical&&<p className="font-normal text-xs text-slate-400">The ticket ranks combinations by estimated joint probability. A high single-player EV can rank differently. SAFE still carries risk.</p>}
      </div>}
      {/* Plays List Preview */}
      {displayedList.length === 0 ? (
        <div className="p-4 text-center text-xs text-[#556277] bg-[#0f1520] rounded-xl border border-[#222d3e]">
          No plays qualify for the selected group.
        </div>
      ) : (
        <div className="max-h-96 overflow-y-auto space-y-1.5 pr-1 text-xs">
          {displayedList.map(p => {
            const edgeColor = getEdgeColorClass(p.edge, p.hasMarket);
            const sideStr = p.side.toUpperCase();
            const prob = probOf(p);
            const pricing = calculateContractPricing(p.pWin ?? prob*(1-(p.pPush ?? 0)), p.odds,p.pPush??0);
            const isAdded = ticketAdded === p.id;
            const unit = p.unit || '';
            const l5 = p.form?.l5;
            const l10 = p.form?.l10;
            const l5Str = l5 && l5.games > 0 && l5.hitRatePct != null
              ? `L5 ${Math.round(l5.hitRatePct)}% (${l5.hits}/${l5.games} · avg ${l5.avgStat}${unit ? ` ${unit}` : ''})`
              : 'L5 —';
            const l10Str = l10 && l10.games > 0 && l10.hitRatePct != null
              ? `L10 ${Math.round(l10.hitRatePct)}% (${l10.hits}/${l10.games} · avg ${l10.avgStat}${unit ? ` ${unit}` : ''})`
              : 'L10 —';
            const fightsForm = p.formWarning ?? isFormFightingLean(p.form, sideStr, p.line);
            const potdMatch = Boolean(p.isPotd || isMatchingPotd(p, pickOfTheDay));
            const gateReason = (p as DecoratedPlay)._gateReason;
            const bothStrong = (p as DecoratedPlay)._bothStrong;

            return (
              <div
                key={p.id}
                onClick={() => onSelectPlay?.(p)}
                className={`p-2.5 rounded-xl flex flex-col gap-1.5 transition ${
                  potdMatch
                    ? 'bg-amber-950/20 border border-amber-500/70 hover:border-amber-400'
                    : 'bg-[#0f1520] border border-[#222d3e] hover:border-slate-500'
                } ${onSelectPlay ? 'cursor-pointer' : ''}`}
              >
                {!historical&&sport==='nhl'&&ticketIds.includes(String(p.id))&&<strong className="text-cyan-300">On ticket · leg {ticketIds.indexOf(String(p.id))+1}</strong>}
                {/* Primary Row */}
                <div className="flex items-center justify-between gap-2 flex-wrap sm:flex-nowrap">
                  <div className="flex items-center gap-2 flex-wrap min-w-0">
                    {potdMatch && (
                      <span
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-400 text-slate-950 shrink-0"
                        title="Pick of the Day — Highest EV play clearing form and model gates"
                      >
                        <Crown className="w-3 h-3 fill-current" /> POTD
                      </span>
                    )}
                    <span className="font-bold text-white truncate">{p.player}</span>
                    <span className="text-[10px] text-[#8b97ac] shrink-0">
                      {p.team} {p.opp && p.opp !== 'TBD' ? `vs ${p.opp}` : 'vs TBD'}
                    </span>
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#182232] text-cyan-300 shrink-0">
                      {p.marketLabel || p.market}
                    </span>
                    {bothStrong && !gateReason && (
                      <span className="text-[9.5px] px-1.5 py-0.5 rounded bg-emerald-950/80 text-emerald-300 border border-emerald-700 font-bold shrink-0">
                        L5+L10 ≥70%
                      </span>
                    )}
                    {gateReason && (
                      <span className="text-[9.5px] px-1.5 py-0.5 rounded bg-rose-950/80 text-rose-300 border border-rose-700 font-semibold shrink-0">
                        {gateReason}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2.5 shrink-0 flex-wrap sm:flex-nowrap justify-end">
                    <span className={`px-2 py-0.5 rounded font-bold text-[11px] ${
                      sideStr === 'OVER' ? 'text-emerald-400 bg-emerald-950/60 border border-emerald-700/50' : 'text-orange-400 bg-orange-950/60 border border-orange-700/50'
                    }`}>
                      {sideStr} {p.line}
                    </span>
                    <span className="text-white font-bold min-w-[42px] text-right font-mono">
                      {p.odds != null ? fmtAmerican(p.odds) : '—'}
                    </span>
                    {p.modelMu != null && (
                      <span className="text-sky-400 font-mono text-[11px] min-w-[48px] text-right" title="Model Expected Mean (μ)">
                        μ {p.modelMu >= 10 ? p.modelMu.toFixed(1) : p.modelMu.toFixed(2)}
                      </span>
                    )}
                    <span className="text-[#8b97ac] min-w-[45px] text-right font-mono">
                      {(prob * 100).toFixed(1)}%
                    </span>
                    <span className={`min-w-[58px] text-right font-mono ${edgeColor}`}>
                      {p.edge != null && Number.isFinite(p.edge) && Math.abs(p.edge) <= 50
                        ? `${p.edge >= 0 ? '+' : ''}${p.edge.toFixed(1)}pp`
                        : '—'}
                    </span>
                    {(p as DecoratedPlay).result && (
                      <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider shrink-0 font-mono ${
                        (p as DecoratedPlay).result === 'HIT'
                          ? 'bg-emerald-950 text-emerald-300 border border-emerald-500/60'
                          : (p as DecoratedPlay).result === 'MISS'
                          ? 'bg-rose-950 text-rose-300 border border-rose-500/60'
                          : 'bg-[#182232] text-[#8b97ac] border border-[#222d3e]'
                      }`}>
                        {(p as DecoratedPlay).result === 'HIT' ? `WON (${(p as DecoratedPlay).actual ?? '—'})` : (p as DecoratedPlay).result === 'MISS' ? `LOST (${(p as DecoratedPlay).actual ?? '—'})` : (p as DecoratedPlay).result}
                      </span>
                    )}

                    {/* Add to Ticket Action Button */}
                    {onAddToTicket && !historical && p.odds != null && (
                      <button
                        onClick={e => {
                          e.stopPropagation();
                          handleTicketAdd(p);
                        }}
                        className={`px-2 py-0.5 rounded text-[10px] font-mono font-semibold transition cursor-pointer flex items-center gap-1 border ${
                          isAdded
                            ? 'bg-emerald-950 text-emerald-300 border-emerald-500'
                            : 'bg-[#182232] hover:bg-[#202d42] text-cyan-300 border-[#222d3e]'
                        }`}
                        title="Send this leg into Ticket Builder"
                      >
                        {isAdded ? <Check className="w-3 h-3 text-emerald-400" /> : <Plus className="w-3 h-3 text-cyan-400" />}
                        <span>{isAdded ? 'Added' : 'Ticket'}</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Contract Pricing & Book Breakdown */}
                {p.odds != null && (
                  <div className="pt-1 border-t border-[#1a2333]/60 flex items-center justify-between gap-2 text-[10px] font-mono text-[#8b97ac] flex-wrap">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-slate-300 font-semibold">
                        Book: <span className="text-cyan-300 font-mono">{(p as any).sportsbook || (p as any).book || 'Unknown book'}</span>
                      </span>
                      <span className="text-[#3b4758]">·</span>
                      <span>
                        Odds: <span className="text-white font-bold">{fmtAmerican(p.odds)}</span>
                      </span>
                      <span className="text-[#3b4758]">·</span>
                      <span>
                        BE: <span className="text-slate-300 font-mono">{pricing.breakEvenProb != null ? `${(pricing.breakEvenProb * 100).toFixed(1)}%` : '—'}</span>
                      </span>
                      <span className="text-[#3b4758]">·</span>
                      <span>
                        Edge (vs BE): <span className={`font-bold ${pricing.edgeBreakEven != null && pricing.edgeBreakEven > 0 ? 'text-emerald-400' : 'text-[#8b97ac]'}`}>
                          {pricing.edgeBreakEven != null ? `${pricing.edgeBreakEven >= 0 ? '+' : ''}${pricing.edgeBreakEven.toFixed(1)}pp` : '—'}
                        </span>
                      </span>
                      <span className="text-[#3b4758]">·</span>
                      <span>
                        EV: <span className={`font-bold ${pricing.ev != null && pricing.ev > 0 ? 'text-emerald-300' : 'text-slate-400'}`}>
                          {pricing.ev != null ? `${pricing.ev >= 0 ? '+' : ''}${pricing.ev.toFixed(2)}u` : '—'}
                        </span>
                      </span>
                    </div>
                    {pricing.decimalPrice != null && (
                      <span className="text-[#556277] text-[9.5px]">
                        dec: {pricing.decimalPrice.toFixed(2)}
                      </span>
                    )}
                  </div>
                )}

                {sport==='nhl'&&p.engineReason&&<p className="text-xs text-slate-300">{p.engineReason}</p>}
                {/* Compact Form Line under primary row */}
                <div className={`pt-1 border-t border-[#1a2333]/80 flex items-center justify-between gap-2 text-[10.5px] font-mono select-none ${
                  fightsForm ? 'text-amber-400/90' : 'text-[#8b97ac]'
                }`}>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className={fightsForm ? 'text-amber-300/90' : 'text-slate-300'}>
                      {l5Str}
                    </span>
                    <span className="text-[#3b4758]">·</span>
                    <span className={fightsForm ? 'text-amber-300/90' : 'text-slate-300'}>
                      {l10Str}
                    </span>

                    {fightsForm && (
                      <span className="text-[9.5px] px-1.5 py-0.2 rounded bg-amber-950/70 text-amber-300 border border-amber-800/80 font-medium">
                        ⚠️ Form fights lean
                      </span>
                    )}

                    {p.form?.oppBadge && (
                      <span className={`text-[9.5px] px-1.5 py-0.2 rounded border font-semibold ${
                        p.form.oppBadge.includes('Soft')
                          ? 'bg-emerald-950/60 text-emerald-300 border-emerald-800'
                          : 'bg-rose-950/60 text-rose-300 border-rose-800'
                      }`}>
                        {p.form.oppBadge}
                      </span>
                    )}

                    {p.form?.minutesTrend && (
                      <span className={`text-[9.5px] px-1.5 py-0.2 rounded border font-semibold ${
                        p.form.minutesTrend.direction === 'up'
                          ? 'bg-emerald-950/60 text-emerald-300 border-emerald-800'
                          : 'bg-amber-950/60 text-amber-300 border-amber-800'
                      }`}>
                        {p.form.minutesTrend.text}
                      </span>
                    )}
                  </div>

                  {p.form?.whyThisLean && (
                    <span className="hidden md:inline text-[10px] text-[#6b798e] italic truncate max-w-xs" title={p.form.whyThisLean}>
                      {p.form.whyThisLean}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {sport==='nhl'&&!historical&&!!groups.avoidPlays.length&&<details className="text-xs text-slate-400">
        <summary className="cursor-pointer">Excluded from recommendations · {groups.avoidPlays.length}</summary>
        {groups.avoidPlays.map(p=><p className="py-1" key={p.id}>{p.player} · {p.market} {p.side} {p.line} · {p.sportsbook?.toLowerCase()!=='bet99'?'BET99 price unverified':p._gateReason||p.engineReason}</p>)}
      </details>}
      </div>
      {ticketsOpen&&<>
        <div className="flex gap-3 text-xs text-slate-300 items-center">
          <label>Period <select className="bg-slate-900 p-2" value={scope} onChange={e=>setScope(e.target.value as typeof scope)}>
            <option value="today">Selected date</option><option value="7d">7 days ending {todayStr}</option><option value="all">All dates</option>
          </select></label>
          <label>Market <select className="bg-slate-900 p-2" value={marketFilter} onChange={e=>setMarketFilter(e.target.value)}>
            <option value="all">All</option><option value="shots">Shots only</option><option value="points">Points only</option>
          </select></label>
        </div>
        <SelectorResults date={todayStr} scope={scope} market={marketFilter}/>
      </>}
      <div className={sport==='nhl'&&resultTab!=='singles'?'hidden':''}>
      {/* Picker Performance Section */}
      <div className="bg-[#0b0f14] p-3 rounded-xl border border-[#222d3e] space-y-2 mt-2">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#222d3e] pb-2">
          <div
            onClick={() => {
              setInspectBucket('all');
              setIsInspectionOpen(true);
            }}
            className="flex items-center gap-1.5 cursor-pointer group"
            title="Click to view all graded plays across this sport or all models"
          >
            <Trophy className="w-3.5 h-3.5 text-amber-400 group-hover:scale-110 transition" />
            <span className="text-xs font-bold text-white uppercase tracking-wide group-hover:text-amber-300 transition flex items-center gap-1">
              {sport==='nhl'?'NHL picker results':'Picker Performance (Self-Graded from Official Box Scores)'}
            </span>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {lastSweep && (
              <span className="text-[11px] font-mono text-[#8b97ac] bg-[#121824] px-2.5 py-1 rounded-lg border border-[#222d3e]">
                Daily pick sweep · <span className="text-cyan-300 font-bold">{new Date(lastSweep.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                {' · '}graded <span className="text-emerald-300 font-bold">{lastSweep.totalGraded}</span>
                {' · '}still pending <span className={`font-bold ${liveStillPending > 0 ? 'text-amber-300' : 'text-emerald-300'}`}>{liveStillPending}</span>
                {lastSweep.dates?.length ? ` · dates: [${lastSweep.dates.slice(0, 4).join(', ')}${lastSweep.dates.length > 4 ? `, +${lastSweep.dates.length - 4}` : ''}]` : ''}
                {liveStillPending === 0 ? ' · daily cards settled' : ''}
              </span>
            )}

            {/* Scope Controls */}
            <div className="flex items-center gap-1 bg-[#121824] p-0.5 rounded-lg border border-[#222d3e]">
              <button
                onClick={() => setScope('today')}
                className={`px-2 py-0.5 text-[11px] font-mono rounded transition cursor-pointer ${
                  scope === 'today' ? 'bg-cyan-500 text-slate-950 font-bold' : 'text-[#8b97ac] hover:text-white'
                }`}
              >
                {sport==='nhl'?'Selected day':'Today'}
              </button>
              <button
                onClick={() => setScope('7d')}
                className={`px-2 py-0.5 text-[11px] font-mono rounded transition cursor-pointer ${
                  scope === '7d' ? 'bg-cyan-500 text-slate-950 font-bold' : 'text-[#8b97ac] hover:text-white'
                }`}
              >
                Last 7 Days
              </button>
              <button
                onClick={() => setScope('all')}
                className={`px-2 py-0.5 text-[11px] font-mono rounded transition cursor-pointer ${
                  scope === 'all' ? 'bg-cyan-500 text-slate-950 font-bold' : 'text-[#8b97ac] hover:text-white'
                }`}
              >
                Cumulative
              </button>
            </div>

            {/* Inspect Button */}
            <button
              onClick={() => {
                setInspectBucket('all');
                setIsInspectionOpen(true);
              }}
              className="px-2.5 py-1 text-[11px] font-mono rounded-lg bg-[#182232] hover:bg-[#202d42] border border-cyan-500/40 text-cyan-300 flex items-center gap-1.5 transition cursor-pointer shadow-sm"
              title="Click to inspect all tracked plays and box score results"
            >
              <Eye className="w-3.5 h-3.5 text-cyan-400" />
              <span>Inspect Plays</span>
            </button>

            <button
              onClick={handleCopyResults}
              className="px-2.5 py-1 text-[11px] font-mono rounded-lg bg-[#182232] border border-[#222d3e] text-cyan-300 flex items-center gap-1.5 cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" /> Copy Results
            </button>

            {/* Export Buttons */}
            <button
              onClick={() => handleExportGameByGame(sportKey)}
              className="px-2.5 py-1 text-[11px] font-mono rounded-lg bg-[#182232] hover:bg-[#202d42] border border-[#222d3e] hover:border-slate-500 text-[#8b97ac] hover:text-white flex items-center gap-1.5 transition cursor-pointer shadow-sm"
              title="Export game-by-game performance summary CSV"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400" />
              <span>Game-by-Game</span>
            </button>
            <button
              onClick={() => handleExportFull(sportKey)}
              className="px-2.5 py-1 text-[11px] font-mono rounded-lg bg-[#182232] hover:bg-[#202d42] border border-[#222d3e] hover:border-slate-500 text-[#8b97ac] hover:text-white flex items-center gap-1.5 transition cursor-pointer shadow-sm"
              title="Export complete row-by-row dataset CSV for reference"
            >
              <Download className="w-3.5 h-3.5 text-cyan-400" />
              <span>Full Dataset</span>
            </button>
          </div>
        </div>

        {summaryFallback && (
          <div>
            <label className="block text-xs text-cyan-300">
              Select and copy your picker results
              <textarea readOnly value={summaryFallback} onFocus={event => event.target.select()}
                className="w-full h-28 bg-[#121824] text-white text-xs p-2" />
            </label>
            <button onClick={() => setSummaryFallback(null)} className="text-xs text-cyan-300">Close</button>
          </div>
        )}
        {sport==='nhl'&&resultTab==='singles'&&<>
          <h3 className="text-sm font-bold text-white">Individual picks · original daily cards</h3>
          <p className="text-xs text-slate-400">Daily records track the first saved board. Saved lists are shown under Parlay results and included in Full Dataset. Historical samples are excluded from performance. Legacy sample rows are marked separately in Full Dataset.</p>
        </>}
        {/* 3 Interactive Metric Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
          <div
            onClick={() => {
              setInspectBucket('edge');
              setIsInspectionOpen(true);
            }}
            className="bg-[#121824] p-2.5 rounded-lg border border-[#222d3e] hover:border-emerald-500/70 hover:bg-[#141d2b] transition cursor-pointer group"
            title="Click to view all Edge Plays"
          >
            <div className="flex items-center justify-between text-[#8b97ac] text-[10px] uppercase font-bold">
              <span className="text-emerald-400 flex items-center gap-1 group-hover:text-emerald-300">
                <Flame className="w-3 h-3 text-emerald-400" /> Edge Bucket
              </span>
              <span className="text-[10px] text-cyan-400 opacity-80 group-hover:opacity-100">View plays &rarr;</span>
            </div>
            <div className="flex items-baseline gap-2 mt-1">
              <span className={`text-lg font-bold font-mono ${perf.edge.hitRate !== null && perf.edge.hitRate >= 52.4 ? 'text-emerald-400' : 'text-white'}`}>
                {perf.edge.hitRate !== null ? `${perf.edge.hitRate.toFixed(1)}%` : '—'}
              </span>
              <span className="text-[11px] text-[#556277] font-mono">
                {perf.edge.hits}W - {perf.edge.misses}L ({perf.edge.decided} decided)
              </span>
            </div>
            {perf.edge.pending > 0 && (
              <span className="text-[10px] text-amber-400/90 block mt-0.5 font-mono">
                {perf.edge.pending} pending game(s)
              </span>
            )}
          </div>

          <div
            onClick={() => {
              setInspectBucket('safe');
              setIsInspectionOpen(true);
            }}
            className="bg-[#121824] p-2.5 rounded-lg border border-[#222d3e] hover:border-cyan-500/70 hover:bg-[#141d2b] transition cursor-pointer group"
            title="Click to view all Safe Plays"
          >
            <div className="flex items-center justify-between text-[#8b97ac] text-[10px] uppercase font-bold">
              <span className="text-cyan-400 flex items-center gap-1 group-hover:text-cyan-300">
                <ShieldCheck className="w-3 h-3 text-cyan-400" /> Safe Bucket
              </span>
              <span className="text-[10px] text-cyan-400 opacity-80 group-hover:opacity-100">View plays &rarr;</span>
            </div>
            <div className="flex items-baseline gap-2 mt-1">
              <span className={`text-lg font-bold font-mono ${perf.safe.hitRate !== null && perf.safe.hitRate >= (safeThreshold * 100) ? 'text-cyan-400' : 'text-white'}`}>
                {perf.safe.hitRate !== null ? `${perf.safe.hitRate.toFixed(1)}%` : '—'}
              </span>
              <span className="text-[11px] text-[#556277] font-mono">
                {perf.safe.hits}W - {perf.safe.misses}L ({perf.safe.decided} decided)
              </span>
            </div>
            {perf.safe.pending > 0 && (
              <span className="text-[10px] text-amber-400/90 block mt-0.5 font-mono">
                {perf.safe.pending} pending game(s)
              </span>
            )}
          </div>

          <div
            onClick={() => {
              setInspectBucket('avoid');
              setIsInspectionOpen(true);
            }}
            className="bg-[#121824] p-2.5 rounded-lg border border-[#222d3e] hover:border-rose-500/70 hover:bg-[#141d2b] transition cursor-pointer group"
            title="Click to view all Avoid Plays"
          >
            <div className="flex items-center justify-between text-[#8b97ac] text-[10px] uppercase font-bold">
              <span className="text-rose-400 flex items-center gap-1 group-hover:text-rose-300">
                <AlertCircle className="w-3 h-3 text-rose-400" /> Avoid Bucket
              </span>
              <span className="text-[10px] text-cyan-400 opacity-80 group-hover:opacity-100">View plays &rarr;</span>
            </div>
            <div className="flex items-baseline gap-2 mt-1">
              <span className="text-lg font-bold font-mono text-[#8b97ac]">
                {perf.avoid.hitRate !== null ? `${perf.avoid.hitRate.toFixed(1)}%` : '—'}
              </span>
              <span className="text-[11px] text-[#556277] font-mono">
                {perf.avoid.hits}W - {perf.avoid.misses}L ({perf.avoid.decided} decided)
              </span>
            </div>
            {perf.avoid.pending > 0 ? (
              <span className="text-[10px] text-amber-400/90 block mt-0.5 font-mono">
                {perf.avoid.pending} pending game(s)
              </span>
            ) : (
              <span className="text-[10px] text-[#556277] block mt-0.5">
                Filtered due to negative edge or low probability
              </span>
            )}
          </div>
        </div>

        <div className="text-[10px] text-[#556277] flex items-center justify-between flex-wrap gap-1 pt-1">
          <span>Click any bucket card above to inspect individual plays &amp; box scores</span>
          <span>Deep audit (MAE, calibration) in History &amp; Calibration</span>
        </div>
      </div>

      </div>
      {/* Picker Performance Audit & Plays Modal */}
      {isInspectionOpen && (
        <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
          <div className="bg-[#0f1520] border border-[#222d3e] rounded-2xl w-full max-w-4xl max-h-[90vh] flex flex-col font-mono shadow-2xl overflow-hidden">
            {/* Modal Header */}
            <div className="flex items-center justify-between p-4 border-b border-[#222d3e] bg-[#121824]">
              <div className="flex items-center gap-2">
                <Trophy className="w-5 h-5 text-amber-400" />
                <div>
                  <h3 className="text-sm font-bold text-white uppercase tracking-wider">
                    Picker Performance Audit &amp; Tracked Plays
                  </h3>
                  <p className="text-[11px] text-[#8b97ac]">
                    Individual plays frozen into daily picker cards and self-graded against official box scores
                  </p>
                </div>
              </div>
              <button
                onClick={() => setIsInspectionOpen(false)}
                className="p-1.5 rounded-lg text-[#8b97ac] hover:text-white hover:bg-[#1a2333] transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Controls & Filters */}
            <div className="p-3 bg-[#0b0f14] border-b border-[#222d3e] flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2 flex-wrap">
                {/* Model / Sport Selector */}
                <div className="flex items-center gap-1 bg-[#121824] p-0.5 rounded-lg border border-[#222d3e]">
                  <button
                    onClick={() => setInspectSport('current')}
                    className={`px-2.5 py-1 text-xs font-mono rounded transition cursor-pointer ${
                      inspectSport === 'current' ? 'bg-cyan-500 text-slate-950 font-bold' : 'text-[#8b97ac] hover:text-white'
                    }`}
                  >
                    {sportLabel.toUpperCase()} Only
                  </button>
                  <button
                    onClick={() => setInspectSport('all')}
                    className={`px-2.5 py-1 text-xs font-mono rounded transition cursor-pointer ${
                      inspectSport === 'all' ? 'bg-cyan-500 text-slate-950 font-bold' : 'text-[#8b97ac] hover:text-white'
                    }`}
                  >
                    All Models (Cross-Sport)
                  </button>
                </div>

                {/* Bucket Filter */}
                <div className="flex items-center gap-1 bg-[#121824] p-0.5 rounded-lg border border-[#222d3e]">
                  <button
                    onClick={() => setInspectBucket('all')}
                    className={`px-2 py-1 text-[11px] rounded transition cursor-pointer ${
                      inspectBucket === 'all' ? 'bg-purple-600 text-white font-bold' : 'text-[#8b97ac] hover:text-white'
                    }`}
                  >
                    All Buckets
                  </button>
                  <button
                    onClick={() => setInspectBucket('edge')}
                    className={`px-2 py-1 text-[11px] rounded transition cursor-pointer ${
                      inspectBucket === 'edge' ? 'bg-emerald-600 text-white font-bold' : 'text-[#8b97ac] hover:text-white'
                    }`}
                  >
                    Edge
                  </button>
                  <button
                    onClick={() => setInspectBucket('safe')}
                    className={`px-2 py-1 text-[11px] rounded transition cursor-pointer ${
                      inspectBucket === 'safe' ? 'bg-cyan-600 text-white font-bold' : 'text-[#8b97ac] hover:text-white'
                    }`}
                  >
                    Safe
                  </button>
                  <button
                    onClick={() => setInspectBucket('avoid')}
                    className={`px-2 py-1 text-[11px] rounded transition cursor-pointer ${
                      inspectBucket === 'avoid' ? 'bg-rose-600 text-white font-bold' : 'text-[#8b97ac] hover:text-white'
                    }`}
                  >
                    Avoid
                  </button>
                </div>

                {/* Outcome Result Filter */}
                <select
                  value={inspectResult}
                  onChange={e => setInspectResult(e.target.value as any)}
                  className="bg-[#182232] text-white font-mono text-xs border border-[#222d3e] rounded-lg px-2.5 py-1 outline-none cursor-pointer"
                >
                  <option value="all">All Outcomes</option>
                  <option value="HIT">Won (Hits)</option>
                  <option value="MISS">Lost (Misses)</option>
                  <option value="PENDING">Pending (Live/Upcoming)</option>
                  <option value="PUSH">Pushes</option>
                  <option value="VOID">Voids (DNP)</option>
                </select>

                {/* Market Filter */}
                <select
                  value={inspectMarket}
                  onChange={e => setInspectMarket(e.target.value)}
                  className="bg-[#182232] text-cyan-300 font-mono text-xs border border-[#222d3e] rounded-lg px-2.5 py-1 outline-none cursor-pointer"
                >
                  <option value="all">All Markets</option>
                  <option value="shots">NHL Shots</option>
                  <option value="points">NHL Points / NBA PTS</option>
                  <option value="assists">NBA Assists</option>
                  <option value="rebounds">NBA Rebounds</option>
                  <option value="pra">NBA PRA</option>
                  <option value="threes">NBA 3PM</option>
                  <option value="receptions">NFL Receptions</option>
                </select>

                {/* POTD Only Toggle */}
                <button
                  onClick={() => setInspectPotdOnly(v => !v)}
                  className={`px-2.5 py-1 text-[11px] rounded-lg border flex items-center gap-1 transition cursor-pointer ${
                    inspectPotdOnly
                      ? 'bg-amber-400 text-slate-950 border-amber-300 font-bold'
                      : 'bg-[#121824] text-amber-300 border-[#222d3e] hover:border-amber-500/50'
                  }`}
                >
                  <Crown className="w-3 h-3" /> POTD Only
                </button>

                {/* View Mode: Tracked Plays vs Game-by-Game Rollups */}
                <div className="flex items-center gap-1 bg-[#121824] p-0.5 rounded-lg border border-[#222d3e]">
                  <button
                    onClick={() => setInspectView('plays')}
                    className={`px-2 py-1 text-[11px] rounded transition cursor-pointer ${
                      inspectView === 'plays' ? 'bg-cyan-600 text-white font-bold' : 'text-[#8b97ac] hover:text-white'
                    }`}
                  >
                    Play-by-Play
                  </button>
                  <button
                    onClick={() => setInspectView('gbg')}
                    className={`px-2 py-1 text-[11px] rounded transition cursor-pointer ${
                      inspectView === 'gbg' ? 'bg-cyan-600 text-white font-bold' : 'text-[#8b97ac] hover:text-white'
                    }`}
                  >
                    Game Rollups
                  </button>
                </div>
              </div>

              {/* Modal Export and Grade Actions */}
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  onClick={() => handleExportGameByGame(inspectSport === 'current' ? sport : 'all')}
                  className="px-2.5 py-1 rounded-lg bg-[#182232] hover:bg-[#202d42] border border-[#222d3e] hover:border-slate-500 text-[#8b97ac] hover:text-white text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer"
                  title="Export game summaries for the selected sport and date range"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Game-by-Game CSV</span>
                </button>
                <button
                  onClick={() => handleExportFull(inspectSport === 'current' ? sport : 'all')}
                  className="px-2.5 py-1 rounded-lg bg-[#182232] hover:bg-[#202d42] border border-[#222d3e] hover:border-slate-500 text-[#8b97ac] hover:text-white text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer"
                  title="Export all player rows for the selected sport and date range"
                >
                  <Download className="w-3.5 h-3.5 text-cyan-400" />
                  <span>Full Dataset CSV</span>
                </button>

                {/* Grade Trigger Button */}
                <button
                  onClick={async () => {
                    setGradingBusy(true);
                    try {
                      if (onTriggerGrade) {
                        await onTriggerGrade();
                      }
                      await sweepPendingPickerGrades({ force: true, manual: true });
                      setLastSweep(getLastSweepMeta());
                    } finally {
                      setGradingBusy(false);
                    }
                  }}
                  disabled={gradingBusy}
                  className="px-3 py-1 rounded-lg bg-emerald-950 hover:bg-emerald-900 border border-emerald-500 text-emerald-300 text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                  title="Grade all pending plays against official box scores right now"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${gradingBusy ? 'animate-spin' : ''}`} />
                  <span>{gradingBusy ? 'Grading Live…' : 'Grade Pending Now'}</span>
                </button>
              </div>
            </div>

            {/* Modal Stats Bar */}
            {(() => {
              const currentActivePerf = inspectSport === 'all'
                ? getAllSportsPickerPerformance(scope, todayStr, inspectMarket)
                : getPickerPerformance(sport, scope, todayStr, inspectMarket);
              const targetBucket = inspectBucket === 'edge' ? currentActivePerf.edge
                : inspectBucket === 'safe' ? currentActivePerf.safe
                : inspectBucket === 'avoid' ? currentActivePerf.avoid
                : {
                    hits: currentActivePerf.edge.hits + currentActivePerf.safe.hits,
                    misses: currentActivePerf.edge.misses + currentActivePerf.safe.misses,
                    voids: currentActivePerf.edge.voids + currentActivePerf.safe.voids,
                    pending: currentActivePerf.edge.pending + currentActivePerf.safe.pending,
                    decided: currentActivePerf.edge.decided + currentActivePerf.safe.decided,
                    hitRate: (currentActivePerf.edge.decided + currentActivePerf.safe.decided) > 0
                      ? parseFloat((((currentActivePerf.edge.hits + currentActivePerf.safe.hits) / (currentActivePerf.edge.decided + currentActivePerf.safe.decided)) * 100).toFixed(1))
                      : null
                  };

              return (
                <div className="px-4 py-2 bg-[#121824] border-b border-[#222d3e] flex items-center justify-between text-xs flex-wrap gap-2">
                  <div className="flex items-center gap-3 flex-wrap">
                    <span className="text-[#8b97ac]">
                      Scope: <strong className="text-white uppercase">{scope}</strong> ({inspectSport === 'all' ? 'All Models' : sportLabel})
                    </span>
                    <span className="text-[#8b97ac]">
                      Win Rate: <strong className="text-emerald-400">{targetBucket.hitRate !== null ? `${targetBucket.hitRate}%` : '—'}</strong>
                    </span>
                    <span className="text-[#8b97ac]">
                      Record: <strong className="text-white">{targetBucket.hits}W - {targetBucket.misses}L</strong> ({targetBucket.decided} decided)
                    </span>
                    {currentActivePerf.potd && currentActivePerf.potd.decided + currentActivePerf.potd.pending > 0 && (
                      <span className="text-amber-300 flex items-center gap-1">
                        <Crown className="w-3 h-3 text-amber-400" />
                        POTD: <strong>{currentActivePerf.potd.hits}W-{currentActivePerf.potd.misses}L</strong>
                        {currentActivePerf.potd.hitRate !== null ? ` (${currentActivePerf.potd.hitRate}%)` : ''}
                      </span>
                    )}
                    {targetBucket.pending > 0 && (
                      <span className="text-amber-400 font-bold">
                        {targetBucket.pending} pending
                      </span>
                    )}
                  </div>
                  <span className="text-[11px] text-[#556277]">
                    Exclusive Edge &gt; Safe &gt; Avoid · Official box scores
                  </span>
                </div>
              );
            })()}

            {/* Scrollable Plays Table / Game-by-Game Rollups */}
            <div className="overflow-y-auto flex-1 p-3 space-y-2 max-h-[55vh]">
              {inspectView === 'gbg' ? (() => {
                const rollups = getSeededGameByGameRollups(inspectSport === 'all' ? 'all' : sport);
                if (rollups.length === 0) {
                  return (
                    <div className="p-8 text-center text-xs text-[#556277] bg-[#0b0f14] rounded-xl border border-[#222d3e]">
                      No seeded game-by-game rollups found for this filter.
                    </div>
                  );
                }
                return rollups.map((g, i) => (
                  <div
                    key={`${g.date}_${g.sport}_${g.matchup}_${i}`}
                    className="p-2.5 rounded-xl bg-[#0b0f14] border border-[#222d3e] flex items-center justify-between gap-3 flex-wrap text-xs"
                  >
                    <div className="flex items-center gap-2">
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#182232] text-cyan-300 border border-[#222d3e]">
                        {g.date} · {g.sport}
                      </span>
                      <span className="font-bold text-white">{g.matchup}</span>
                      <span className="text-[10px] text-[#8b97ac]">
                        {g.totalPlays} plays (Edge {g.edgePlays} · Safe {g.safePlays})
                      </span>
                    </div>
                    <div className="flex items-center gap-3 font-mono">
                      <span className="text-white">{g.hits}W - {g.misses}L</span>
                      <span className={`font-bold ${(g.winRatePct ?? 0) >= 55 ? 'text-emerald-400' : 'text-amber-300'}`}>
                        {g.winRatePct != null ? `${g.winRatePct.toFixed(1)}%` : '—'}
                      </span>
                    </div>
                  </div>
                ));
              })() : (() => {
                const playsList = getPickerPlaysForInspection(
                  inspectSport === 'all' ? 'all' : sport,
                  scope,
                  todayStr,
                  inspectBucket,
                  inspectResult,
                  inspectMarket,
                  inspectPotdOnly
                );

                if (playsList.length === 0) {
                  return (
                    <div className="p-8 text-center text-xs text-[#556277] bg-[#0b0f14] rounded-xl border border-[#222d3e]">
                      No tracked plays found matching the selected filters.
                    </div>
                  );
                }

                return playsList.map((p: InspectedPickerPlay, idx) => {
                  const sideStr = p.side.toUpperCase();
                  const isWon = p.result === 'HIT';
                  const isLost = p.result === 'MISS';
                  const isPush = p.result === 'PUSH';
                  const isVoid = p.result === 'VOID';
                  const isPending = p.result === null;

                  return (
                    <div
                      key={`${p.date}_${p.sport}_${p.id}_${idx}`}
                      className={`p-2.5 rounded-xl flex items-center justify-between gap-3 flex-wrap sm:flex-nowrap transition text-xs ${
                        p.isPotd
                          ? 'bg-amber-950/20 border border-amber-500/70 hover:border-amber-400'
                          : 'bg-[#0b0f14] border border-[#222d3e] hover:border-slate-600'
                      }`}
                    >
                      <div className="flex items-center gap-2 flex-wrap min-w-0">
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase bg-[#182232] text-cyan-300 border border-[#222d3e]">
                          {p.date} · {p.sport.toUpperCase()}
                        </span>
                        {p.isPotd && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-400 text-slate-950 inline-flex items-center gap-1">
                            <Crown className="w-3 h-3 fill-current" /> POTD
                          </span>
                        )}
                        <span className="font-bold text-white truncate">{p.player}</span>
                        <span className="text-[10px] text-[#8b97ac]">{p.team} vs {p.opp}</span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#182232] text-sky-300">
                          {p.marketLabel || p.market}
                        </span>

                        {p.isEdge && (
                          <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-emerald-950/80 text-emerald-300 border border-emerald-700">
                            EDGE
                          </span>
                        )}
                        {!p.isEdge && p.isSafe && (
                          <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-cyan-950/80 text-cyan-300 border border-cyan-700">
                            SAFE
                          </span>
                        )}
                        {p.isAvoid && (
                          <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-rose-950/80 text-rose-300 border border-rose-700">
                            AVOID
                          </span>
                        )}
                        {(p.formL5Pct != null || p.formL10Pct != null) && (
                          <span
                            className="px-1.5 py-0.5 rounded text-[9px] bg-[#182232] text-slate-300 border border-[#222d3e]"
                            title="Pre-game AT-LOCK form snapshot"
                          >
                            Lock {p.formL5Pct != null ? `L5 ${Math.round(p.formL5Pct)}%` : 'L5 —'} / {p.formL10Pct != null ? `L10 ${Math.round(p.formL10Pct)}%` : 'L10 —'}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-2.5 shrink-0 flex-wrap justify-end">
                        <span className={`px-2 py-0.5 rounded font-bold text-[11px] ${
                          sideStr === 'OVER'
                            ? 'text-emerald-400 bg-emerald-950/60 border border-emerald-700/50'
                            : 'text-orange-400 bg-orange-950/60 border border-orange-700/50'
                        }`}>
                          {sideStr} {p.line}
                        </span>

                        <span className="text-white font-bold min-w-[42px] text-right font-mono">
                          {p.odds != null ? fmtAmerican(p.odds) : '—'}
                        </span>

                        <span className="text-[#8b97ac] min-w-[45px] text-right font-mono">
                          {(p.prob * 100).toFixed(1)}%
                        </span>

                        <span className="min-w-[55px] text-right font-mono text-emerald-400">
                          {p.edge > 0 ? `+${p.edge.toFixed(1)}pp` : `${p.edge.toFixed(1)}pp`}
                        </span>

                        {/* Result Badge */}
                        <div className="min-w-[130px] text-right">
                          {isWon && (
                            <span className="px-2 py-1 rounded bg-emerald-950 text-emerald-300 border border-emerald-500 font-bold text-[11px] flex items-center gap-1 justify-end">
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                              <span>WON (Act: {p.actual})</span>
                            </span>
                          )}
                          {isLost && (
                            <span className="px-2 py-1 rounded bg-rose-950 text-rose-300 border border-rose-500 font-bold text-[11px] flex items-center gap-1 justify-end">
                              <XCircle className="w-3.5 h-3.5 text-rose-400" />
                              <span>LOST (Act: {p.actual})</span>
                            </span>
                          )}
                          {isPush && (
                            <span className="px-2 py-1 rounded bg-slate-900 text-slate-300 border border-slate-600 font-bold text-[11px]">
                              PUSH (Act: {p.actual})
                            </span>
                          )}
                          {isVoid && (
                            <span className="px-2 py-1 rounded bg-slate-900 text-[#8b97ac] border border-slate-700 text-[11px] flex items-center gap-1 justify-end">
                              <HelpCircle className="w-3.5 h-3.5 text-[#8b97ac]" />
                              <span>VOID (DNP)</span>
                            </span>
                          )}
                          {isPending && (
                            <span
                              className={`px-2 py-1 rounded text-[11px] flex items-center gap-1 justify-end font-semibold ${
                                p.date < todayStr
                                  ? 'bg-amber-950/90 text-amber-300 border border-amber-500/80'
                                  : 'bg-amber-950/60 text-amber-300 border border-amber-600/60'
                              }`}
                              title={
                                p.date < todayStr
                                  ? 'Game concluded or overnight; awaiting official box score release from league provider'
                                  : 'Game is live or scheduled later today'
                              }
                            >
                              <Clock className="w-3.5 h-3.5 text-amber-400" />
                              <span>{p.date < todayStr ? 'Box not ready' : 'PENDING'}</span>
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                });
              })()}
            </div>

            {/* Modal Footer */}
            <div className="p-3 bg-[#121824] border-t border-[#222d3e] flex items-center justify-between text-[11px] text-[#8b97ac] flex-wrap gap-2">
              <div className="flex items-center gap-2">
                <span>Snapshots freeze at board lock or odds import. Never reshuffled retrospectively.</span>
                {lastSweep && (
                  <span className="font-mono text-cyan-400">
                    · Last sweep: {new Date(lastSweep.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · graded {lastSweep.totalGraded} · still pending {liveStillPending}
                    {lastSweep.dates?.length ? ` · dates: [${lastSweep.dates.slice(0, 4).join(', ')}${lastSweep.dates.length > 4 ? `, +${lastSweep.dates.length - 4}` : ''}]` : ''}
                    {liveStillPending === 0 ? ' · daily cards settled' : ''}
                  </span>
                )}
              </div>
              <button
                onClick={() => setIsInspectionOpen(false)}
                className="px-3 py-1 rounded-lg bg-[#182232] hover:bg-[#202d42] text-white border border-[#222d3e] cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Clipboard Copy Toast */}
      {copyToast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-4 right-4 z-50 px-3.5 py-2 rounded-xl border shadow-xl font-mono text-xs flex items-center gap-2 ${
            copyToast.isEmpty
              ? 'bg-slate-900/95 border-amber-500/60 text-amber-200'
              : 'bg-emerald-950/95 border-emerald-500/70 text-emerald-200'
          }`}
        >
          {copyToast.isEmpty
            ? <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
            : <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />}
          <span>{copyToast.message}</span>
        </div>
      )}
    </div>
  );
};
