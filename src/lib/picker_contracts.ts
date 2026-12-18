/**
 * Gatekeep Sports Desk — Explicit Snapshot Contracts, Contract Grading & Focused Trial Ranking
 *
 * Implements P0 & P1 requirements:
 * 1. P0: Exact ordered snapshot preservation (full metadata, stable leg IDs, prices, provenance).
 * 2. P0: Deterministic contract grading against official actuals, separate unit payouts, DNP voids,
 *        and conflict auditing (e.g. Mavrik Bourque regression detection).
 * 3. P1: Focused EDGE paper trial ranking (max 10 plays, EV descending, tie-breaks, deduplication).
 * 4. P1: Unambiguous price & break-even edge math (1/d, 100*(p - 1/d), p*d - 1).
 */

import { PlayItem } from '../components/common/TodaysPlaysSection';
import { PlayerCardForm } from './player_card_form';
import { americanToDecimal, americanToImplied, fmtAmerican } from './odds';
import { evaluatePlayFormGate } from './form_gates';
import { normalizeMarketKey, normalizePlayerName } from './picker_grading';

/* ----------------------------------------------------------------------------
 * CONTRACT INTERFACES
 * ---------------------------------------------------------------------------- */

export interface SavedSnapshotFilterSettings {
  maxJuice: number;
  minEdge?: number;
  safeThreshold?: number;
  enforceForm?: boolean;
  minL5Floor?: number;
  formFloor?: number;
  strictMu?: boolean;
}

export interface SavedPickerLeg {
  /** 0-indexed position in the copied list */
  position: number;
  /** Original offer or play ID */
  id: string | number;
  /** Guaranteed unique stable leg identity across snapshots */
  legId: string;
  gameId?: string;
  playerId?: string | number;
  player: string;
  team: string;
  opp: string;
  matchup?: string;
  scheduledStart?: string;
  market: string;
  marketLabel?: string;
  side: 'OVER' | 'UNDER' | 'over' | 'under';
  line: number;
  sportsbook?: string;
  odds: number | null;
  decimalPrice: number | null;
  bothOdds?: {
    overOdds: number | null;
    underOdds: number | null;
  };
  quoteTime?: string;
  modelProb: number;
  breakEvenProb: number;
  edgeBreakEven: number;
  edgeDeVigged?: number | null;
  edge: number;
  ev: number | null;
  modelMu?: number | null;
  r?: number | null;
  dispersion?: number | null;
  bucket?: 'EDGE' | 'SAFE' | 'AVOID' | 'UNASSIGNED' | string;
  inputs: 'REAL' | 'ESTIMATED' | 'UNKNOWN';
  availability: string;
  form?: PlayerCardForm;
  formL5Pct?: number | null;
  formL10Pct?: number | null;
  formL5Games?: number;
  formL10Games?: number;
  formL5Hits?: number | null;
  formL10Hits?: number | null;
  formL5Avg?: number | null;
  formL10Avg?: number | null;
  bothStrong?: boolean;
  gateReason?: string | null;
  isPotd?: boolean;
  pWin?: number;
  pPush?: number;
  pLoss?: number;
  engineTag?: string;
  engineReason?: string;
  isEngineQualified?: boolean;
  unit?: string;

  /** Grading & Outcome */
  result: 'HIT' | 'MISS' | 'PUSH' | 'VOID' | 'PENDING' | 'UNRESOLVED' | null;
  actual: number | null;
  /** Profit per 1 unit risked from locked price (+d-1 on HIT, -1.0 on MISS, 0.0 on PUSH/VOID) */
  unitProfit: number | null;
  gradeAudit?: {
    previousResult?: string | null;
    evidence?: string;
    reason?: string;
    gradedAt?: number;
    conflict?: boolean;
    conflictReason?: string;
  };
}

export interface SavedPickerSnapshot {
  snapshotId: string;
  sport: string;
  sourceSlateId: string;
  slateDate: string;
  capturedAtUtc: string;
  capturedAtMs: number;
  lockTimezone: string;
  lockTimeFormatted: string;
  bucket: 'edge' | 'safe' | 'avoid' | 'all';
  marketFilter: string;
  view: 'full' | 'focused';
  activeFilters: SavedSnapshotFilterSettings;
  rankingVersion: string;
  modelProvenance: {
    modelVersion: string;
    dataVersion: string;
  };
  label?: string;
  isUserSelection: boolean;
  legs: SavedPickerLeg[];
  legacySnapshot?: boolean;
  exactSubsetRecoverable?: boolean;
}

/* ----------------------------------------------------------------------------
 * STORAGE CONSTANTS & HELPERS
 * ---------------------------------------------------------------------------- */

export const USER_SNAP_PREFIX = 'gatekeep_user_snap_v2_';
export const USER_SNAP_INDEX_PREFIX = 'gatekeep_user_snaps_idx_v2_';
export const USER_SNAP_DATE_INDEX_PREFIX = 'gatekeep_user_snaps_date_v2_';

const memorySnapStore = new Map<string, string>();

function safeGetItem(key: string): string | null {
  try {
    if (typeof localStorage !== 'undefined') {
      const v = localStorage.getItem(key);
      if (v !== null) return v;
    }
  } catch { /* ignore */ }
  return memorySnapStore.get(key) || null;
}

function safeSetItem(key:string,val:string){
  if(typeof localStorage!=='undefined'){
    try{
      localStorage.setItem(key,val);
      if(localStorage.getItem(key)!==val)throw Error('Verify failed');
    }catch{
      if(typeof window!=='undefined')window.dispatchEvent(new Event('gatekeep_capture_error'));
      throw Error('Could not save the selection. Keep this window open and export a private backup.');
    }
  }
  memorySnapStore.set(key,val);
}

function safeRemoveItem(key: string): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(key);
    }
  } catch { /* ignore */ }
  memorySnapStore.delete(key);
}

/* ----------------------------------------------------------------------------
 * TIMEZONE & DISPLAY FORMATTING
 * ---------------------------------------------------------------------------- */

export function resolveUserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export function formatLockTimeWithZone(timestamp: number, timeZone?: string): string {
  const tz = timeZone || resolveUserTimezone();
  try {
    const d = new Date(timestamp);
    const parts = new Intl.DateTimeFormat('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: tz,
      timeZoneName: 'short'
    }).formatToParts(d);

    const hour = parts.find(p => p.type === 'hour')?.value || '00';
    const minute = parts.find(p => p.type === 'minute')?.value || '00';
    let tzName = parts.find(p => p.type === 'timeZoneName')?.value || '';

    // Standardize North American timezone abbreviations
    if (/^[P]D?S?T$/i.test(tzName)) tzName = 'PT';
    else if (/^[E]D?S?T$/i.test(tzName)) tzName = 'ET';
    else if (/^[C]D?S?T$/i.test(tzName)) tzName = 'CT';
    else if (/^[M]D?S?T$/i.test(tzName)) tzName = 'MT';

    return `${hour}:${minute}${tzName ? ` ${tzName}` : ''}`;
  } catch {
    const d = new Date(timestamp);
    const h = String(d.getHours()).padStart(2, '0');
    const m = String(d.getMinutes()).padStart(2, '0');
    return `${h}:${m}`;
  }
}

/* ----------------------------------------------------------------------------
 * UNAMBIGUOUS PRICING & BREAK-EVEN CALCULATIONS (P1)
 * ---------------------------------------------------------------------------- */

export interface ContractPricingDetails {
  decimalPrice: number | null;
  breakEvenProb: number;
  edgeBreakEven: number;
  ev: number | null;
  evPercent: number | null;
}

/**
 * For NHL markets with decimal price d, chosen-side win probability p, and push probability pPush:
 *  - Break-even probability = 1 / d
 *  - Edge over break-even, in percentage points = 100 * (p - 1/d)
 *  - Unconditional expected net return per unit risked = p * (d - 1) - (1 - p - pPush)
 */
export function calculateContractPricing(prob: number, odds: number | null, pPush: number = 0): ContractPricingDetails {
  if (odds === null || odds === undefined || !Number.isFinite(odds)) {
    return {
      decimalPrice: null,
      breakEvenProb: 0.5,
      edgeBreakEven: 0,
      ev: null,
      evPercent: null
    };
  }

  const decimalPrice = americanToDecimal(odds);
  const breakEvenProb = americanToImplied(odds); // equals 1 / decimalPrice
  const edgeBreakEven = (prob - breakEvenProb) * 100;
  const pLoss = Math.max(0, 1 - prob - pPush);
  const ev = prob * (decimalPrice - 1) - pLoss;
  const evPercent = ev * 100;

  return {
    decimalPrice,
    breakEvenProb,
    edgeBreakEven,
    ev,
    evPercent
  };
}

/* ----------------------------------------------------------------------------
 * CONTRACT CONFLICT DETECTION (P0)
 * ---------------------------------------------------------------------------- */

export interface GradeConflictAudit {
  hasConflict: boolean;
  reason?: string;
  expectedResult?: 'HIT' | 'MISS' | 'PUSH';
}

/**
 * Flag any decided row inconsistent with its recorded actual, side and line.
 * Historical regression example: Mavrik Bourque, Dec 5: Points UNDER 0.5, actual 0, result LOST.
 * Flags that conflict for review without silently rewriting it.
 */
export function auditGradeConflict(play: {
  player?: string;
  market?: string;
  side: string;
  line: number;
  actual: number | null | undefined;
  result: string | null | undefined;
}): GradeConflictAudit {
  if (play.actual === null || play.actual === undefined || !Number.isFinite(play.actual)) {
    return { hasConflict: false };
  }
  if (!play.result || (play.result !== 'HIT' && play.result !== 'MISS' && play.result !== 'WON' && play.result !== 'LOST')) {
    return { hasConflict: false };
  }

  const sideUpper = play.side.toUpperCase().trim();
  const actual = play.actual;
  const line = play.line;
  const isWon = play.result === 'HIT' || play.result === 'WON';
  const isLost = play.result === 'MISS' || play.result === 'LOST';

  let expected: 'HIT' | 'MISS' | 'PUSH';
  if (actual === line) {
    expected = 'PUSH';
  } else if (sideUpper === 'OVER') {
    expected = actual > line ? 'HIT' : 'MISS';
  } else if (sideUpper === 'UNDER') {
    expected = actual < line ? 'HIT' : 'MISS';
  } else {
    return { hasConflict: false };
  }

  if (expected === 'HIT' && isLost) {
    const plName = play.player || 'Player';
    const mkt = play.market || 'stat';
    return {
      hasConflict: true,
      expectedResult: 'HIT',
      reason: `Recorded LOST but contract math indicates WIN (${plName} ${mkt} ${sideUpper} ${line} with actual ${actual})`
    };
  }

  if (expected === 'MISS' && isWon) {
    const plName = play.player || 'Player';
    const mkt = play.market || 'stat';
    return {
      hasConflict: true,
      expectedResult: 'MISS',
      reason: `Recorded WON but contract math indicates LOSS (${plName} ${mkt} ${sideUpper} ${line} with actual ${actual})`
    };
  }

  return { hasConflict: false, expectedResult: expected };
}

/* ----------------------------------------------------------------------------
 * CONTRACT LEGS GRADING (P0)
 * ---------------------------------------------------------------------------- */

export interface OfficialPlayerOutcome {
  actual?: number | null;
  dnp?: boolean;
  scratched?: boolean;
  minutes?: number | null;
  isFinal?: boolean;
  ambiguous?: boolean;
}

/**
 * Grades a frozen contract leg against official actuals:
 *  - Determine HIT, MISS or PUSH from its own side and line.
 *  - Calculate unit profit from its own locked price (+d-1 on HIT, -1.0 on MISS, 0.0 on PUSH/VOID).
 *  - Treat confirmed DNP as VOID (excluded from win-rate denominators).
 *  - Treat confirmed participant with actual 0 as 0 (UNDER 0.5 with actual 0 is HIT).
 *  - Leave missing stats, ambiguous matches, or incomplete box scores PENDING or UNRESOLVED.
 */
export function gradeContractLeg(
  leg: SavedPickerLeg,
  outcome: OfficialPlayerOutcome | null | undefined
): {
  result: 'HIT' | 'MISS' | 'PUSH' | 'VOID' | 'PENDING' | 'UNRESOLVED';
  actual: number | null;
  unitProfit: number | null;
  audit?: SavedPickerLeg['gradeAudit'];
} {
  if (!outcome) {
    return {
      result: leg.result ?? 'PENDING',
      actual: leg.actual ?? null,
      unitProfit: leg.unitProfit ?? null
    };
  }

  if (outcome.ambiguous) {
    return {
      result: 'UNRESOLVED',
      actual: null,
      unitProfit: 0.0,
      audit: {
        previousResult: leg.result,
        reason: 'Ambiguous player identity match in official box score',
        gradedAt: Date.now()
      }
    };
  }

  // Confirmed DNP / scratched
  const isDnp = Boolean(
    outcome.dnp ||
    outcome.scratched ||
    (outcome.isFinal && outcome.minutes !== undefined && outcome.minutes === 0)
  );

  if (isDnp) {
    return {
      result: 'VOID',
      actual: 0,
      unitProfit: 0.0,
      audit: {
        previousResult: leg.result,
        reason: 'Confirmed DNP / scratched',
        gradedAt: Date.now()
      }
    };
  }

  // Not yet final and no official actual reported
  if (!outcome.isFinal && (outcome.actual === null || outcome.actual === undefined)) {
    return {
      result: 'PENDING',
      actual: null,
      unitProfit: null
    };
  }

  // Final game but stat missing
  if (outcome.actual === null || outcome.actual === undefined || !Number.isFinite(outcome.actual)) {
    return {
      result: 'PENDING',
      actual: null,
      unitProfit: null,
      audit: {
        previousResult: leg.result,
        reason: 'Missing official stat from box score',
        gradedAt: Date.now()
      }
    };
  }

  const actual = Number(outcome.actual);
  const line = Number(leg.line);
  const side = leg.side.toUpperCase().trim();
  const decimalPrice = leg.decimalPrice ?? (leg.odds != null ? americanToDecimal(leg.odds) : 1.909);

  let result: 'HIT' | 'MISS' | 'PUSH';
  let unitProfit: number;

  if (actual === line) {
    result = 'PUSH';
    unitProfit = 0.0;
  } else if (side === 'OVER') {
    if (actual > line) {
      result = 'HIT';
      unitProfit = decimalPrice - 1;
    } else {
      result = 'MISS';
      unitProfit = -1.0;
    }
  } else {
    // UNDER
    if (actual < line) {
      result = 'HIT';
      unitProfit = decimalPrice - 1;
    } else {
      result = 'MISS';
      unitProfit = -1.0;
    }
  }

  // Check for conflict if there was a previous conflicting grade
  const conflictAudit = auditGradeConflict({
    player: leg.player,
    market: leg.market,
    side: leg.side,
    line: leg.line,
    actual,
    result
  });

  return {
    result,
    actual,
    unitProfit: Math.round(unitProfit * 1000) / 1000,
    audit: {
      previousResult: leg.result,
      reason: 'Graded against official actual',
      gradedAt: Date.now(),
      conflict: conflictAudit.hasConflict,
      conflictReason: conflictAudit.reason
    }
  };
}

/* ----------------------------------------------------------------------------
 * FOCUSED EDGE PAPER TRIAL RANKING (P1)
 * ---------------------------------------------------------------------------- */

/**
 * Predeclared Focused EDGE trial ranking:
 * 1. Start with eligible upcoming games, REAL inputs, eligible availability,
 *    existing form and usage gates, and a real chosen-side sportsbook price within user's juice limit.
 * 2. Rank by expected net return at the posted price, descending (ev = p * decimal - 1).
 * 3. Break ties by chosen-side model probability, descending, then by stable contract/offer ID.
 * 4. Keep at most one offer per game/player/market in Focused.
 * 5. Capped at 10 plays (allows fewer, including zero).
 */
export function rankFocusedEdgePlays<T extends PlayItem>(
  plays: T[],
  options?: {
    maxJuice?: number;
    cap?: number;
    sport?: string;
  }
): T[] {
  const maxJuice = options?.maxJuice ?? 175;
  const cap = options?.cap ?? 10;

  // Filter eligible candidates
  const eligible: { play: T; ev: number; prob: number; idStr: string; groupKey: string }[] = [];

  for (const p of plays) {
    // Must be priced with real odds within juice limit
    if (p.odds === null || p.odds === undefined || !Number.isFinite(p.odds)) continue;
    if (p.hasOdds === false || p.hasMarket === false) continue;
    if (p.odds < 0 && Math.abs(p.odds) > maxJuice) continue;

    // Real inputs only
    const inputs = (p as any).inputsSource || (p as any).inputs || 'UNKNOWN';
    if (inputs !== 'REAL') continue;

    // Availability
    const avail = String((p as any).avail || (p as any).availability || 'UNKNOWN').toUpperCase();
    if (avail !== 'ACTIVE' || p.engineTag === 'PASS' || p.isEngineQualified === false) continue;

    const prob = p.pLean ?? p.prob ?? 0.5;
    if (prob < 0.60 - 1e-9) continue;
    if (p.edge <= 0) continue;

    // Form gates: form >= 70%, L5 >= 60%, strict mu clearance
    const side = String(p.side || 'OVER').toUpperCase() as 'OVER' | 'UNDER';
    const gate = evaluatePlayFormGate({
      form: p.form,
      mu: p.modelMu ?? undefined,
      line: p.line,
      side,
      formFloor: 70,
      minL5Floor: 60,
      enforceForm: true,
      strictMu: true
    });
    if (!gate.passed) continue;

    const pricing = calculateContractPricing(p.pWin ?? prob * (1-(p.pPush ?? 0)), p.odds, p.pPush ?? 0);
    const ev = pricing.ev ?? 0;
    if (ev <= 0) continue; // Must have positive expected net return

    const playerNorm = normalizePlayerName(p.player);
    const mktNorm = normalizeMarketKey(p.market);
    const teamNorm = (p.team || '').trim().toUpperCase();
    const groupKey = `${teamNorm}|${playerNorm}|${mktNorm}`;

    eligible.push({
      play: p,
      ev,
      prob,
      idStr: String(p.id || `${playerNorm}_${mktNorm}_${p.line}`),
      groupKey
    });
  }

  // Predeclared ranking:
  // 1. Expected net return descending
  // 2. Model probability descending
  // 3. Stable contract/offer ID ascending
  eligible.sort((a, b) => {
    const evDiff = b.ev - a.ev;
    if (Math.abs(evDiff) > 1e-5) return evDiff;

    const probDiff = b.prob - a.prob;
    if (Math.abs(probDiff) > 1e-5) return probDiff;

    return a.idStr.localeCompare(b.idStr);
  });

  // Deduplicate: Keep at most one offer per game/player/market in Focused
  const seenGroups = new Set<string>();
  const focused: T[] = [];

  for (const item of eligible) {
    if (seenGroups.has(item.groupKey)) continue;
    seenGroups.add(item.groupKey);
    focused.push(item.play);
    if (focused.length >= cap) break;
  }

  return focused;
}

/* ----------------------------------------------------------------------------
 * SNAPSHOT PERSISTENCE & CATALOG (P0)
 * ---------------------------------------------------------------------------- */

export function generateSnapshotId(sport: string, date: string): string {
  const ts = Date.now();
  const rand = Math.random().toString(36).slice(2, 7);
  return `snap_${sport.toLowerCase()}_${date}_${ts}_${rand}`;
}

export function saveUserPickerSnapshot(snapshot: SavedPickerSnapshot): SavedPickerSnapshot {
  if (!snapshot.snapshotId) {
    snapshot.snapshotId = generateSnapshotId(snapshot.sport, snapshot.slateDate);
  }

  const snapKey = `${USER_SNAP_PREFIX}${snapshot.snapshotId}`;
  safeSetItem(snapKey, JSON.stringify(snapshot));

  // Update per-sport-and-date index
  const dateIdxKey = `${USER_SNAP_DATE_INDEX_PREFIX}${snapshot.sport.toLowerCase()}_${snapshot.slateDate}`;
  let dateIds: string[] = [];
  try {
    const raw = safeGetItem(dateIdxKey);
    if (raw) dateIds = JSON.parse(raw);
  } catch { /* ignore */ }
  if (!dateIds.includes(snapshot.snapshotId)) {
    dateIds.push(snapshot.snapshotId);
    safeSetItem(dateIdxKey, JSON.stringify(dateIds));
  }

  // Update per-sport global index
  const sportIdxKey = `${USER_SNAP_INDEX_PREFIX}${snapshot.sport.toLowerCase()}`;
  let sportIds: string[] = [];
  try {
    const raw = safeGetItem(sportIdxKey);
    if (raw) sportIds = JSON.parse(raw);
  } catch { /* ignore */ }
  if (!sportIds.includes(snapshot.snapshotId)) {
    sportIds.push(snapshot.snapshotId);
    safeSetItem(sportIdxKey, JSON.stringify(sportIds));
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('gatekeep_user_snapshot_saved', { detail: { snapshotId: snapshot.snapshotId, sport: snapshot.sport, date: snapshot.slateDate } }));
  }

  return snapshot;
}

export function getUserPickerSnapshot(snapshotId: string): SavedPickerSnapshot | null {
  try {
    const raw = safeGetItem(`${USER_SNAP_PREFIX}${snapshotId}`);
    if (raw) {
      return JSON.parse(raw) as SavedPickerSnapshot;
    }
  } catch { /* ignore */ }
  return null;
}

export function listUserPickerSnapshots(sport: string, slateDate?: string): SavedPickerSnapshot[] {
  const sportKey = sport.toLowerCase();
  let ids: string[] = [];

  if (slateDate) {
    try {
      const raw = safeGetItem(`${USER_SNAP_DATE_INDEX_PREFIX}${sportKey}_${slateDate}`);
      if (raw) ids = JSON.parse(raw);
    } catch { /* ignore */ }
  } else {
    try {
      const raw = safeGetItem(`${USER_SNAP_INDEX_PREFIX}${sportKey}`);
      if (raw) ids = JSON.parse(raw);
    } catch { /* ignore */ }
  }

  const out: SavedPickerSnapshot[] = [];
  const found = new Set<string>(Array.isArray(ids) ? ids : []);
  try {
    for (let i=0;i<localStorage.length;i++) {
      const key=localStorage.key(i);
      if (key?.startsWith(USER_SNAP_PREFIX)) found.add(key.slice(USER_SNAP_PREFIX.length));
    }
  } catch { /* index remains available */ }
  for (const id of found) {
    const snap = getUserPickerSnapshot(id);
    if (snap && snap.snapshotId === id && snap.sport?.toLowerCase() === sportKey && (!slateDate || snap.slateDate === slateDate) && Array.isArray(snap.legs)) out.push(snap);
  }

  // Sort newest first
  out.sort((a, b) => b.capturedAtMs - a.capturedAtMs);
  return out;
}

export function deleteUserPickerSnapshot(snapshotId: string): boolean {
  const snap = getUserPickerSnapshot(snapshotId);
  if (!snap) return false;

  safeRemoveItem(`${USER_SNAP_PREFIX}${snapshotId}`);

  // Remove from date index
  const dateIdxKey = `${USER_SNAP_DATE_INDEX_PREFIX}${snap.sport.toLowerCase()}_${snap.slateDate}`;
  try {
    const raw = safeGetItem(dateIdxKey);
    if (raw) {
      const ids: string[] = JSON.parse(raw);
      const filtered = ids.filter(i => i !== snapshotId);
      safeSetItem(dateIdxKey, JSON.stringify(filtered));
    }
  } catch { /* ignore */ }

  // Remove from sport index
  const sportIdxKey = `${USER_SNAP_INDEX_PREFIX}${snap.sport.toLowerCase()}`;
  try {
    const raw = safeGetItem(sportIdxKey);
    if (raw) {
      const ids: string[] = JSON.parse(raw);
      const filtered = ids.filter(i => i !== snapshotId);
      safeSetItem(sportIdxKey, JSON.stringify(filtered));
    }
  } catch { /* ignore */ }

  return true;
}

/**
 * Migration helper: loads legacy daily snapshot and converts it into a typed SavedPickerSnapshot
 * with legacySnapshot: true and exactSubsetRecoverable: false flags.
 */
export function migrateLegacyDailySnapshot(sport: string, date: string): SavedPickerSnapshot | null {
  try {
    const raw = safeGetItem(`gatekeep_picker_snap_v1_${sport.toLowerCase()}_${date}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.plays)) return null;

    const legs: SavedPickerLeg[] = parsed.plays.map((p: any, idx: number) => {
      const pricing = calculateContractPricing(p.prob ?? 0.5, p.odds ?? null);
      const side = String(p.side || 'OVER').toUpperCase() as 'OVER' | 'UNDER';
      return {
        position: idx,
        id: p.id,
        legId: `legacy_${p.id}_${idx}`,
        player: p.player,
        team: p.team || '',
        opp: p.opp || '',
        market: p.market,
        marketLabel: p.marketLabel,
        side,
        line: Number(p.line),
        sportsbook: p.sportsbook || p.book || undefined,
        odds: p.odds ?? null,
        decimalPrice: pricing.decimalPrice,
        modelProb: p.prob ?? 0.5,
        breakEvenProb: pricing.breakEvenProb,
        edgeBreakEven: pricing.edgeBreakEven,
        edge: p.edge ?? 0,
        ev: pricing.ev,
        inputs: (p.inputs || p.inputsSource || 'UNKNOWN') as 'REAL' | 'ESTIMATED' | 'UNKNOWN',
        availability: String(p.availability || p.avail || 'UNKNOWN'),
        bucket: p.bucket || (p.isEdge ? 'EDGE' : (p.isSafe ? 'SAFE' : 'UNASSIGNED')),
        modelMu: p.modelMu ?? p.mu ?? null,
        r: p.r ?? p.dispersion ?? null,
        form: p.form,
        result: p.result ?? null,
        actual: p.actual ?? null,
        unitProfit: p.result === 'HIT' ? (pricing.decimalPrice ? pricing.decimalPrice - 1 : 0.91) : p.result === 'MISS' ? -1.0 : 0.0
      };
    });

    const lockTime = parsed.lockedAtFormatted || '00:00';
    return {
      snapshotId: `legacy_${sport}_${date}`,
      sport: sport.toLowerCase(),
      sourceSlateId: `slate_${sport}_${date}`,
      slateDate: date,
      capturedAtUtc: new Date(parsed.timestamp || Date.now()).toISOString(),
      capturedAtMs: parsed.timestamp || Date.now(),
      lockTimezone: 'UTC',
      lockTimeFormatted: lockTime,
      bucket: 'all',
      marketFilter: 'all',
      view: 'full',
      activeFilters: { maxJuice: 175, safeThreshold: parsed.safeThreshold ?? 0.58 },
      rankingVersion: 'legacy_v1',
      modelProvenance: { modelVersion: 'unknown', dataVersion: 'unknown' },
      isUserSelection: false,
      legs,
      legacySnapshot: true,
      exactSubsetRecoverable: false
    };
  } catch {
    return null;
  }
}
