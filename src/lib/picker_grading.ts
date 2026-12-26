import {provenance,freshQuote} from './nhl_evidence';
import seedReview from '../data/nhl_seed_review.json';
/**
 * Gatekeep Sports Desk — Self-Grading Engine & Seeded History Ledger for Today's Plays Picker
 *
 * Requirements:
 * 1. Freeze membership in that day's exclusive Edge / Safe / Avoid snapshots at board lock or odds import.
 *    Strict precedence:
 *      a) EDGE: valid odds + valid edge + edge > 0 + prob >= 0.55
 *      b) else SAFE: valid odds + valid edge + prob >= safeThreshold
 *      c) else AVOID: no odds or below thresholds
 *    A play MUST appear in ONLY ONE bucket (Edge plays NEVER double-list under Safe).
 * 2. Persist POTD crown (`isPotd: true`) on snapshots so History displays the crowned play & outcome.
 * 3. Idempotent historical CSV seeding (`gatekeep_picker_seed_full_clean.csv` & `_game_by_game_clean.csv`)
 *    for decided NHL and NBA rows only — NEVER seed NFL picker history and NEVER wipe user snapshots.
 */

import { PlayItem } from '../components/common/TodaysPlaysSection';
import { CardRow } from './card_core';
import { PickOfTheDay } from './pick_of_the_day';
import { americanToDecimal } from './odds';
import { getTodayIsoDate } from './dates';
import { isSyntheticWeekCodeMatchup, normalizeNflTeam } from './nflverse';
import { normalizeNhlTeam, officialNhlResult, parseNhlBoxscore } from './nhl_data';
import { PlayerCardForm } from './player_card_form';
import { evaluatePlayFormGate } from './form_gates';
import {
  type SavedPickerSnapshot,
  type SavedPickerLeg,
  type SavedSnapshotFilterSettings,
  type OfficialPlayerOutcome,
  rankFocusedEdgePlays,
  calculateContractPricing,
  auditGradeConflict,
  gradeContractLeg,
  saveUserPickerSnapshot,
  getUserPickerSnapshot,
  listUserPickerSnapshots,
  deleteUserPickerSnapshot,
  formatLockTimeWithZone,
  resolveUserTimezone,
  migrateLegacyDailySnapshot,
  generateSnapshotId
} from './picker_contracts';

export type {
  SavedPickerSnapshot,
  SavedPickerLeg,
  SavedSnapshotFilterSettings,
  OfficialPlayerOutcome
};

export {
  rankFocusedEdgePlays,
  calculateContractPricing,
  auditGradeConflict,
  gradeContractLeg,
  saveUserPickerSnapshot,
  getUserPickerSnapshot,
  listUserPickerSnapshots,
  deleteUserPickerSnapshot,
  formatLockTimeWithZone,
  resolveUserTimezone,
  migrateLegacyDailySnapshot,
  generateSnapshotId
};

export interface GradedPickerPlay {
  originalBucket?: string;
  reportingBucket?: 'EDGE' | 'SAFE' | 'AVOID' | 'UNCLASSIFIED';
  id: string | number;
  player: string;
  team: string;
  opp: string;
  market: string;
  marketLabel?: string;
  side: 'OVER' | 'UNDER' | 'over' | 'under';
  line: number;
  odds: number | null;
  prob: number;
  edge: number;
  modelMu?: number;
  isEdge: boolean;
  isSafe: boolean;
  isAvoid: boolean;
  isPotd?: boolean;
  matchup?: string;
  result: 'HIT' | 'MISS' | 'PUSH' | 'VOID' | null;
  actual: number | null;
  playerId?: string | number;
  gameId?: string;
  overOdds?: number | null;
  underOdds?: number | null;
  bothOdds?: {
    overOdds: number | null;
    underOdds: number | null;
  };
  sportsbook?: string;
  book?: string;
  quoteTime?: string;
  inputsSource?: string;
  inputs?: string;
  availability?: string;
  avail?: string;
  dispersion?: number | null;
  r?: number | null;
  pWin?: number;
  pPush?: number;
  pLoss?: number;
  engineTag?: 'STAB' | 'FADE' | 'PASS' | string;
  engineReason?: string;
  isEngineQualified?: boolean;
  /** Frozen pre-game AT-LOCK form metrics (never overwritten after grading) */
  formL5Pct?: number | null;
  formL10Pct?: number | null;
  formL5Games?: number;
  formL10Games?: number;
  formL5Hits?: number | null;
  formL10Hits?: number | null;
  formL5Avg?: number | null;
  formL10Avg?: number | null;
  gateReason?: string | null;
  unit?: string;
  ev?: number | null;
  form?: PlayerCardForm;
  formWarning?: boolean;
  processScore?: number | null;
  bothStrong?: boolean;
}

export const POTD_SNAPSHOT_VERSION = 'potd_v3_both70';

export interface DailyPickerSnapshot {
  sport: string;
  date: string;
  timestamp: number;
  safeThreshold: number;
  seeded?: boolean;
  modelProvenance?: ReturnType<typeof provenance>;
  potdVersion?: string;
  plays: GradedPickerPlay[];
  /** When the snapshot was locked (ms timestamp) */
  lockedAt?: number;
  /** Formatted HH:MM lock time (e.g. "08:34") */
  lockedAtFormatted?: string;
  /** Whether this snapshot is currently locked (default true) */
  isLocked?: boolean;
  /** Immutable original snapshot plays permanently retained for grading */
  originalPlays?: GradedPickerPlay[];
  originalLockedAt?: number;
  originalLockedAtFormatted?: string;
}

export interface BucketStats {
  hits: number;
  misses: number;
  voids: number;
  pending: number;
  decided: number;
  hitRate: number | null; // e.g. 64.3 for 64.3%
}

export interface PickerPerformanceSummary {
  sport: string;
  scope: 'today' | '7d' | 'all';
  safeThreshold: number;
  edge: BucketStats;
  safe: BucketStats;
  avoid: BucketStats;
  potd?: BucketStats;
  totalDecided: number;
  totalPending: number;
}

export interface SeededGameRollup {
  date: string;
  sport: string;
  matchup: string;
  totalPlays: number;
  edgePlays: number;
  safePlays: number;
  hits: number;
  misses: number;
  pushes: number;
  voids: number;
  pending: number;
  decided: number;
  winRatePct: number | null;
}

const PICKER_PREFIX = 'gatekeep_picker_snap_v1_';
const INDEX_PREFIX = 'gatekeep_picker_dates_v1_';
const SEED_DONE_KEY = 'gatekeep_picker_seed_hydrated_v1';
const SEED_GBG_KEY = 'gatekeep_picker_seed_gbg_v1';

const inMemorySeededSnapshots = new Map<string, DailyPickerSnapshot>();
const inMemorySeededDates: Record<string, string[]> = { nhl: [], nba: [] };

export function normalizePlayerName(name: string): string {
  return (name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ø/gi, 'o')
    .replace(/æ/gi, 'ae')
    .replace(/ł/gi, 'l')
    .toLowerCase()
    .replace(/[.'’\-]/g, '')
    .replace(/\s+(jr|sr|iii|ii|iv|v)$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function addDaysIso(dateIso: string, deltaDays: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateIso || '').trim());
  if (!m) return dateIso;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + deltaDays));
  const y = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
  const da = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${mo}-${da}`;
}

export function dayDiffIso(dateA: string, dateB: string): number {
  const parse = (s: string) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '').trim());
    return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : NaN;
  };
  const a = parse(dateA);
  const b = parse(dateB);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 9999;
  return Math.round((a - b) / 86400000);
}

const NBA_TEAM_ALIASES: Record<string, string> = {
  SA: 'SAS',
  NY: 'NYK',
  GS: 'GSW',
  NO: 'NOP',
  UTAH: 'UTA',
  WSH: 'WAS',
  PHO: 'PHX',
  BRK: 'BKN',
  NJN: 'BKN',
};

export function normalizeTeamForSport(sport: string, team?: string | null): string {
  const raw = String(team || '').toUpperCase().trim();
  if (!raw || raw === 'TBD' || raw === 'UNKNOWN' || raw === 'N/A' || raw === '-') return '';
  if (sport === 'nhl') return normalizeNhlTeam(raw);
  if (sport === 'nfl') return normalizeNflTeam(raw);
  if (sport === 'nba') return NBA_TEAM_ALIASES[raw] || raw;
  return raw;
}

export function canonicalMatchupKey(
  sport: string,
  team?: string | null,
  opp?: string | null,
  matchupStr?: string | null
): string {
  let t1 = normalizeTeamForSport(sport, team);
  let t2 = normalizeTeamForSport(sport, opp);
  if ((!t1 || !t2) && matchupStr) {
    const cleaned = String(matchupStr)
      .replace(/\s+(vs\.?|@|at)\s+/gi, '|')
      .replace(/[-/]/g, '|');
    const parts = cleaned
      .split('|')
      .map(part => normalizeTeamForSport(sport, part.replace(/[^A-Za-z]/g, '')))
      .filter(Boolean);
    if (parts.length >= 2) {
      t1 = t1 || parts[0];
      t2 = t2 || (parts[1] !== t1 ? parts[1] : parts[0]);
    }
  }
  if (!t1 || !t2 || t1 === t2) return '';
  return [t1, t2].sort().join('|');
}

export function normalizeMarketKey(m: string): string {
  const s = (m || '').toLowerCase().trim();
  if (s === 'sog' || s === 'shots' || s.includes('shot')) return 'shots';
  if (s === 'pts' || s === 'points' || s.includes('point')) return 'points';
  if (s === 'rec' || s === 'receptions' || s.includes('rec')) return 'receptions';
  if (s === 'hit' || s === 'hits' || s.includes('hit')) return 'hits';
  if (s === 'tpm' || s === 'threes' || s.includes('three') || s === '3pm') return 'threes';
  if (s === 'reb' || s === 'rebounds' || s.includes('reb')) return 'rebounds';
  if (s === 'ast' || s === 'assists' || s.includes('assist')) return 'assists';
  if (s === 'stl' || s === 'steals' || s.includes('steal')) return 'steals';
  if (s === 'blk' || s === 'blocks' || s.includes('block')) return 'blocks';
  if (s === 'pra') return 'pra';
  return s;
}

export interface BucketGateContext {
  form?: PlayerCardForm | null;
  mu?: number | null;
  line?: number | null;
  side?: 'OVER' | 'UNDER' | 'over' | 'under' | string;
  /** When true (or when `form` is provided), enforce form >=70%, L5 >=60%, and soft-mu checks */
  enforceForm?: boolean;
  formFloor?: number;
  minL5Floor?: number;
  engineTag?: 'STAB' | 'FADE' | 'PASS' | string;
  engineReason?: string;
  isEngineQualified?: boolean;
  maxJuice?: number | null;
  odds?: number | null;
  inputsSource?: string;
  inputs?: string;
  availability?: string;
}

export interface ClassifiedBucketResult {
  isEdge: boolean;
  isSafe: boolean;
  isAvoid: boolean;
  gateReason: string | null;
  bothStrong: boolean;
}

/**
 * Exclusive bucket assignment with tight Form + Model + μ gates:
 *  1. When form context is present/enforced: must pass form >=70% (L5 or L10), L5 >=60%, logs required, and no soft/wrong-side μ.
 *  2. EDGE if valid odds + valid edge + edge > 0 + prob >= 0.60
 *  3. else SAFE if valid odds + valid edge + prob >= safeThreshold
 *  4. else AVOID
 */
export function nhlBucket(p: PlayItem, threshold = .58): ClassifiedBucketResult {
  const price = p.odds, prob = p.pLean ?? p.prob ?? 0;
  const row=p as PlayItem & {slateDate?:string; startTimeUtc?:string};
  const valid = !!p.playerId && !!p.gameId && !!p.team && !!p.opp && p.team!==p.opp &&
    !!row.slateDate && (p.sportsbook??p.book)?.toLowerCase()==='bet99' && freshQuote(p.quoteTime) &&
    Date.parse(row.startTimeUtc??'')>Date.now() &&
    (p.inputsSource ?? p.inputs) === 'REAL' && (p.availability ?? p.avail) === 'ACTIVE'
    && p.isEngineQualified === true && (p.engineTag === 'STAB' || p.engineTag === 'FADE')
    && price != null && Number.isFinite(price) && Math.abs(price) >= 100 && price >= -Math.min(175, Math.abs(p.filterSettings?.maxJuice ?? 175))
    && Number.isSafeInteger(price) && (p.ev ?? 0) > 0 && prob > (price<0?-price/(100-price):100/(100+price)) && prob <= 1 && (p.form?.l5?.games ?? 0) >= 5 && (p.form?.l10?.games ?? 0) >= 10;
  const isEdge = valid && p.isEdge === true && p.edge > 0 && prob >= .60;
  const isSafe = valid && !isEdge && p.isSafe === true && prob >= threshold;
  return {isEdge, isSafe, isAvoid: !isEdge && !isSafe, gateReason: isEdge || isSafe ? null : 'NHL eligibility or form failed', bothStrong:false};
}

export function classifyPickerBucketWithReason(
  prob: number,
  edge: number | null | undefined,
  hasOdds: boolean,
  safeThreshold = 0.58,
  gateCtx?: BucketGateContext
): ClassifiedBucketResult {
  const validEdge = edge != null && Number.isFinite(edge) && Math.abs(edge) <= 50;
  const pricedValid = hasOdds && validEdge;

  if (!hasOdds) {
    return { isEdge: false, isSafe: false, isAvoid: true, gateReason: 'No odds', bothStrong: false };
  }
  if (!validEdge) {
    return { isEdge: false, isSafe: false, isAvoid: true, gateReason: 'Invalid edge', bothStrong: false };
  }

  // 1. Enforce Juice Cap (e.g. -240 exceeds configured -175 juice cap)
  const odds = gateCtx?.odds;
  const maxJuice = gateCtx?.maxJuice;
  if (odds != null && maxJuice != null && odds < -Math.abs(maxJuice)) {
    return {
      isEdge: false,
      isSafe: false,
      isAvoid: true,
      gateReason: `Exceeds max juice (${maxJuice})`,
      bothStrong: false
    };
  }

  const quality = gateCtx?.inputsSource ?? gateCtx?.inputs;
  const status = gateCtx?.availability;
  const rejection = gateCtx?.engineTag === 'PASS' || gateCtx?.isEngineQualified === false
    ? gateCtx.engineReason || 'Engine PASS'
    : status != null && status !== 'ACTIVE' ? 'Availability ' + status
    : quality != null && quality !== 'REAL' ? 'Inputs ' + quality : null;
  if (rejection) return { isEdge:false, isSafe:false, isAvoid:true, gateReason:rejection, bothStrong:false };

  let bothStrong = false;
  if (gateCtx && (gateCtx.enforceForm || gateCtx.form !== undefined || gateCtx.mu != null)) {
    const enforceForm = gateCtx.enforceForm ?? (gateCtx.form !== undefined);
    const gate = evaluatePlayFormGate({
      form: gateCtx.form,
      mu: gateCtx.mu,
      line: gateCtx.line ?? 0,
      side: gateCtx.side ?? 'OVER',
      formFloor: gateCtx.formFloor ?? 70,
      minL5Floor: gateCtx.minL5Floor ?? 60,
      enforceForm,
      strictMu: false
    });
    bothStrong = gate.bothStrong;
    if (!gate.passed) {
      return { isEdge: false, isSafe: false, isAvoid: true, gateReason: gate.reason, bothStrong: false };
    }
  }

  const isEdge = pricedValid && (edge as number) > 0 && prob >= 0.60;
  const isSafe = !isEdge && pricedValid && prob >= safeThreshold;
  const isAvoid = !isEdge && !isSafe;
  const gateReason = isAvoid
    ? (prob < safeThreshold && prob < 0.60 ? `Model < ${Math.round(Math.min(safeThreshold, 0.60) * 100)}%` : 'Below threshold')
    : null;

  return { isEdge, isSafe, isAvoid, gateReason, bothStrong };
}

export function classifyPickerBucket(
  prob: number,
  edge: number | null | undefined,
  hasOdds: boolean,
  safeThreshold = 0.58,
  gateCtx?: BucketGateContext
): { isEdge: boolean; isSafe: boolean; isAvoid: boolean } {
  const res = classifyPickerBucketWithReason(prob, edge, hasOdds, safeThreshold, gateCtx);
  return { isEdge: res.isEdge, isSafe: res.isSafe, isAvoid: res.isAvoid };
}

/** Normalize a snapshot play in-place/copy so Edge & Safe are strictly mutually exclusive. */
function ensureExclusivePlay(p: GradedPickerPlay): GradedPickerPlay {
  if (p.reportingBucket) return {...p, isEdge:p.reportingBucket==='EDGE', isSafe:p.reportingBucket==='SAFE', isAvoid:p.reportingBucket==='AVOID'};
  if (p.isEdge && p.isSafe) {
    return { ...p, isSafe: false, isAvoid: false };
  }
  if (!p.isEdge && !p.isSafe && !p.isAvoid) {
    return { ...p, isAvoid: true };
  }
  return p;
}

export function isMatchingPotd(
  p: Pick<PlayItem | GradedPickerPlay, 'player' | 'market' | 'side' | 'line'>,
  potd: PickOfTheDay | null | undefined
): boolean {
  if (!potd) return false;
  if (normalizePlayerName(p.player) !== normalizePlayerName(potd.player)) return false;
  if (normalizeMarketKey(p.market) !== normalizeMarketKey(potd.market)) return false;
  if (String(p.side).toUpperCase() !== String(potd.side).toUpperCase()) return false;
  return Math.abs(Number(p.line) - Number(potd.line)) < 1e-6;
}

const memoryStore = new Map<string, string>();
let seededGbgCache: SeededGameRollup[] | null = null;
let seedClientPromise: Promise<number> | null = null;

function getItem(key: string): string | null {
  if (typeof localStorage !== 'undefined') {
    try { return localStorage.getItem(key); } catch { return null; }
  }
  return memoryStore.get(key) || null;
}

function setItem(key: string, val: string): void {
  if (typeof localStorage !== 'undefined') {
    try { localStorage.setItem(key, val); if(localStorage.getItem(key)!==val)throw Error('Write failed'); }
    catch { if(typeof window!=='undefined')window.dispatchEvent(new Event('gatekeep_capture_error'));return; }
  }
  memoryStore.set(key, val);
}

/**
 * Loads list of dates that have frozen picker snapshots for this sport.
 */
export function getStoredDates(sport: string): string[] {
  const dates = new Set<string>();
  try {
    const parsed = JSON.parse(getItem(`${INDEX_PREFIX}${sport}`) || '[]');
    if (Array.isArray(parsed)) for (const d of parsed) if (typeof d==='string') dates.add(d);
  } catch { /* recover by key below */ }
  try {
    const prefix = PICKER_PREFIX + sport + '_';
    if (typeof localStorage !== 'undefined') for(let i=0;i<localStorage.length;i++){
      const k=localStorage.key(i);
      if (k?.startsWith(prefix) && /^\d{4}-\d{2}-\d{2}$/.test(k.slice(prefix.length))) dates.add(k.slice(prefix.length));
    }
  } catch { /* storage unavailable */ }
  const inMem = inMemorySeededDates[sport.toLowerCase()] || [];
  for (const d of inMem) dates.add(d);
  for (const [k, snap] of inMemorySeededSnapshots.entries()) {
    if (k.startsWith(`${sport.toLowerCase()}_`)) dates.add(snap.date);
  }
  return [...dates].sort();
}

export function saveStoredDates(sport: string, dates: string[]): void {
  try {
    setItem(`${INDEX_PREFIX}${sport}`, JSON.stringify(Array.from(new Set(dates)).sort()));
  } catch { /* ignore */ }
}

/**
 * Clears today's (or a specific date's) picker snapshot so corrected odds or inputs can re-freeze clean plays.
 */
export function clearDailyPickerSnapshot(sport: string, date: string): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(`${PICKER_PREFIX}${sport}_${date}`);
    }
    memoryStore.delete(`${PICKER_PREFIX}${sport}_${date}`);
    inMemorySeededSnapshots.delete(`${sport.toLowerCase()}_${date}`);
    if (inMemorySeededDates[sport.toLowerCase()]) {
      inMemorySeededDates[sport.toLowerCase()] = inMemorySeededDates[sport.toLowerCase()].filter(d => d !== date);
    }
  } catch { /* ignore */ }
}

/**
 * Formats a timestamp into clean local 24-hour HH:MM (e.g. 08:34).
 */
export function formatLockTime(timestamp: number): string {
  const d = new Date(timestamp);
  const hours = String(d.getHours()).padStart(2, '0');
  const minutes = String(d.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

/**
 * Persists a snapshot to storage, automatically synchronizing graded results between active plays and originalPlays.
 */
export function saveDailyPickerSnapshot(snap: DailyPickerSnapshot): void {
  if (snap.originalPlays && snap.originalPlays !== snap.plays) {
    for (const p of snap.plays) {
      if (p.result !== null) {
        const match = snap.originalPlays.find(
          op => snap.sport==="nhl" ? !!op.playerId&&!!op.gameId&&op.id===p.id&&op.playerId===p.playerId&&op.gameId===p.gameId&&op.side===p.side&&op.line===p.line : op.id === p.id || (normalizePlayerName(op.player) === normalizePlayerName(p.player) && normalizeMarketKey(op.market) === normalizeMarketKey(p.market) && op.side.toUpperCase() === p.side.toUpperCase() && op.line === p.line)
        );
        if (match && match.result === null) {
          match.result = p.result;
          match.actual = p.actual;
        }
      }
    }
    for (const op of snap.originalPlays) {
      if (op.result !== null) {
        const match = snap.plays.find(
          p => snap.sport==="nhl" ? !!op.playerId&&!!op.gameId&&p.id===op.id&&op.playerId===p.playerId&&op.gameId===p.gameId&&op.side===p.side&&op.line===p.line : p.id === op.id || (normalizePlayerName(p.player) === normalizePlayerName(op.player) && normalizeMarketKey(p.market) === normalizeMarketKey(op.market) && p.side.toUpperCase() === op.side.toUpperCase() && p.line === op.line)
        );
        if (match && match.result === null) {
          match.result = op.result;
          match.actual = op.actual;
        }
      }
    }
  }
  try {
    setItem(`${PICKER_PREFIX}${snap.sport}_${snap.date}`, JSON.stringify(snap));
  } catch { /* storage quota ignore */ }
}

/**
 * Loads a frozen snapshot for a specific date and sport (enforces exclusive buckets on read).
 */
export function getDailyPickerSnapshot(sport: string, date: string): DailyPickerSnapshot | null {
  try {
    const raw = getItem(`${PICKER_PREFIX}${sport}_${date}`);
    if (raw) {
      const parsed = JSON.parse(raw) as DailyPickerSnapshot;
      if (parsed.date !== date || parsed.sport !== sport ||
          parsed.plays?.some(p => (String(p.gameId??'').match(/20\d\d-\d\d-\d\d/)?.[0] ?? date)!==date)) {
        return null;
      }
      if (sport === 'nfl' && parsed?.seeded) {
        return null;
      }
      // If it's seeded, check if inMemorySeededSnapshots has a richer or updated in-memory version
      const inMem = inMemorySeededSnapshots.get(`${sport.toLowerCase()}_${date}`);
      const source = (parsed.seeded && inMem) ? inMem : parsed;

      if (source && Array.isArray(source.plays)) {
        const lockFormatted = source.lockedAtFormatted || (source.lockedAt ? formatLockTime(source.lockedAt) : (source.timestamp ? formatLockTime(source.timestamp) : undefined));
        const originalPlays = source.originalPlays && Array.isArray(source.originalPlays) ? source.originalPlays : source.plays;
        return {
          ...source,
          isLocked: source.isLocked !== false,
          lockedAt: source.lockedAt || source.timestamp,
          lockedAtFormatted: lockFormatted,
          originalPlays,
          originalLockedAt: source.originalLockedAt || source.lockedAt || source.timestamp,
          originalLockedAtFormatted: source.originalLockedAtFormatted || lockFormatted,
          plays: source.plays.map(rawP => {
            const p = ensureExclusivePlay(rawP);
            if (sport !== 'nfl') return p;
            const oppClean = isSyntheticWeekCodeMatchup(p.opp) ? 'TBD' : (p.opp || 'TBD');
            const matchupClean = (!p.matchup || isSyntheticWeekCodeMatchup(p.matchup))
              ? `${p.team} vs ${oppClean}`
              : p.matchup;
            if (oppClean !== p.opp || matchupClean !== p.matchup) {
              return { ...p, opp: oppClean, matchup: matchupClean };
            }
            return p;
          })
        };
      }
      return parsed;
    }
  } catch { /* ignore */ }

  const inMem = inMemorySeededSnapshots.get(`${sport.toLowerCase()}_${date}`);
  if (inMem) {
    if (sport === 'nfl' && inMem.seeded) return null;
    const lockFormatted = inMem.lockedAtFormatted || (inMem.lockedAt ? formatLockTime(inMem.lockedAt) : (inMem.timestamp ? formatLockTime(inMem.timestamp) : undefined));
    const originalPlays = inMem.originalPlays && Array.isArray(inMem.originalPlays) ? inMem.originalPlays : inMem.plays;
    return {
      ...inMem,
      isLocked: inMem.isLocked !== false,
      lockedAt: inMem.lockedAt || inMem.timestamp,
      lockedAtFormatted: lockFormatted,
      originalPlays,
      originalLockedAt: inMem.originalLockedAt || inMem.lockedAt || inMem.timestamp,
      originalLockedAtFormatted: inMem.originalLockedAtFormatted || lockFormatted,
      plays: inMem.plays.map(rawP => ensureExclusivePlay(rawP))
    };
  }

  return null;
}

/**
 * Freezes membership in today's exclusive picker buckets and persists POTD crown (`isPotd`).
 * Once locked, later data refreshes or line fluctuations will NOT add or remove plays from the locked EDGE card.
 */
export function freezePickerSnapshot(
  sport: string,
  date: string,
  plays: PlayItem[],
  safeThreshold = 0.58,
  forceOverwrite = false,
  potd?: PickOfTheDay | null,
  options?: { enforceForm?: boolean }
): DailyPickerSnapshot | null {
  if (!date) return null;

  const existing = getDailyPickerSnapshot(sport, date);
  if (existing?.plays.length && sport === 'nhl' && !forceOverwrite) return existing;
  const isLiveTodayOrFuture = date >= getTodayIsoDate();
  const isAllPending = existing ? existing.plays.every(x => x.result === null) : false;
  const needsPotdUpgrade = Boolean(
    existing && !existing.seeded && isLiveTodayOrFuture && existing.potdVersion !== POTD_SNAPSHOT_VERSION
  );

  // If already snapshotted and locked: DO NOT overwrite or re-filter plays automatically.
  // Locked cards are protected from later data refreshes.
  if (existing && existing.plays.length > 0 && !forceOverwrite) {
    // For live today/future unseeded snapshots, sync `isPotd` if rule upgraded or pending POTD changed
    if (!existing.seeded && isLiveTodayOrFuture && (needsPotdUpgrade || isAllPending) && potd !== undefined) {
      let stamped = false;
      let changed = needsPotdUpgrade;
      const updatedPlays = existing.plays.map(x => {
        const shouldBePotd = potd !== null && !stamped && isMatchingPotd(x, potd);
        if (shouldBePotd) stamped = true;
        if (Boolean(x.isPotd) !== shouldBePotd) changed = true;
        return Boolean(x.isPotd) === shouldBePotd ? x : { ...x, isPotd: shouldBePotd };
      });
      if (changed) {
        const updatedSnap: DailyPickerSnapshot = {
          ...existing,
          potdVersion: POTD_SNAPSHOT_VERSION,
          plays: updatedPlays
        };
        saveDailyPickerSnapshot(updatedSnap);
        return updatedSnap;
      }
    } else if (potd && !existing.plays.some(x => x.isPotd)) {
      // Historical snapshot: preserve frozen membership; only stamp `isPotd` if no play is stamped yet and `potd` matches
      let stamped = false;
      const updatedPlays = existing.plays.map(x => {
        if (!stamped && isMatchingPotd(x, potd)) {
          stamped = true;
          return { ...x, isPotd: true };
        }
        return x;
      });
      if (stamped) {
        const updatedSnap: DailyPickerSnapshot = { ...existing, plays: updatedPlays };
        saveDailyPickerSnapshot(updatedSnap);
        return updatedSnap;
      }
    }
    return existing;
  }

  if (plays.length === 0) return existing;

  const hasAnyForm = options?.enforceForm ?? plays.some(x => x.form !== undefined);
  let potdStamped = false;
  const gradedPlays: GradedPickerPlay[] = plays.map(p => {
    const prob = p.pLean ?? p.prob ?? 0.5;
    const hasOdds = (p.hasMarket !== false) && (p.hasOdds !== false) && p.odds != null;
    const { isEdge, isSafe, isAvoid, gateReason, bothStrong } = sport === 'nhl'
      ? nhlBucket({...p,isEdge:(p as any).slateDate===date&&p.isEdge,isSafe:(p as any).slateDate===date&&p.isSafe}, safeThreshold)
      : classifyPickerBucketWithReason(
      prob,
      p.edge,
      hasOdds,
      safeThreshold,
      {
        form: p.form,
        mu: p.modelMu ?? p.mu,
        line: p.line,
        side: p.side,
        enforceForm: hasAnyForm || p.form !== undefined,
        engineTag: p.engineTag,
        engineReason: p.engineReason,
        isEngineQualified: p.isEngineQualified,
        maxJuice: p.filterSettings?.maxJuice ?? (options as any)?.maxJuice ?? -175,
        odds: p.odds,
        inputsSource: p.inputsSource || p.inputs,
        availability: p.availability
      }
    );

    const prev = existing?.plays.find(
      x => x.id === p.id || (x.player === p.player && x.market === p.market && x.side === p.side && x.line === p.line)
    );
    const matchedPotd = !potdStamped && (potd !== undefined ? isMatchingPotd(p, potd) : Boolean(p.isPotd));
    if (matchedPotd) potdStamped = true;

    const l5Games = p.form?.l5?.games ?? (p as any).formL5Games ?? prev?.formL5Games;
    const l10Games = p.form?.l10?.games ?? (p as any).formL10Games ?? prev?.formL10Games;
    const formL5Pct = p.form?.l5?.games ? p.form.l5.hitRatePct : ((p as any).formL5Pct ?? prev?.formL5Pct ?? null);
    const formL10Pct = p.form?.l10?.games ? p.form.l10.hitRatePct : ((p as any).formL10Pct ?? prev?.formL10Pct ?? null);
    const l5Hits = p.form?.l5?.hits ?? (p as any).formL5Hits ?? prev?.formL5Hits ?? (l5Games && formL5Pct != null ? Math.round((formL5Pct / 100) * l5Games) : undefined);
    const l10Hits = p.form?.l10?.hits ?? (p as any).formL10Hits ?? prev?.formL10Hits ?? (l10Games && formL10Pct != null ? Math.round((formL10Pct / 100) * l10Games) : undefined);
    const formL5Avg = p.form?.l5?.games ? p.form.l5.avgStat : ((p as any).formL5Avg ?? prev?.formL5Avg ?? null);
    const formL10Avg = p.form?.l10?.games ? p.form.l10.avgStat : ((p as any).formL10Avg ?? prev?.formL10Avg ?? null);

    return {
      id: p.id,
      player: p.player,
      playerId: p.playerId ?? prev?.playerId,
      gameId: p.gameId ?? prev?.gameId,
      team: p.team,
      opp: p.opp,
      market: p.market,
      marketLabel: p.marketLabel,
      side: p.side,
      line: p.line,
      odds: p.odds,
      overOdds: p.overOdds ?? prev?.overOdds ?? null,
      underOdds: p.underOdds ?? prev?.underOdds ?? null,
      bothOdds: p.bothOdds ?? prev?.bothOdds,
      sportsbook: p.sportsbook || p.book || prev?.sportsbook || prev?.book,
      book: p.sportsbook || p.book || prev?.sportsbook || prev?.book,
      quoteTime: p.quoteTime || prev?.quoteTime,
      inputsSource: p.inputsSource || p.inputs || prev?.inputsSource,
      inputs: p.inputsSource || p.inputs || prev?.inputsSource,
      availability: p.availability || prev?.availability,
      dispersion: p.dispersion ?? p.r ?? prev?.dispersion ?? prev?.r,
      r: p.dispersion ?? p.r ?? prev?.dispersion ?? prev?.r,
      pWin: p.pWin ?? prev?.pWin,
      pPush: p.pPush ?? prev?.pPush,
      pLoss: p.pLoss ?? prev?.pLoss,
      prob,
      edge: p.edge,
      isEdge,
      isSafe,
      isAvoid,
      engineTag: p.engineTag ?? prev?.engineTag,
      engineReason: p.engineReason ?? prev?.engineReason,
      isEngineQualified: p.isEngineQualified ?? prev?.isEngineQualified,
      isPotd: potd !== undefined ? matchedPotd : (matchedPotd || prev?.isPotd || false),
      modelMu: p.modelMu ?? p.mu ?? prev?.modelMu,
      unit: p.unit,
      ev: p.ev,
      form: p.form,
      bothStrong,
      result: prev?.result ?? null,
      actual: prev?.actual ?? null,
      ...(l5Games !== undefined ? { formL5Games: l5Games } : {}),
      ...(l10Games !== undefined ? { formL10Games: l10Games } : {}),
      ...(l5Hits !== undefined ? { formL5Hits: l5Hits } : {}),
      ...(l10Hits !== undefined ? { formL10Hits: l10Hits } : {}),
      ...(formL5Pct !== undefined ? { formL5Pct } : {}),
      ...(formL10Pct !== undefined ? { formL10Pct } : {}),
      ...(formL5Avg !== undefined ? { formL5Avg } : {}),
      ...(formL10Avg !== undefined ? { formL10Avg } : {}),
      ...(gateReason ? { gateReason } : {})
    };
  });

  const now = Date.now();
  const lockTime = formatLockTime(now);
  const originalPlays = existing?.originalPlays && existing.originalPlays.length > 0
    ? existing.originalPlays
    : gradedPlays;
  const originalLockedAt = existing?.originalLockedAt || existing?.lockedAt || now;
  const originalLockedAtFormatted = existing?.originalLockedAtFormatted || existing?.lockedAtFormatted || lockTime;

  const snapshot: DailyPickerSnapshot = {
    modelProvenance:sport==='nhl'?provenance():undefined,
    sport,
    date,
    timestamp: now,
    lockedAt: now,
    lockedAtFormatted: lockTime,
    isLocked: true,
    safeThreshold,
    potdVersion: POTD_SNAPSHOT_VERSION,
    plays: gradedPlays,
    originalPlays,
    originalLockedAt,
    originalLockedAtFormatted
  };

  try {
    saveDailyPickerSnapshot(snapshot);
    const dates = getStoredDates(sport);
    if (!dates.includes(date)) {
      dates.push(date);
      saveStoredDates(sport, dates);
    }
  } catch { /* storage quota ignore */ }

  return snapshot;
}

/**
 * Unlocks the picker snapshot for a given sport & date so the user can inspect live re-filtered lines.
 * Retains `originalPlays` permanently for grading and calibration.
 */
export function unlockPickerSnapshot(sport: string, date: string): DailyPickerSnapshot | null {
  const snap = getDailyPickerSnapshot(sport, date);
  if (!snap) return null;
  const orig = snap.originalPlays && snap.originalPlays.length > 0 ? snap.originalPlays : snap.plays;
  const updated: DailyPickerSnapshot = {
    ...snap,
    isLocked: false,
    originalPlays: orig,
    originalLockedAt: snap.originalLockedAt || snap.lockedAt || snap.timestamp,
    originalLockedAtFormatted: snap.originalLockedAtFormatted || snap.lockedAtFormatted || formatLockTime(snap.timestamp)
  };
  try {
    saveDailyPickerSnapshot(updated);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('gatekeep_picker_lock_changed', { detail: { sport, date, isLocked: false } }));
    }
  } catch { /* ignore */ }
  return updated;
}

/**
 * Restores the official locked snapshot plays (reverting any unlocked/refreshed view).
 */
export function restoreOriginalPickerSnapshot(sport: string, date: string): DailyPickerSnapshot | null {
  const snap = getDailyPickerSnapshot(sport, date);
  if (!snap) return null;
  const orig = snap.originalPlays && snap.originalPlays.length > 0 ? snap.originalPlays : snap.plays;
  const updated: DailyPickerSnapshot = {
    ...snap,
    plays: orig,
    isLocked: true,
    lockedAt: snap.originalLockedAt || snap.lockedAt,
    lockedAtFormatted: snap.originalLockedAtFormatted || snap.lockedAtFormatted
  };
  try {
    saveDailyPickerSnapshot(updated);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('gatekeep_picker_lock_changed', { detail: { sport, date, isLocked: true } }));
    }
  } catch { /* ignore */ }
  return updated;
}

/* ============================================================================
 * SEED CSV PARSERS & IDEMPOTENT HYDRATION (NHL & NBA ONLY — NEVER NFL)
 * ============================================================================ */

function parseCsvRows(csv: string): Record<string, string>[] {
  const lines = csv.split(/\r?\n/).filter(l => l.trim().length > 0 && !l.startsWith('#'));
  if (lines.length < 2) return [];
  const parseLine = (line: string): string[] => {
    const out: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') { cur += '"'; i++; }
        else inQuotes = !inQuotes;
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
  const headers = parseLine(lines[0]);
  const out: Record<string, string>[] = [];
  for (let i = 1; i < lines.length; i++) {
    const vals = parseLine(lines[i]);
    if (vals.length < 4) continue;
    const obj: Record<string, string> = {};
    headers.forEach((h, idx) => { obj[h] = vals[idx] ?? ''; });
    out.push(obj);
  }
  return out;
}

function parsePctToUnit(val: string): number {
  const clean = (val || '').replace('%', '').trim();
  const n = parseFloat(clean);
  if (!Number.isFinite(n)) return 0.5;
  return n > 1 ? n / 100 : n;
}

function parseSeedResult(res: string): GradedPickerPlay['result'] {
  const s = (res || '').toUpperCase().trim();
  if (s === 'WON' || s === 'HIT' || s === 'WIN') return 'HIT';
  if (s === 'LOST' || s === 'MISS' || s === 'LOSS') return 'MISS';
  if (s === 'VOID' || s === 'DNP') return 'VOID';
  if (s === 'PUSH') return 'PUSH';
  return null;
}

export function parseSeedGameByGameCsv(csv: string): SeededGameRollup[] {
  const rows = parseCsvRows(csv);
  const out: SeededGameRollup[] = [];
  for (const r of rows) {
    const sport = (r.Sport || '').toUpperCase().trim();
    if (sport !== 'NHL' && sport !== 'NBA') continue; // Never seed NFL
    const wrStr = (r.Win_Rate_Pct || '').replace('%', '').trim();
    const wr = parseFloat(wrStr);
    out.push({
      date: (r.Date || '').trim(),
      sport,
      matchup: (r.Matchup || '').trim(),
      totalPlays: parseInt(r.Total_Plays, 10) || 0,
      edgePlays: parseInt(r.Edge_Plays, 10) || 0,
      safePlays: parseInt(r.Safe_Plays, 10) || 0,
      hits: parseInt(r.Hits_Won, 10) || 0,
      misses: parseInt(r.Misses_Lost, 10) || 0,
      pushes: parseInt(r.Pushes, 10) || 0,
      voids: parseInt(r.Voids, 10) || 0,
      pending: parseInt(r.Pending, 10) || 0,
      decided: parseInt(r.Decided, 10) || 0,
      winRatePct: Number.isFinite(wr) ? wr : null
    });
  }
  return out;
}

export function getSeededGameByGameRollups(sport?: string): SeededGameRollup[] {
  if (!seededGbgCache) {
    try {
      const raw = getItem(SEED_GBG_KEY);
      if (raw) seededGbgCache = JSON.parse(raw) as SeededGameRollup[];
    } catch { /* ignore */ }
  }
  const all = seededGbgCache || [];
  if (!sport || sport === 'all') return all;
  return all.filter(r => r.sport.toLowerCase() === sport.toLowerCase());
}

/**
 * Idempotently imports `gatekeep_picker_seed_full_clean.csv` and optional `gatekeep_picker_seed_game_by_game_clean.csv`.
 * - Decided NHL & NBA rows only (skips NFL unconditionally).
 * - Never overwrites pre-existing user snapshots for a given `(sport, date)`.
 * - Classifies exclusively: EDGE > SAFE > AVOID.
 * - Marks single best-EV priced play per `(sport, date)` as `isPotd: true` so History displays POTD crowns.
 */
type ImportRow=Record<string,string>;
let audit={duplicates:0, conflicts:[] as ImportRow[], input:0};
export const getPickerImportAudit=()=>audit;
let seedGeneration=0;
export function mergePickerImports(input:ImportRow[]){
 const groups=new Map<string,Map<string,ImportRow>>();
 let duplicates=0;
 for(const r of input){
   const norm=(x:string)=>String(x??'').trim().toUpperCase();
   const num=(x:string)=>norm(x)&&Number.isFinite(Number(x))?String(Number(x)):norm(x);
   const market=norm(r.Market).replace(/^(SHOTS ON GOAL|SHOTS)$/,'SOG').replace(/^PTS$/,'POINTS');
   const key=JSON.stringify([r.Date,r.Sport,r.Player,r.Team,r.Opponent,market,r.Side,num(r.Line),num(r.Odds),
    ...Object.keys(r).filter(k=>/^(snapshot_?id|player_?id|game_?id|leg_?id|sportsbook|book|quote_?time|timestamp)$/i.test(k)).sort().map(k=>r[k]).filter(Boolean)].map(norm));
   const signature=JSON.stringify(Object.keys(r).sort().filter(k=>norm(r[k])).map(k=>[k,k==='Market'?market:['Line','Odds'].includes(k)?num(r[k]):norm(r[k])]));
   const group=groups.get(key)??new Map<string,ImportRow>();
   if(group.has(signature))duplicates++;
   else group.set(signature,r);
   groups.set(key,group);
 }
 const rows:ImportRow[]=[], conflicts:ImportRow[]=[];
 for(const group of groups.values())(group.size===1?rows:conflicts).push(...group.values());
 return {rows,summary:{duplicates,conflicts,input:input.length}};
}
export function seedPickerHistoryFromCsv(
  fullCsv: string,
  gbgCsv?: string,
  options?: { force?: boolean; inMemoryOnly?: boolean; extraCsv?:string; reload?:boolean }
): { importedDates: number; importedPlays: number; skippedDates: number } {
  if (gbgCsv) {
    const rollups = parseSeedGameByGameCsv(gbgCsv);
    seededGbgCache = rollups;
    try { setItem(SEED_GBG_KEY, JSON.stringify(rollups)); } catch { /* ignore */ }
  }

  const input=[...parseCsvRows(fullCsv),...(options?.extraCsv?parseCsvRows(options.extraCsv):[])];
  const {rows,summary}=mergePickerImports(input);
  if(options?.reload && options.inMemoryOnly){
    if(!input.length)return { importedDates:0, importedPlays:0, skippedDates:0 };
    inMemorySeededSnapshots.clear();
    for(const k of Object.keys(inMemorySeededDates))inMemorySeededDates[k]=[];
  }
  audit=summary;
  if (rows.length === 0) return { importedDates: 0, importedPlays: 0, skippedDates: 0 };

  // Group decided NHL & NBA rows by `${sport}_${date}`
  const byBucketKey = new Map<string, { sport: string; date: string; plays: GradedPickerPlay[] }>();

  let rowIdx = 0;
  for (const r of rows) {
    rowIdx++;
    const sportRaw = (r.Sport || '').trim().toUpperCase();
    if (sportRaw !== 'NHL' && sportRaw !== 'NBA') continue; // Never seed NFL
    const sport = sportRaw.toLowerCase();
    const date = (r.Date || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;

    const result = parseSeedResult(r.Result);
    // Keep explicit pending records, never turn an unknown status into a decision.
    if (result === null && String(r.Result ?? '').trim().toUpperCase() !== 'PENDING') {
      console.warn('Unrecognized picker result at data row',rowIdx);
      continue;
    }

    const rawOdds = (r.Odds || '').trim().replace(/^\+/, '');
    const parsedOdds = rawOdds ? Number(rawOdds) : NaN;
    const odds = Number.isFinite(parsedOdds) && parsedOdds !== 0 ? Math.round(parsedOdds) : null;
    const prob = parsePctToUnit(r.Model_Win_Prob);
    const muVal = parseFloat(r.Model_Mu);
    const modelMu = Number.isFinite(muVal) ? muVal : undefined;
    const edgeVal = parseFloat(r.Edge_pp);
    const edge = Number.isFinite(edgeVal) ? edgeVal : 0;
    const lineVal = parseFloat(r.Line);
    const line = Number.isFinite(lineVal) ? lineVal : 0.5;
    const actVal = parseFloat(r.Actual_Stat);
    const actual = Number.isFinite(actVal) ? actVal : null;
    const originalBucket = String(r.Buckets ?? r.Bucket ?? '');
    const label = originalBucket.trim().toUpperCase();
    const reportingBucket: NonNullable<GradedPickerPlay['reportingBucket']> =
      label === 'EDGE+SAFE' ? 'EDGE' :
      label === 'EDGE' || label === 'SAFE' || label === 'AVOID' ? label : 'UNCLASSIFIED';
    const isEdge = reportingBucket === 'EDGE';
    const isSafe = reportingBucket === 'SAFE';
    const isAvoid = reportingBucket === 'AVOID';

    const mktNorm = normalizeMarketKey(r.Market);
    const sideUpper = ((r.Side || 'OVER').toUpperCase() === 'UNDER' ? 'UNDER' : 'OVER') as 'OVER' | 'UNDER';
    const player = (r.Player || '').trim();
    const team = (r.Team || '').trim();
    const opp = (r.Opponent || '').trim();

    // Check if CSV explicitly marks Is_POTD
    const isPotdRaw = (r.Is_POTD || r.is_potd || r.isPotd || '').toString().trim().toUpperCase();
    const csvPotd = isPotdRaw === 'POTD' || isPotdRaw === 'TRUE' || isPotdRaw === '1' || isPotdRaw === 'YES' || isPotdRaw === 'Y';

    // Retain the recorded outcome, even when a supplied stat disagrees.
    const finalResult = result;

    const play: GradedPickerPlay = {
      id: `seed:${sport}:${date}:${rowIdx}:${normalizePlayerName(player)}:${mktNorm}`,
      player,
      team,
      opp,
      matchup: (r.Matchup || `${team} vs ${opp}`).trim(),
      market: mktNorm,
      marketLabel: mktNorm === 'shots' ? 'Shots on Goal' : mktNorm === 'pts' || mktNorm === 'points' ? 'Points' : r.Market,
      side: sideUpper,
      line,
      odds,
      prob,
      edge,
      modelMu,
      isEdge,
      isSafe,
      isAvoid,
      originalBucket, reportingBucket,
      isPotd: csvPotd,
      result: finalResult,
      actual
    };

    const k = `${sport}_${date}`;
    const entry = byBucketKey.get(k) || { sport, date, plays: [] };
    entry.plays.push(play);
    byBucketKey.set(k, entry);
  }

  let importedDates = 0;
  let importedPlays = 0;
  let skippedDates = 0;

  for (const { sport, date, plays } of byBucketKey.values()) {
    // Historical POTD requires explicit evidence.
    const existing = getDailyPickerSnapshot(sport, date);
    if (existing && existing.plays.length > 0 && !options?.force) {
      skippedDates++;
      continue;
    }

    const snap: DailyPickerSnapshot = {
      sport,
      date,
      timestamp: Date.parse(`${date}T23:59:00Z`) || Date.now(),
      safeThreshold: 0.58,
      seeded: true,
      plays
    };

    // Store in-memory
    inMemorySeededSnapshots.set(`${sport}_${date}`, snap);
    if (!inMemorySeededDates[sport]) inMemorySeededDates[sport] = [];
    if (!inMemorySeededDates[sport].includes(date)) inMemorySeededDates[sport].push(date);

    // If not inMemoryOnly, optionally try to persist to localStorage (ignoring storage quota limits)
    if (!options?.inMemoryOnly) {
      try {
        saveDailyPickerSnapshot(snap);
        const dates = getStoredDates(sport);
        if (!dates.includes(date)) {
          dates.push(date);
          saveStoredDates(sport, dates);
        }
      } catch { /* storage quota exceeded - safely continue as in-memory holds it */ }
    }

    importedDates++;
    importedPlays += plays.length;
  }

  if (importedDates > 0) {
    try { setItem(SEED_DONE_KEY, '1'); } catch { /* ignore */ }
  }

  return { importedDates, importedPlays, skippedDates };
}

export function loadPickerSeedSync(): { importedDates: number; importedPlays: number; skippedDates: number } {
  if (typeof window !== 'undefined') return { importedDates: 0, importedPlays: 0, skippedDates: 0 };
  try {
    if (typeof process !== 'undefined' && process.versions?.node) {
      let fs: any = null;
      let path: any = null;
      if (typeof (process as any).getBuiltinModule === 'function') {
        fs = (process as any).getBuiltinModule('fs');
        path = (process as any).getBuiltinModule('path');
      } else {
        const req = (eval)('require');
        fs = req('fs');
        path = req('path');
      }
      if (!fs || !path) return { importedDates: 0, importedPlays: 0, skippedDates: 0 };

      const readCsv = (name: string): string | null => {
        for (const dir of ['public/data', 'public/fixtures', 'public/assets/aistudio']) {
          const p = path.resolve(process.cwd(), dir, name);
          try { if (fs.existsSync(p)) return fs.readFileSync(p, 'utf8'); } catch { /* ignore */ }
        }
        return null;
      };
      const full = readCsv('gatekeep_picker_seed_full_clean.csv');
      if (!full) return { importedDates: 0, importedPlays: 0, skippedDates: 0 };
      const gbg = readCsv('gatekeep_picker_seed_game_by_game_clean.csv') || undefined;
      return seedPickerHistoryFromCsv(full, gbg);
    }
  } catch { /* ignore */ }
  return { importedDates: 0, importedPlays: 0, skippedDates: 0 };
}

export async function loadPickerSeedClient(options?: { force?: boolean }): Promise<number> {
  if (typeof window === 'undefined') return 0;
  if (seedClientPromise && !options?.force) return seedClientPromise;

  const generation=++seedGeneration;
  seedClientPromise = (async () => {
    try {
      const [fullRes, gbgRes] = await Promise.all([
        fetch('/data/gatekeep_picker_seed_full_clean.csv').catch(() => null),
        fetch('/data/gatekeep_picker_seed_game_by_game_clean.csv').catch(() => null)
      ]);
      const fullCsv = fullRes?.ok ? await fullRes.text() : '';
      const gbgCsv = gbgRes?.ok ? await gbgRes.text() : undefined;

      // Merge any user CSV imported into localStorage ('gatekeep_picker_csv_import_v1')
      let customCsv = '';
      try {
        customCsv = localStorage.getItem('gatekeep_picker_csv_import_v1') || '';
      } catch { /* ignore */ }

      if(generation!==seedGeneration || (!fullCsv.trim()&&!customCsv.trim()))return 0;
      const res=seedPickerHistoryFromCsv(fullCsv,gbgCsv,{force:true,inMemoryOnly:true,extraCsv:customCsv,reload:true});
      {
        window.dispatchEvent(new CustomEvent('gatekeep_picker_graded', { detail: { source: 'seed', ...res } }));
      }
      return res.importedPlays;
    } catch (err) {
      console.warn('[picker_grading] Seed CSV load skipped:', err);
      return 0;
    }
  })();

  return seedClientPromise;
}

/**
 * Grades all pending picker plays across stored snapshots against official card rows.
 * Matches by player name, date, and market, and grades the play's own line against the recorded actual stat.
 */
export function gradePickerWithCardRows(sport: string, cardRows: CardRow[]): number {
  if (!cardRows || cardRows.length === 0) return 0;

  let totalGraded = 0;
  const dates = new Set([...getStoredDates(sport),...listUserPickerSnapshots(sport).map(s=>s.slateDate)]);
  for (const d of dates) {
    const snap = getDailyPickerSnapshot(sport, d);
    if (snap&&!snap.seeded) {

    let modified = false;
    const gradeList = (list: GradedPickerPlay[], countTotal = true) => {
      for (const play of list) {
        if (play.result !== null) continue;

        const pName = normalizePlayerName(play.player);
        const pMkt = normalizeMarketKey(play.market);

        const match = cardRows.find(r => {
          if (r.date !== snap.date) return false;
          if (sport==='nhl' && (!play.playerId||!play.gameId||String(play.gameId)!==String(r.gameId)||(play.playerId && String(play.playerId)!==String(r.playerId)) ||
              (play.team && play.team!==r.team) || (play.opp && play.opp!==r.opp) ||
              (/^\d{10}$/.test(String(play.gameId)) && String(play.gameId)!==String(r.gameId)))) return false;
          if (normalizePlayerName(r.name) !== pName) return false;
          return normalizeMarketKey(r.market) === pMkt;
        });

        if (match && match.result !== null) {
          if (sport==='nhl' && match.result!=='VOID' && !Number.isFinite(match.actual)) continue;
          if (match.result === 'VOID' || match.actual === null || match.actual === undefined) {
            play.result = 'VOID';
            play.actual = match.actual ?? null;
          } else {
            play.actual = match.actual;
            const playOver = play.side.toUpperCase() === 'OVER';
            if (play.actual === play.line) {
              play.result = 'PUSH';
            } else if (playOver ? play.actual > play.line : play.actual < play.line) {
              play.result = 'HIT';
            } else {
              play.result = 'MISS';
            }
          }
          modified = true;
          if (countTotal) totalGraded++;
        }
      }
    };

    gradeList(snap.plays, true);
    if (snap.originalPlays && snap.originalPlays !== snap.plays) {
      gradeList(snap.originalPlays, false);
    }

    if (modified) {
      saveDailyPickerSnapshot(snap);
    }

    }

    // Grade any saved user snapshots for (sport, d)
    const userSnaps = listUserPickerSnapshots(sport, d);
    for (const uSnap of userSnaps) {
      let uModified = false;
      for (const leg of uSnap.legs) {
        if (leg.result !== null && leg.result !== 'PENDING' && leg.result !== 'UNRESOLVED') continue;
        const pName = normalizePlayerName(leg.player);
        const pMkt = normalizeMarketKey(leg.market);
        const match = cardRows.find(r => {
          if (r.date !== uSnap.slateDate) return false;
          if (sport==='nhl' && (!leg.playerId||!leg.gameId||String(leg.gameId)!==String(r.gameId)||(leg.playerId && String(leg.playerId)!==String(r.playerId)) ||
              (leg.team && leg.team!==r.team) || (leg.opp && leg.opp!==r.opp) ||
              (/^\d{10}$/.test(String(leg.gameId)) && String(leg.gameId)!==String(r.gameId)))) return false;
          if (normalizePlayerName(r.name) !== pName) return false;
          return normalizeMarketKey(r.market) === pMkt;
        });
        if (match && match.result !== null) {
          if (sport==='nhl' && match.result!=='VOID' && !Number.isFinite(match.actual)) continue;
          const outcome: OfficialPlayerOutcome = {
            actual: match.actual ?? null,
            dnp: match.result === 'VOID' && (match.actual === null || match.actual === undefined || match.minutes === 0),
            scratched: match.avail === 'SCRATCHED' || match.avail === 'OUT' || match.avail === 'IR',
            minutes: match.minutes,
            isFinal: true
          };
          const graded = gradeContractLeg(leg, outcome);
          leg.result = graded.result;
          leg.actual = graded.actual;
          leg.unitProfit = graded.unitProfit;
          leg.gradeAudit = graded.audit;
          uModified = true;
        }
      }
      if (uModified) {
        saveUserPickerSnapshot(uSnap);
      }
    }
  }
  if (typeof window !== 'undefined' && totalGraded > 0) {
    window.dispatchEvent(new CustomEvent('gatekeep_picker_graded', { detail: { sport, count: totalGraded } }));
  }
  return totalGraded;
}

/**
 * Grades NBA picker plays directly from official box lines (e.g. ESPN game summaries).
 */
export function gradeNbaPickerWithBoxLines(
  lines: Array<{
    date: string;
    playerId?: number;
    name?: string;
    team?: string;
    minutes: number;
    dnp: boolean;
    actual: Record<string, number>;
  }>,
  playerNameMap?: Record<number, string> | Map<number, string>
): number {
  if (!lines || lines.length === 0) return 0;

  let totalGraded = 0;
  const dates = getStoredDates('nba');
  for (const d of dates) {
    const snap = getDailyPickerSnapshot('nba', d);
    if (!snap || snap.seeded) continue;

    const dateLines = lines.filter(l => l.date === d);
    if (dateLines.length === 0) continue;

    // Teams that have final box lines recorded for this date (scratched/omitted players on these teams are VOID)
    const finalTeams = new Set(
      dateLines.map(l => (l.team || '').toUpperCase().trim()).filter(Boolean)
    );

    let modified = false;
    const gradeNbaList = (list: GradedPickerPlay[], countTotal = true) => {
      for (const play of list) {
        if (play.result !== null) continue;

        const pName = normalizePlayerName(play.player);
        const pMkt = normalizeMarketKey(play.market);

        const match = dateLines.find(l => {
          if (l.name && normalizePlayerName(l.name) === pName) return true;
          if (l.playerId && playerNameMap) {
            const mappedName = playerNameMap instanceof Map ? playerNameMap.get(l.playerId) : playerNameMap[l.playerId];
            if (mappedName && normalizePlayerName(mappedName) === pName) return true;
          }
          if (l.playerId && (String(play.id).startsWith(String(l.playerId)) || String(play.id).includes(`_${l.playerId}_`) || String(play.id).startsWith(`${l.playerId}:`))) return true;
          return false;
        });

        if (match) {
          if (match.dnp || match.minutes === 0) {
            play.result = 'VOID';
            play.actual = 0;
            if (countTotal) totalGraded++;
            modified = true;
          } else {
            const statKey =
              pMkt === 'threes' ? 'tpm' :
              pMkt === 'rebounds' ? 'reb' :
              pMkt === 'assists' ? 'ast' :
              pMkt === 'points' ? 'pts' :
              pMkt === 'steals' ? 'stl' :
              pMkt === 'blocks' ? 'blk' : pMkt;
            const actualMap = (match as any).actual || match;
            const val = pMkt === 'pra'
              ? (actualMap.pra !== undefined && Number.isFinite(actualMap.pra)
                  ? actualMap.pra
                  : (Number.isFinite(actualMap.pts) && Number.isFinite(actualMap.reb) && Number.isFinite(actualMap.ast)
                      ? Number(actualMap.pts) + Number(actualMap.reb) + Number(actualMap.ast)
                      : undefined))
              : (actualMap[statKey] ?? actualMap[pMkt]);
            if (val !== undefined && Number.isFinite(val)) {
              play.actual = val;
              const playOver = play.side.toUpperCase() === 'OVER';
              if (val === play.line) {
                play.result = 'PUSH';
              } else if (playOver ? val > play.line : val < play.line) {
                play.result = 'HIT';
              } else {
                play.result = 'MISS';
              }
              if (countTotal) totalGraded++;
              modified = true;
            }
          }
        } else if (play.team && finalTeams.has(play.team.toUpperCase().trim())) {
          // Player's team finished its game on this date and he was omitted from active box lines -> DNP/scratched -> VOID
          play.result = 'VOID';
          play.actual = 0;
          if (countTotal) totalGraded++;
          modified = true;
        }
      }
    };

    gradeNbaList(snap.plays, true);
    if (snap.originalPlays && snap.originalPlays !== snap.plays) {
      gradeNbaList(snap.originalPlays, false);
    }

    if (modified) {
      saveDailyPickerSnapshot(snap);
    }

    // Grade any saved user snapshots for NBA on date d
    const userSnaps = listUserPickerSnapshots('nba', d);
    for (const uSnap of userSnaps) {
      let uModified = false;
      for (const leg of uSnap.legs) {
        if (leg.result !== null && leg.result !== 'PENDING' && leg.result !== 'UNRESOLVED') continue;
        const pName = normalizePlayerName(leg.player);
        const pMkt = normalizeMarketKey(leg.market);
        const match = dateLines.find(l => {
          if (l.name && normalizePlayerName(l.name) === pName) return true;
          if (l.playerId && playerNameMap) {
            const mappedName = playerNameMap instanceof Map ? playerNameMap.get(l.playerId) : playerNameMap[l.playerId];
            if (mappedName && normalizePlayerName(mappedName) === pName) return true;
          }
          if (l.playerId && (String(leg.id).startsWith(String(l.playerId)) || String(leg.playerId) === String(l.playerId))) return true;
          return false;
        });

        if (match) {
          if (match.dnp || match.minutes === 0) {
            const graded = gradeContractLeg(leg, { dnp: true, isFinal: true, minutes: match.minutes });
            leg.result = graded.result;
            leg.actual = graded.actual;
            leg.unitProfit = graded.unitProfit;
            leg.gradeAudit = graded.audit;
            uModified = true;
          } else {
            const statKey =
              pMkt === 'threes' ? 'tpm' :
              pMkt === 'rebounds' ? 'reb' :
              pMkt === 'assists' ? 'ast' :
              pMkt === 'points' ? 'pts' :
              pMkt === 'steals' ? 'stl' :
              pMkt === 'blocks' ? 'blk' : pMkt;
            const actualMap = (match as any).actual || match;
            const val = pMkt === 'pra'
              ? (actualMap.pra !== undefined && Number.isFinite(actualMap.pra)
                  ? actualMap.pra
                  : (Number.isFinite(actualMap.pts) && Number.isFinite(actualMap.reb) && Number.isFinite(actualMap.ast)
                      ? Number(actualMap.pts) + Number(actualMap.reb) + Number(actualMap.ast)
                      : undefined))
              : (actualMap[statKey] ?? actualMap[pMkt]);
            const outcome: OfficialPlayerOutcome = {
              actual: val,
              dnp: false,
              minutes: match.minutes,
              isFinal: true
            };
            const graded = gradeContractLeg(leg, outcome);
            leg.result = graded.result;
            leg.actual = graded.actual;
            leg.unitProfit = graded.unitProfit;
            leg.gradeAudit = graded.audit;
            uModified = true;
          }
        } else if (leg.team && finalTeams.has(leg.team.toUpperCase().trim())) {
          const graded = gradeContractLeg(leg, { dnp: true, isFinal: true });
          leg.result = graded.result;
          leg.actual = graded.actual;
          leg.unitProfit = graded.unitProfit;
          leg.gradeAudit = graded.audit;
          uModified = true;
        }
      }
      if (uModified) {
        saveUserPickerSnapshot(uSnap);
      }
    }
  }
  if (typeof window !== 'undefined' && totalGraded > 0) {
    window.dispatchEvent(new CustomEvent('gatekeep_picker_graded', { detail: { sport: 'nba', count: totalGraded } }));
  }
  return totalGraded;
}

/**
 * Grades NHL picker plays directly from raw NHL API boxscore objects (supports both shots & points).
 */
function nhlAbbrevKey(rawName: string): string | null {
  const norm = normalizePlayerName(rawName);
  const parts = norm.split(' ').filter(Boolean);
  if (parts.length < 2) return null;
  return `${parts[0][0]}|${parts[parts.length - 1]}`;
}

export interface NhlScheduleCandidate {
  gameId?: number | string;
  id?: number | string;
  awayTeam?: string | { abbrev?: string };
  homeTeam?: string | { abbrev?: string };
}

export interface NhlResolvedScheduleResult {
  resolvedGameIds: number[];
  gameDateById: Record<string, string>;
  dateSkewMatches: Array<{ snapshotDate: string; gameDate: string; gameId: number; matchup: string }>;
  scheduleGamesOnDate: number;
}

/**
 * Resolve NHL official gameIds for pending plays across [snapshotDate - 1, snapshotDate + 1]
 * using canonical away/home team pairs rather than relying only on snapshotDate.
 */
export function resolveNhlScheduleGamesForPendingPlays(
  pendingPlays: Pick<GradedPickerPlay, 'team' | 'opp' | 'matchup'>[],
  schedulesByDate: Record<string, NhlScheduleCandidate[]>,
  snapshotDate: string
): NhlResolvedScheduleResult {
  const offsets = [0, -1, 1];
  const orderedDates = offsets.map(d => addDaysIso(snapshotDate, d));
  const scheduleGamesOnDate = (schedulesByDate[snapshotDate] || []).length;

  const gameByPairAndDate: Array<{ date: string; gameId: number; pairKey: string; away: string; home: string }> = [];
  for (const d of orderedDates) {
    for (const g of schedulesByDate[d] || []) {
      const gid = Number(g.gameId ?? g.id);
      if (!Number.isFinite(gid) || gid <= 0) continue;
      const awayRaw = typeof g.awayTeam === 'string' ? g.awayTeam : g.awayTeam?.abbrev || '';
      const homeRaw = typeof g.homeTeam === 'string' ? g.homeTeam : g.homeTeam?.abbrev || '';
      const away = normalizeNhlTeam(awayRaw);
      const home = normalizeNhlTeam(homeRaw);
      const pairKey = away && home ? [away, home].sort().join('|') : '';
      gameByPairAndDate.push({ date: d, gameId: gid, pairKey, away, home });
    }
  }

  const resolvedSet = new Set<number>();
  const gameDateById: Record<string, string> = {};
  const skewSeen = new Set<string>();
  const dateSkewMatches: Array<{ snapshotDate: string; gameDate: string; gameId: number; matchup: string }> = [];

  for (const g of gameByPairAndDate) {
    if (g.date === snapshotDate) {
      resolvedSet.add(g.gameId);
      gameDateById[String(g.gameId)] = g.date;
    }
  }

  for (const play of pendingPlays) {
    const playPair = canonicalMatchupKey('nhl', play.team, play.opp, play.matchup);
    const playTeam = normalizeNhlTeam(play.team || '');

    let match = playPair
      ? gameByPairAndDate.find(g => g.pairKey === playPair)
      : undefined;

    if (!match && playTeam) {
      // Without an opponent, prefer snapshotDate first, only use +/-1 if unique team match
      match = gameByPairAndDate.find(g => g.date === snapshotDate && (g.away === playTeam || g.home === playTeam));
      if (!match) {
        const windowTeamHits = gameByPairAndDate.filter(g => g.away === playTeam || g.home === playTeam);
        if (windowTeamHits.length === 1) match = windowTeamHits[0];
      }
    }

    if (match) {
      resolvedSet.add(match.gameId);
      gameDateById[String(match.gameId)] = match.date;
      if (match.date !== snapshotDate) {
        const skewKey = `${snapshotDate}|${match.gameId}`;
        if (!skewSeen.has(skewKey)) {
          skewSeen.add(skewKey);
          dateSkewMatches.push({
            snapshotDate,
            gameDate: match.date,
            gameId: match.gameId,
            matchup: `${match.away}@${match.home}`
          });
        }
      }
    }
  }

  return {
    resolvedGameIds: Array.from(resolvedSet),
    gameDateById,
    dateSkewMatches,
    scheduleGamesOnDate
  };
}

export interface GradeNhlBoxesOptions {
  gameDatesById?: Record<string, string>;
  statsOut?: {
    finalBoxes: number;
    graded: number;
    voided: number;
    dateSkewGraded: number;
  };
}

export function gradeNhlPickerWithRawBoxes(
  gamesMap: Record<string, any>,
  targetDate: string,
  options?: GradeNhlBoxesOptions
): number {
  if (!gamesMap || Object.keys(gamesMap).length === 0) return 0;
  const stored = getDailyPickerSnapshot('nhl', targetDate);
  const snap = stored ?? {plays:[], originalPlays:[]} as unknown as DailyPickerSnapshot;
  if (!stored && !listUserPickerSnapshots('nhl',targetDate).length) return 0;

  const boxes=Object.fromEntries(Object.entries(gamesMap).filter(([,box])=>box).map(([id,raw])=>[id,parseNhlBoxscore(raw)]));
  const stats=options?.statsOut;
  if(stats)stats.finalBoxes=Object.values(boxes).filter(b=>b.gameDate===targetDate&&b.final).length;
  const outcome=(play:any)=>{
    if(!play.gameId||!play.playerId||!play.team||!play.opp||!Number.isFinite(play.line)||!['OVER','UNDER'].includes(play.side))return;
    const key=String(play.gameId);
    if(options?.gameDatesById?.[key]&&options.gameDatesById[key]!==targetDate)return;
    return officialNhlResult(boxes[key],{...play,date:targetDate});
  };
  let updated=0,modified=false;
  function grade(row:GradedPickerPlay,count:boolean){
    if(row.result!=null)return;
    const o=outcome(row);
    if(!o)return;
    row.actual=o.actual;
    row.result=o.actual===null?'VOID':o.actual===row.line?'PUSH':(o.actual>row.line)===(row.side==='OVER')?'HIT':'MISS';
    if(count){
      updated++;
      if(stats){if(o.voided)stats.voided++;else stats.graded++}
    }
    modified=true;
  }
  if(stored&&!snap.seeded){
    for(const row of snap.plays)grade(row,true);
    for(const row of snap.originalPlays??[])grade(row,false);
    if(modified)saveDailyPickerSnapshot(snap);
  }
  for(const u of listUserPickerSnapshots('nhl',targetDate)){
    let changed=false;
    for(const leg of u.legs){
      if(leg.result!=null && !['PENDING','UNRESOLVED'].includes(leg.result))continue;
      const o=outcome(leg);
      if(!o)continue;
      const hit=gradeContractLeg(leg,{actual:o.actual,dnp:o.voided,minutes:o.toi/60,isFinal:true});
      Object.assign(leg,{result:hit.result,actual:hit.actual,unitProfit:hit.unitProfit,gradeAudit:hit.audit});
      changed=true;updated++;
    }
    if(changed)saveUserPickerSnapshot(u);
  }
  if(typeof window!=='undefined'&&updated)window.dispatchEvent(new CustomEvent('gatekeep_picker_graded',{detail:{sport:'nhl',count:updated}}));
  return updated;
}

/**
 * Backfill duplicate PENDING plays from already-graded plays within +/- `windowDays`
 * (matches sport + normalized player + normalized market + side + line + canonical matchup teams).
 */
export function backfillDuplicatePendingPlays(options?: {
  sports?: string[];
  windowDays?: number;
}): {
  copied: number;
  bySport: Record<string, number>;
  byDate: Record<string, number>;
} {
  const sports = options?.sports || ['nhl', 'nba', 'nfl', 'mlb'];
  const windowDays = options?.windowDays ?? 1;
  const bySport: Record<string, number> = { nhl: 0, nba: 0, nfl: 0, mlb: 0 };
  const byDate: Record<string, number> = {};
  let copied = 0;

  type GradedCandidate = {
    date: string;
    result: NonNullable<GradedPickerPlay['result']>;
    actual: number | null;
  };

  for (const sport of sports) {
    if(sport==='nhl')continue; // Different dates are different NHL events.
    const dates = getStoredDates(sport);
    if (dates.length === 0) continue;

    const snapshotsByDate = new Map<string, DailyPickerSnapshot>();
    const gradedIndex = new Map<string, GradedCandidate[]>();

    const makeKey = (p: GradedPickerPlay): string | null => {
      const pairKey = canonicalMatchupKey(sport, p.team, p.opp, p.matchup);
      if (!pairKey) return null;
      return [
        sport,
        normalizePlayerName(p.player),
        normalizeMarketKey(p.market),
        String(p.side).toUpperCase(),
        Number(p.line),
        pairKey
      ].join('|');
    };

    for (const d of dates) {
      const snap = getDailyPickerSnapshot(sport, d);
      if (!snap || snap.seeded) continue;
      snapshotsByDate.set(d, snap);
      for (const p of snap.plays) {
        if (p.result === null) continue;
        const k = makeKey(p);
        if (!k) continue;
        const arr = gradedIndex.get(k) || [];
        arr.push({ date: d, result: p.result, actual: p.actual ?? null });
        gradedIndex.set(k, arr);
      }
    }

    for (const [d, snap] of snapshotsByDate.entries()) {
      let modified = false;
      for (const p of snap.plays) {
        if (p.result !== null) continue;
        const k = makeKey(p);
        if (!k) continue;
        const candidates = (gradedIndex.get(k) || []).filter(
          c => Math.abs(dayDiffIso(d, c.date)) <= windowDays
        );
        if (candidates.length === 0) continue;

        candidates.sort((a, b) => {
          const aVoid = a.result === 'VOID' ? 1 : 0;
          const bVoid = b.result === 'VOID' ? 1 : 0;
          if (aVoid !== bVoid) return aVoid - bVoid;
          return Math.abs(dayDiffIso(d, a.date)) - Math.abs(dayDiffIso(d, b.date));
        });

        const best = candidates[0];
        p.result = best.result;
        p.actual = best.actual;
        modified = true;
        copied++;
        bySport[sport] = (bySport[sport] || 0) + 1;
        const dateKey = `${sport}:${d}`;
        byDate[dateKey] = (byDate[dateKey] || 0) + 1;
        if (best.date !== d) {
          console.info(`[sweep] Backfilled duplicate pending ${sport.toUpperCase()} ${d} <- ${best.date}: ${p.player} (${p.market} ${p.side} ${p.line}) => ${best.result}`);
        }
      }
      if (modified) {
        saveDailyPickerSnapshot(snap);
      }
    }
  }

  if (typeof window !== 'undefined' && copied > 0) {
    window.dispatchEvent(new CustomEvent('gatekeep_picker_graded', { detail: { source: 'duplicate_backfill', count: copied } }));
  }

  return { copied, bySport, byDate };
}

/**
 * Grades NFL picker plays directly from nflverse final receptions payload (/api/nfl/grades).
 */
export function gradeNflPickerWithGradesPayload(
  payload: {
    season: number;
    week: number;
    finalTeams: string[];
    actuals: Record<string, { played: boolean; actual: number; team: string }>;
  },
  targetDate?: string
): number {
  if (!payload || !Array.isArray(payload.finalTeams) || payload.finalTeams.length === 0) return 0;
  const finals = new Set(payload.finalTeams.map(t => normalizeNflTeam(t)));
  const dates = targetDate ? [targetDate] : getStoredDates('nfl');
  let totalGraded = 0;

  for (const d of dates) {
    const snap = getDailyPickerSnapshot('nfl', d);
    if (!snap || snap.seeded) continue;

    let modified = false;
    const gradeNflPlay = (play: GradedPickerPlay, countStats = true) => {
      if (play.result !== null) return;
      const playTeam = normalizeNflTeam(play.team || '');
      const hit = payload.actuals?.[normalizePlayerName(play.player)];
      const teamFinal = (playTeam && finals.has(playTeam)) || (hit && finals.has(normalizeNflTeam(hit.team)));
      if (!teamFinal) return;

      if (!hit || !hit.played) {
        play.result = 'VOID';
        play.actual = 0;
      } else {
        const val = hit.actual;
        play.actual = val;
        const isOver = play.side.toUpperCase() === 'OVER';
        if (val === play.line) {
          play.result = 'PUSH';
        } else if (isOver ? val > play.line : val < play.line) {
          play.result = 'HIT';
        } else {
          play.result = 'MISS';
        }
      }
      if (countStats) totalGraded++;
      modified = true;
    };

    for (const play of snap.plays) {
      gradeNflPlay(play, true);
    }
    if (snap.originalPlays && snap.originalPlays !== snap.plays) {
      for (const play of snap.originalPlays) {
        gradeNflPlay(play, false);
      }
    }

    if (modified) {
      saveDailyPickerSnapshot(snap);
    }

    // Grade any saved user snapshots for NFL on date d
    const userSnaps = listUserPickerSnapshots('nfl', d);
    for (const uSnap of userSnaps) {
      let uModified = false;
      for (const leg of uSnap.legs) {
        if (leg.result !== null && leg.result !== 'PENDING' && leg.result !== 'UNRESOLVED') continue;
        const playTeam = normalizeNflTeam(leg.team || '');
        const hit = payload.actuals?.[normalizePlayerName(leg.player)];
        const teamFinal = (playTeam && finals.has(playTeam)) || (hit && finals.has(normalizeNflTeam(hit.team)));
        if (!teamFinal) continue;

        if (!hit || !hit.played) {
          const graded = gradeContractLeg(leg, { dnp: true, isFinal: true });
          leg.result = graded.result;
          leg.actual = graded.actual;
          leg.unitProfit = graded.unitProfit;
          leg.gradeAudit = graded.audit;
          uModified = true;
        } else {
          const outcome: OfficialPlayerOutcome = {
            actual: hit.actual,
            dnp: false,
            isFinal: true
          };
          const graded = gradeContractLeg(leg, outcome);
          leg.result = graded.result;
          leg.actual = graded.actual;
          leg.unitProfit = graded.unitProfit;
          leg.gradeAudit = graded.audit;
          uModified = true;
        }
      }
      if (uModified) {
        saveUserPickerSnapshot(uSnap);
      }
    }
  }

  if (typeof window !== 'undefined' && totalGraded > 0) {
    window.dispatchEvent(new CustomEvent('gatekeep_picker_graded', { detail: { sport: 'nfl', count: totalGraded } }));
  }
  return totalGraded;
}

export interface SweepDateDiagnostics {
  date: string;
  sport: string;
  scheduleGames: number;
  finalBoxes: number;
  graded: number;
  voided: number;
  stillPending: number;
  dateSkewCopies: number;
}

export interface SweepResult {
  totalGraded: number;
  stillPending: number;
  dates: string[];
  dateSkewCopies: number;
  bySport: Record<string, number>;
  perDate: SweepDateDiagnostics[];
  timestamp: number;
  sweepType: 'morning_force' | 'scheduled' | 'manual';
}

export interface LastSweepMeta {
  at: number;
  totalGraded: number;
  stillPending: number;
  dates: string[];
  dateSkewCopies: number;
  bySport: Record<string, number>;
  perDate?: SweepDateDiagnostics[];
  sweepType?: string;
}

export function getLastSweepMeta(): LastSweepMeta | null {
  try {
    const raw = getItem('gatekeep_last_sweep_meta');
    if (raw) return JSON.parse(raw) as LastSweepMeta;
  } catch { /* ignore */ }
  return null;
}

export function countPendingPickerPlays(sport?: string, maxDate?: string): number {
  const sports = sport && sport !== 'all' ? [sport] : ['nhl', 'nba', 'nfl', 'mlb'];
  let pending = 0;
  for (const s of sports) {
    for (const d of getStoredDates(s)) {
      if (maxDate && d > maxDate) continue;
      const snap = getDailyPickerSnapshot(s, d);
      if (!snap) continue;
      const playsToCount = (snap.originalPlays && snap.originalPlays.length > 0) ? snap.originalPlays : snap.plays;
      for (const p of playsToCount) {
        if (p.result === null) pending++;
      }
    }
  }
  return pending;
}

export function getSweepTargetDates(dates: string[], todayIso: string, fullHistory: boolean): string[] {
  const cutoff14 = addDaysIso(todayIso, -14);
  return dates.filter(d => {
    if (d > todayIso) return false;
    return fullHistory ? true : d >= cutoff14;
  });
}

export async function sweepPendingPickerGrades(options?: {
  force?: boolean;
  manual?: boolean;
  todayIso?: string;
}): Promise<SweepResult> {
  const now = new Date();
  const currentHour = now.getHours();
  const isMorningSweep = currentHour >= 5 && currentHour <= 12;
  const fullHistory = Boolean(options?.force || options?.manual);
  const todayIso = options?.todayIso || getTodayIsoDate();

  const result: SweepResult = {
    totalGraded: 0,
    stillPending: 0,
    dates: [],
    dateSkewCopies: 0,
    bySport: { nba: 0, nhl: 0, nfl: 0, mlb: 0 },
    perDate: [],
    timestamp: Date.now(),
    sweepType: options?.manual ? 'manual' : isMorningSweep ? 'morning_force' : 'scheduled'
  };

  const diagMap = new Map<string, SweepDateDiagnostics>();
  const ensureDiag = (sport: string, date: string): SweepDateDiagnostics => {
    const key = `${sport}:${date}`;
    let entry = diagMap.get(key);
    if (!entry) {
      entry = {
        date,
        sport,
        scheduleGames: 0,
        finalBoxes: 0,
        graded: 0,
        voided: 0,
        stillPending: 0,
        dateSkewCopies: 0,
      };
      diagMap.set(key, entry);
    }
    return entry;
  };

  // 0. Backfill duplicate PENDING plays from already-graded plays within +/-1 day (same matchup/player/market/side/line)
  try {
    const backfill = backfillDuplicatePendingPlays({ windowDays: 1, sports: ['nba','nfl','mlb'] });
    if (backfill.copied > 0) {
      result.dateSkewCopies += backfill.copied;
      result.totalGraded += backfill.copied;
      for (const [sp, count] of Object.entries(backfill.bySport)) {
        result.bySport[sp] = (result.bySport[sp] || 0) + count;
      }
      for (const [spDate, count] of Object.entries(backfill.byDate)) {
        const [sp, d] = spDate.split(':');
        const diag = ensureDiag(sp, d);
        diag.dateSkewCopies += count;
        diag.graded += count;
      }
    }
  } catch (err) {
    console.warn('[sweep] Duplicate backfill error:', err);
  }

  const refreshAmp = fullHistory ? '&refresh=1' : '';
  const refreshQ = fullHistory ? '?refresh=1' : '';

  // 1. NBA Sweep
  try {
    const nbaCandidateDates = getSweepTargetDates(getStoredDates('nba'), todayIso, fullHistory);
    const datesToGrade = nbaCandidateDates.filter(d => {
      const snap = getDailyPickerSnapshot('nba', d);
      return snap && !snap.seeded && snap.plays.some(p => p.result === null);
    });

    if (datesToGrade.length > 0) {
      for (const d of datesToGrade) ensureDiag('nba', d);
      const res = await fetch(`/api/nba/actuals?dates=${datesToGrade.join(',')}${refreshAmp}`);
      if (res.ok) {
        const data = await res.json();
        if (data && Array.isArray(data.lines) && data.lines.length > 0) {
          const beforeByDate = new Map<string, number>();
          for (const d of datesToGrade) {
            beforeByDate.set(d, countPendingPickerPlays('nba', d));
          }
          const gradedNba = gradeNbaPickerWithBoxLines(data.lines);
          result.bySport.nba = (result.bySport.nba || 0) + gradedNba;
          result.totalGraded += gradedNba;
          for (const d of datesToGrade) {
            const snap = getDailyPickerSnapshot('nba', d);
            const diag = ensureDiag('nba', d);
            const rem = snap ? snap.plays.filter(p => p.result === null).length : 0;
            const prevPending = beforeByDate.get(d) ?? rem;
            diag.graded += Math.max(0, prevPending - rem);
            diag.stillPending = rem;
          }
        }
      }
    }
  } catch (err) {
    console.warn('[sweep] NBA error:', err);
  }

  // Only grade against the selected official NHL game date.
  const copied = listUserPickerSnapshots('nhl');
  const pendingFor = (d:string) => [
    ...(getDailyPickerSnapshot('nhl',d)?.plays ?? []).filter(p=>p.result===null && !String(p.id).startsWith('seed:')),
    ...copied.filter(s=>s.slateDate===d).flatMap(s=>s.legs.filter(l=>!l.result || l.result==='PENDING' || l.result==='UNRESOLVED')
      .map(l=>({team:l.team,opp:l.opp,matchup:l.matchup,player:l.player} as GradedPickerPlay)))
  ];
  try {
    const datesToGrade = getSweepTargetDates([...new Set([...getStoredDates('nhl'), ...copied.map(s=>s.slateDate)])], todayIso, fullHistory)
      .filter(d=>pendingFor(d).length>0);

    const scheduleCache = new Map<string, NhlScheduleCandidate[]>();
    const rawBoxCache = new Map<string, any>();

    const getScheduleForDate = async (dateStr: string): Promise<NhlScheduleCandidate[]> => {
      if (scheduleCache.has(dateStr)) return scheduleCache.get(dateStr)!;
      try {
        const sRes = await fetch(`/api/nhl/schedule?date=${dateStr}${refreshAmp}`);
        if (sRes.ok) {
          const sData = await sRes.json();
          const games = Array.isArray(sData?.games) ? sData.games : [];
          scheduleCache.set(dateStr, games);
          return games;
        }
      } catch { /* ignore */ }
      scheduleCache.set(dateStr, []);
      return [];
    };

    const getBoxesForIds = async (ids: number[]): Promise<Record<string, any>> => {
      const missing = ids.filter(id => !rawBoxCache.has(String(id)));
      for (let i = 0; i < missing.length; i += 35) {
        const chunk = missing.slice(i, i + 35);
        try {
          const bRes = await fetch(`/api/nhl/boxscores?gameIds=${chunk.join(',')}${refreshAmp}`);
          if (bRes.ok) {
            const bData = await bRes.json();
            for (const [gid, box] of Object.entries<any>(bData?.games || {})) {
              if (box) rawBoxCache.set(String(gid), box);
            }
          }
        } catch { /* continue */ }
      }
      const subset: Record<string, any> = {};
      for (const id of ids) {
        const box = rawBoxCache.get(String(id));
        if (box) subset[String(id)] = box;
      }
      return subset;
    };

    for (const d of datesToGrade) {
      const diag = ensureDiag('nhl', d);
      try {
        const pendingPlays = pendingFor(d);
        const windowDates = [d];
        const windowGames = await Promise.all(windowDates.map(wd => getScheduleForDate(wd)));
        const schedulesByDate: Record<string, NhlScheduleCandidate[]> = {};
        windowDates.forEach((wd, idx) => { schedulesByDate[wd] = windowGames[idx]; });

        const resolved = resolveNhlScheduleGamesForPendingPlays(pendingPlays, schedulesByDate, d);
        diag.scheduleGames = resolved.scheduleGamesOnDate;

        for (const skew of resolved.dateSkewMatches) {
          console.info(`[sweep] NHL date-skew match: snapshotDate=${skew.snapshotDate} officialGameDate=${skew.gameDate} gameId=${skew.gameId} (${skew.matchup})`);
        }

        if (resolved.resolvedGameIds.length > 0) {
          const boxesMap = await getBoxesForIds(resolved.resolvedGameIds);
          const statsOut = { finalBoxes: 0, graded: 0, voided: 0, dateSkewGraded: 0 };
          const updated = gradeNhlPickerWithRawBoxes(boxesMap, d, {
            gameDatesById: resolved.gameDateById,
            statsOut
          });
          diag.finalBoxes = statsOut.finalBoxes;
          diag.graded += statsOut.graded;
          diag.voided += statsOut.voided;
          result.bySport.nhl = (result.bySport.nhl || 0) + updated;
          result.totalGraded += updated;
        }
      } catch { /* continue */ }
    }
  } catch (err) {
    console.warn('[sweep] NHL error:', err);
  }

  // 3. NFL Sweep
  try {
    const nflDates = getSweepTargetDates(getStoredDates('nfl'), todayIso, fullHistory).filter(d => {
      const snap = getDailyPickerSnapshot('nfl', d);
      return snap && !snap.seeded && snap.plays.some(p => p.result === null);
    });
    if (nflDates.length > 0) {
      for (const d of nflDates) ensureDiag('nfl', d);
      const seasonWeeks = new Set<string>();
      try {
        const rawSnaps = getItem('gatekeep_nfl_snapshots_v15');
        if (rawSnaps) {
          const parsed = JSON.parse(rawSnaps);
          if (Array.isArray(parsed)) {
            for (const s of parsed) {
              if (s?.season && s?.week && s?.hasMarket !== false) {
                seasonWeeks.add(`${s.season}-${s.week}`);
              }
            }
          }
        }
      } catch { /* ignore */ }
      if (seasonWeeks.size === 0) {
        const slateRes = await fetch(`/api/nfl/slate${refreshQ}`);
        if (slateRes.ok) {
          const slate = await slateRes.json();
          if (slate?.season && slate?.week) seasonWeeks.add(`${slate.season}-${slate.week}`);
        }
      }
      for (const sw of seasonWeeks) {
        const [se, wk] = sw.split('-').map(Number);
        if (!se || !wk) continue;
        const gRes = await fetch(`/api/nfl/grades?season=${se}&week=${wk}${refreshAmp}`);
        if (gRes.ok) {
          const payload = await gRes.json();
          const gradedNfl = gradeNflPickerWithGradesPayload(payload);
          result.bySport.nfl = (result.bySport.nfl || 0) + gradedNfl;
          result.totalGraded += gradedNfl;
        }
      }
    }
  } catch (err) {
    console.warn('[sweep] NFL error:', err);
  }

  // Compute exact remaining pending counts across all stored snapshots <= todayIso
  for (const sp of ['nhl', 'nba', 'nfl', 'mlb']) {
    for (const d of getStoredDates(sp)) {
      if (d > todayIso) continue;
      const snap = getDailyPickerSnapshot(sp, d);
      if (!snap || snap.seeded) continue;
      const rem = snap.plays.filter(p => p.result === null).length;
      if (rem > 0 || diagMap.has(`${sp}:${d}`)) {
        const diag = ensureDiag(sp, d);
        diag.stillPending = rem;
      }
      result.stillPending += rem;
    }
  }

  const touchedDates = new Set<string>();
  for (const entry of diagMap.values()) {
    touchedDates.add(entry.date);
    result.perDate.push(entry);
  }
  result.perDate.sort((a, b) => (a.date === b.date ? a.sport.localeCompare(b.sport) : b.date.localeCompare(a.date)));
  result.dates = Array.from(touchedDates).sort((a, b) => b.localeCompare(a));

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('gatekeep_sweep_requested', { detail: { force: fullHistory, manual: options?.manual } }));
  }

  try {
    setItem('gatekeep_last_sweep_meta', JSON.stringify({
      at: Date.now(),
      totalGraded: result.totalGraded,
      stillPending: result.stillPending,
      dates: result.dates,
      dateSkewCopies: result.dateSkewCopies,
      bySport: result.bySport,
      perDate: result.perDate,
      sweepType: result.sweepType
    }));
  } catch { /* ignore */ }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('gatekeep_picker_graded', { detail: result }));
  }

  return result;
}

function emptyBucket(): BucketStats {
  return { hits: 0, misses: 0, voids: 0, pending: 0, decided: 0, hitRate: null };
}

function addOutcome(b: BucketStats, result: GradedPickerPlay['result']): void {
  if (result === 'HIT') {
    b.hits++;
    b.decided++;
  } else if (result === 'MISS') {
    b.misses++;
    b.decided++;
  } else if (result === 'VOID' || result === 'PUSH') {
    b.voids++;
  } else {
    b.pending++;
  }
}

function finalizeBucket(b: BucketStats): void {
  b.hitRate = b.decided > 0 ? parseFloat(((b.hits / b.decided) * 100).toFixed(1)) : null;
}

function resolveTargetDates(dates: string[], scope: 'today' | '7d' | 'all', todayIso: string): string[] {
  if (scope === 'today') return [todayIso];
  if (scope === '7d') {
    const baseMs = Date.parse(`${todayIso}T00:00:00Z`);
    const cutoffStr = Number.isFinite(baseMs)
      ? new Date(baseMs - 6 * 86400000).toISOString().slice(0, 10)
      : new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
    const out = dates.filter(d => d >= cutoffStr && d <= todayIso);
    if (!out.includes(todayIso)) out.push(todayIso);
    return out;
  }
  return dates;
}

/**
 * Calculates summary performance metrics for Today's Plays picker using strictly exclusive buckets.
 */
export function getPickerPerformance(
  sport: string,
  scope: 'today' | '7d' | 'all',
  todayIso: string,
  filterMarket: string = 'all',
  includeSamples: boolean | "imported" = false
): PickerPerformanceSummary {
  const dates = getStoredDates(sport);
  const targetDates = resolveTargetDates(dates, scope, todayIso);
  const normFilterMkt = filterMarket !== 'all' ? normalizeMarketKey(filterMarket) : 'all';

  const edge = emptyBucket();
  const safe = emptyBucket();
  const avoid = emptyBucket();
  const potd = emptyBucket();
  let defaultSafeThresh = 0.58;

  for (const d of targetDates) {
    const snap = includeSamples==="imported"?inMemorySeededSnapshots.get(sport+"_"+d):getDailyPickerSnapshot(sport, d);
    if (!snap || (snap.seeded && !includeSamples)) continue;
    if (snap.safeThreshold) defaultSafeThresh = snap.safeThreshold;

    const playsToScan = (snap.originalPlays && snap.originalPlays.length > 0) ? snap.originalPlays : snap.plays;
    for (const rawP of playsToScan) {
      const p = ensureExclusivePlay(rawP);
      if (normFilterMkt !== 'all' && normalizeMarketKey(p.market) !== normFilterMkt) continue;

      const effectiveResult = p.result; // As recorded, with discrepancies flagged separately.

      if (p.isEdge) addOutcome(edge, effectiveResult);
      else if (p.isSafe) addOutcome(safe, effectiveResult);
      else if (p.isAvoid) addOutcome(avoid, effectiveResult);

      if (p.isPotd) addOutcome(potd, effectiveResult);
    }
  }

  finalizeBucket(edge);
  finalizeBucket(safe);
  finalizeBucket(avoid);
  finalizeBucket(potd);

  const totalDecided = edge.decided + safe.decided;
  const totalPending = edge.pending + safe.pending + avoid.pending;

  return {
    sport,
    scope,
    safeThreshold: defaultSafeThresh,
    edge,
    safe,
    avoid,
    potd,
    totalDecided,
    totalPending
  };
}

export interface InspectedPickerPlay extends GradedPickerPlay {
  sport: string;
  date: string;
  conflictFlag?: boolean;
  conflictReason?: string;
  resolvedByBoxScore?: boolean;
  unitProfit?: number | null;
  breakEvenProb?: number | null;
  edgeBreakEven?: number | null;
  snapshotId?: string;
  sourceType?: 'user_snapshot' | 'daily_card';
}

/**
 * Loads all plays across stored picker snapshots for interactive inspection and auditing.
 * Flags any decided row inconsistent with its recorded actual, side and line (e.g. Mavrik Bourque).
 */
export function getPickerPlaysForInspection(
  sport: string, // 'nba' | 'nhl' | 'nfl' | 'mlb' | 'all'
  scope: 'today' | '7d' | 'all',
  todayIso: string,
  filterBucket: 'all' | 'edge' | 'safe' | 'avoid' = 'all',
  filterResult: 'all' | 'HIT' | 'MISS' | 'PUSH' | 'VOID' | 'PENDING' = 'all',
  filterMarket: string = 'all',
  potdOnly: boolean = false,
  targetSnapshotId?: string, includeSamples:boolean|"imported"=false
): InspectedPickerPlay[] {
  // If a specific saved snapshot ID is requested, load legs directly from that snapshot
  if (targetSnapshotId) {
    const snap = getUserPickerSnapshot(targetSnapshotId);
    if (snap) {
      const out: InspectedPickerPlay[] = [];
      const normFilterMkt = filterMarket !== 'all' ? normalizeMarketKey(filterMarket) : 'all';
      for (const leg of snap.legs) {
        if (potdOnly && !leg.isPotd) continue;
        if (normFilterMkt !== 'all' && normalizeMarketKey(leg.market) !== normFilterMkt) continue;
        if (filterBucket === 'edge' && snap.bucket !== 'edge') continue;
        if (filterBucket === 'safe' && snap.bucket !== 'safe') continue;

        const res = leg.result;
        const resolvedByBoxScore = false;
        const conflictReason = res === 'PUSH' && Number.isFinite(leg.actual) && leg.actual !== leg.line
          ? 'Recorded PUSH differs from supplied stat. Review the original result.' : undefined;

        if (filterResult === 'HIT' && res !== 'HIT') continue;
        if (filterResult === 'MISS' && res !== 'MISS') continue;
        if (filterResult === 'PUSH' && res !== 'PUSH') continue;
        if (filterResult === 'VOID' && res !== 'VOID') continue;
        if (filterResult === 'PENDING' && res !== null && res !== 'PENDING') continue;

        const conflict = auditGradeConflict({
          player: leg.player,
          market: leg.market,
          side: leg.side,
          line: leg.line,
          actual: leg.actual,
          result: res
        });

        out.push({
          id: leg.id,
          player: leg.player,
          team: leg.team,
          opp: leg.opp,
          market: leg.market,
          marketLabel: leg.marketLabel,
          side: leg.side,
          line: leg.line,
          odds: leg.odds,
          prob: leg.modelProb,
          edge: leg.edge,
          modelMu: leg.modelMu ?? undefined,
          isEdge: snap.bucket === 'edge',
          isSafe: snap.bucket === 'safe',
          isAvoid: snap.bucket === 'avoid',
          isPotd: Boolean(leg.isPotd),
          matchup: leg.matchup,
          result: res as any,
          actual: leg.actual,
          form: leg.form,
          unit: leg.unit,
          ev: leg.ev,
          sport: snap.sport,
          date: snap.slateDate,
          conflictFlag: !!conflictReason || conflict.hasConflict,
          conflictReason: conflictReason || conflict.reason,
          resolvedByBoxScore,
          unitProfit: leg.unitProfit,
          breakEvenProb: leg.breakEvenProb,
          edgeBreakEven: leg.edgeBreakEven,
          snapshotId: snap.snapshotId,
          sourceType: 'user_snapshot'
        });
      }
      return out;
    }
  }

  const sportsToScan = sport === 'all' ? ['nba', 'nhl', 'nfl', 'mlb'] : [sport];
  const out: InspectedPickerPlay[] = [];
  const normFilterMkt = filterMarket !== 'all' ? normalizeMarketKey(filterMarket) : 'all';

  for (const sp of sportsToScan) {
    const dates = getStoredDates(sp);
    const targetDates = resolveTargetDates(dates, scope, todayIso);

    for (const d of targetDates) {
      const snap = includeSamples==="imported"?inMemorySeededSnapshots.get(sp+"_"+d):getDailyPickerSnapshot(sp, d);
      if (!snap || (snap.seeded&&!includeSamples)) continue;

      const playsToScan = (snap.originalPlays && snap.originalPlays.length > 0) ? snap.originalPlays : snap.plays;
      for (const rawP of playsToScan) {
        const p = ensureExclusivePlay(rawP);
        if (potdOnly && !p.isPotd) continue;
        if (normFilterMkt !== 'all' && normalizeMarketKey(p.market) !== normFilterMkt) continue;

        if (filterBucket === 'edge' && !p.isEdge) continue;
        if (filterBucket === 'safe' && !p.isSafe) continue;
        if (filterBucket === 'avoid' && !p.isAvoid) continue;

        const res = p.result;
        const resolvedByBoxScore = false;
        const conflictReason = res === 'PUSH' && Number.isFinite(p.actual) && p.actual !== p.line
          ? 'Recorded PUSH differs from supplied stat. Review the original result.' : undefined;

        if (filterResult === 'HIT' && res !== 'HIT') continue;
        if (filterResult === 'MISS' && res !== 'MISS') continue;
        if (filterResult === 'PUSH' && res !== 'PUSH') continue;
        if (filterResult === 'VOID' && res !== 'VOID') continue;
        if (filterResult === 'PENDING' && res !== null) continue;

        const conflict = auditGradeConflict({
          player: p.player,
          market: p.market,
          side: p.side,
          line: p.line,
          actual: p.actual,
          result: res
        });
        const pricing = calculateContractPricing(p.prob, p.odds);

        out.push({
          ...p,
          result: res,
          sport: sp,
          date: d,
          conflictFlag: !!conflictReason || conflict.hasConflict,
          conflictReason: conflictReason || conflict.reason,
          resolvedByBoxScore,
          unitProfit: res === 'HIT' ? (pricing.decimalPrice ? pricing.decimalPrice - 1 : 0.909) : res === 'MISS' ? -1.0 : (res === 'PUSH' || res === 'VOID') ? 0.0 : null,
          breakEvenProb: pricing.breakEvenProb,
          edgeBreakEven: pricing.edgeBreakEven,
          sourceType: 'daily_card'
        });
      }
    }
  }

  // Sort: most recent date first, POTD first within date, then Edge, then prob descending
  out.sort((a, b) => {
    if (a.date !== b.date) return b.date.localeCompare(a.date);
    if (Boolean(a.isPotd) !== Boolean(b.isPotd)) return a.isPotd ? -1 : 1;
    if (a.isEdge !== b.isEdge) return a.isEdge ? -1 : 1;
    if (a.isSafe !== b.isSafe) return a.isSafe ? -1 : 1;
    return b.prob - a.prob;
  });

  return out;
}

/**
 * Aggregates picker performance across ALL sports models.
 */
export function getAllSportsPickerPerformance(
  scope: 'today' | '7d' | 'all',
  todayIso: string,
  filterMarket: string = 'all',
  includeSamples: boolean = false
): PickerPerformanceSummary {
  const sports = ['nba', 'nhl', 'nfl', 'mlb'];
  const edge = emptyBucket();
  const safe = emptyBucket();
  const avoid = emptyBucket();
  const potd = emptyBucket();

  for (const sp of sports) {
    const perf = getPickerPerformance(sp, scope, todayIso, filterMarket, includeSamples);
    edge.hits += perf.edge.hits;
    edge.misses += perf.edge.misses;
    edge.voids += perf.edge.voids;
    edge.pending += perf.edge.pending;
    edge.decided += perf.edge.decided;

    safe.hits += perf.safe.hits;
    safe.misses += perf.safe.misses;
    safe.voids += perf.safe.voids;
    safe.pending += perf.safe.pending;
    safe.decided += perf.safe.decided;

    avoid.hits += perf.avoid.hits;
    avoid.misses += perf.avoid.misses;
    avoid.voids += perf.avoid.voids;
    avoid.pending += perf.avoid.pending;
    avoid.decided += perf.avoid.decided;

    if (perf.potd) {
      potd.hits += perf.potd.hits;
      potd.misses += perf.potd.misses;
      potd.voids += perf.potd.voids;
      potd.pending += perf.potd.pending;
      potd.decided += perf.potd.decided;
    }
  }

  finalizeBucket(edge);
  finalizeBucket(safe);
  finalizeBucket(avoid);
  finalizeBucket(potd);

  return {
    sport: 'all',
    scope,
    safeThreshold: 0.58,
    edge,
    safe,
    avoid,
    potd,
    totalDecided: edge.decided + safe.decided,
    totalPending: edge.pending + safe.pending + avoid.pending
  };
}

export function downloadPickerExport(filename: string, content: string, mimeType: string = 'text/csv'): void {
  if (typeof window === 'undefined') return;
  const blob = new Blob([content], { type: `${mimeType};charset=utf-8;` });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', filename);
  link.style.visibility = 'hidden';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/**
 * Generates full row-by-row dataset CSV of picker plays (strict exclusive bucket + POTD flag).
 */
function contractKey(p:InspectedPickerPlay) {
  return [p.date,p.sport,p.team,p.opp,normalizePlayerName(p.player),normalizeMarketKey(p.market),p.side.toUpperCase(),p.line].join('|');
}

function exportRows(sport:string, scope:'today'|'7d'|'all', today:string) {
  type RecordRow = InspectedPickerPlay & {view?:string; captured?:string; sourceLeg?:string; modelVersion?:string; dataVersion?:string};
  const rows:RecordRow[]=getPickerPlaysForInspection(sport,scope,today,'all','all','all',false,undefined,true);
  const captured=new Map<string,string>();
  for (const row of rows) {
    const key=row.sport+'_'+row.date;
    if(!captured.has(key)){
      const s=getDailyPickerSnapshot(row.sport,row.date);
      const time=new Date(row.id?.toString().startsWith('seed:') ? NaN : (s?.lockedAt ?? s?.timestamp ?? NaN));
      captured.set(key,Number.isFinite(time.getTime())?time.toISOString():'');
    }
    const proof=getDailyPickerSnapshot(row.sport,row.date)?.modelProvenance;
    row.modelVersion=proof?.modelVersion;row.dataVersion=proof?.dataVersion;
    row.captured=captured.get(key);
  }
  for(const sp of (sport==='all'?['nhl','nba','mlb','nfl']:[sport])){
    for(const snap of listUserPickerSnapshots(sp)){
      if(!resolveTargetDates([snap.slateDate],scope,today).includes(snap.slateDate)) continue;
      const inspected=getPickerPlaysForInspection(sp,scope,today,'all','all','all',false,snap.snapshotId);
      inspected.forEach((p,i)=>{
        const l=snap.legs[i];
        rows.push({...p,playerId:l.playerId,gameId:l.gameId,inputs:l.inputs,availability:l.availability,
          quoteTime:l.quoteTime,sportsbook:l.sportsbook,bothOdds:l.bothOdds,view:snap.view,modelVersion:snap.modelProvenance?.modelVersion,dataVersion:snap.modelProvenance?.dataVersion,captured:snap.capturedAtUtc,sourceLeg:l.legId});
      });
    }
  }
  return rows.sort((a,b)=>b.date.localeCompare(a.date));
}

export function exportPickerFullDatasetCsv(sport:string,scope:'today'|'7d'|'all',todayIso:string):string {
  const rows=exportRows(sport,scope,todayIso);
  const header='Date,Sport,Matchup,Player,Team,Opponent,Market,Side,Line,Odds,Model_Win_Prob,Model_Mu,Edge_pp,Buckets,Result,Actual_Stat,Is_POTD,Source,Snapshot_ID,View,Captured_UTC,Leg_ID,Game_ID,Player_ID,Book,Quote_Time,Over,Under,Inputs,Availability,EV,Contract_Key,Review,Model_Version,Data_Version';
  const review = (p:InspectedPickerPlay) => {
    const key=[p.date,p.team,p.opp,p.player,p.side.toUpperCase(),p.line].join('|');
    const note=p.sport==='nhl' && normalizeMarketKey(p.market)==='shots' ? (seedReview as Record<string,string>)[key] : '';
    return [p.conflictReason,note].filter(Boolean).join(' ');
  };
  const field=(x:unknown)=>{
    const v=String(x??'');
    return /[",\n\r]/.test(v)?'"'+v.replace(/"/g,'""')+'"':v;
  };
  return [header,...rows.map(p=>[p.date,p.sport.toUpperCase(),p.matchup || [p.team,p.opp].join(' vs '),p.player,p.team,p.opp,p.marketLabel||p.market,
    p.side.toUpperCase(),p.line,p.odds,p.prob==null?'':(100*p.prob).toFixed(4)+'%',p.modelMu,p.edge,p.originalBucket ?? (p.isEdge?'EDGE':p.isSafe?'SAFE':p.isAvoid?'AVOID':'UNCLASSIFIED'),
    p.result==='HIT'?'WON':p.result==='MISS'?'LOST':p.result??'PENDING',p.actual,p.isPotd?'POTD':'',String(p.id).startsWith('seed:')?'historical_sample':p.sourceType,p.snapshotId??('daily_'+p.sport+'_'+p.date),
    p.view,p.captured,p.sourceLeg??p.id,p.gameId,p.playerId,p.sportsbook,p.quoteTime,p.overOdds??p.bothOdds?.overOdds,p.underOdds??p.bothOdds?.underOdds,
    p.inputsSource??p.inputs,p.availability,p.ev,contractKey(p),review(p),p.modelVersion,p.dataVersion].map(field).join(','))].join('\n');
}

/**
 * Generates game-by-game aggregated CSV of picker performance with win rate per game matchup (exclusive buckets).
 */
export function exportPickerGameByGameCsv(
  sport: string,
  scope: 'today' | '7d' | 'all',
  todayIso: string
): string {
  const unique = new Map<string,InspectedPickerPlay>();
  for (const row of exportRows(sport, scope, todayIso)) {
    const key = contractKey(row);
    if (!unique.has(key) || (!unique.get(key)?.result && row.result)) unique.set(key,row);
  }
  const plays = [...unique.values()];

  const gamesMap = new Map<string, {
    date: string;
    sport: string;
    matchup: string;
    totalPlays: number;
    edgePlays: number;
    safePlays: number;
    hits: number;
    misses: number;
    pushes: number;
    voids: number;
    pending: number;
    decided: number;
  }>();

  for (const p of plays) {
    const matchup = p.team && p.opp ? [p.team,p.opp].sort().join(' vs ') : p.matchup || 'UNK';
    const key = `${p.date}_${p.sport}_${matchup}`;
    if (!gamesMap.has(key)) {
      gamesMap.set(key, {
        date: p.date,
        sport: p.sport.toUpperCase(),
        matchup,
        totalPlays: 0,
        edgePlays: 0,
        safePlays: 0,
        hits: 0,
        misses: 0,
        pushes: 0,
        voids: 0,
        pending: 0,
        decided: 0
      });
    }

    const g = gamesMap.get(key)!;
    g.totalPlays++;
    if (p.isEdge) g.edgePlays++;
    else if (p.isSafe) g.safePlays++;
    if (p.result === 'HIT') { g.hits++; g.decided++; }
    else if (p.result === 'MISS') { g.misses++; g.decided++; }
    else if (p.result === 'PUSH') { g.pushes++; }
    else if (p.result === 'VOID') { g.voids++; }
    else { g.pending++; }
  }

  const headers = [
    'Date',
    'Sport',
    'Matchup',
    'Total_Plays',
    'Edge_Plays',
    'Safe_Plays',
    'Hits_Won',
    'Misses_Lost',
    'Pushes',
    'Voids',
    'Pending',
    'Decided',
    'Win_Rate_Pct'
  ];

  const rows: string[] = [];
  for (const g of gamesMap.values()) {
    const winRate = g.decided > 0 ? ((g.hits / g.decided) * 100).toFixed(1) + '%' : '—';
    rows.push([
      g.date,
      g.sport,
      `"${g.matchup}"`,
      g.totalPlays,
      g.edgePlays,
      g.safePlays,
      g.hits,
      g.misses,
      g.pushes,
      g.voids,
      g.pending,
      g.decided,
      winRate
    ].join(','));
  }

  return [headers.join(','), ...rows].join('\n');
}

/**
 * Deprecated. Imported stat disagreements are review-only.
 */
export function resolveConflictsUsingBoxScore(_sport?: string): number {
  // Kept for older callers. Never overwrite grades based on an imported stat.
  return 0;
}


