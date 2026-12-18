/**
 * Pick of the Day Engine — Rule B (All 4 Sports: NBA, NHL, NFL, MLB)
 *
 * Eligibility (all required):
 *   1. Posted book line + price on the chosen side (odds imported for this slate)
 *   2. EV > 0 at that posted price
 *   3. |edge_pp| <= 50
 *   4. Form gate (default on, floor 70%): L5 hit% >= 70 AND L10 hit% >= 70 vs that exact line & side.
 *      Missing L5/L10 form logs ALWAYS DISQUALIFY (empty POTD > 60% L10 anchor).
 *   5. Model gate (default on, floor 60%): modelProb >= 0.60, plus strict μ clearance.
 *
 * Ranking (among survivors only):
 *   1. EV descending (primary)
 *   2. Tie-break: higher modelProb, then higher edge_pp
 *   (Do NOT rank by Process for POTD — Process stays on the desk sort only.)
 *
 * Zero survivors:
 *   - Returns null ("No Pick of the Day — no priced play clears form ≥70% and model ≥60%.").
 *   - NEVER falls back to pure max-EV or stale/cached POTD.
 *
 * NHL:
 *   - Prefers market `sog` when BOTH `sog` and `pts` qualify for the same player;
 *     does not block `pts` if `pts` is the only qualifying survivor for that player.
 */

import {
  BettableConfig,
  PotdGateConfig,
  getPotdGateConfig,
  usageIssue,
  juiceIssue,
  availabilityOk
} from './bettable';
import { NbaPlayerProjection, NbaSettings, NbaMarket, NBA_MARKETS, NBA_MARKET_LABEL, nbaOddsKey } from '../types/nba';
import { evalNbaRow, NbaOddsMap } from './nba_board';
import { NhlSkaterProjection, NhlOddsMap, NhlSettings, NhlMarket, nhlOddsKey } from '../types/nhl';
import { evalNhlRow, marketOf } from './nhl_board';
import { NflPropSnapshot, NflGameContext } from '../types/nfl';
import { resolveNflSnapshotOpp } from './nflverse';
import { parseOdds, calculateEdgePp, calculateEv } from './odds';
import { MlbGameMatchup, MlbBatterInput, MlbHitProjection, MlbGateResult } from '../types/mlb';
import { computePlayerCardForm } from './player_card_form';
import { evaluateMuClearance, evaluatePlayFormGate } from './form_gates';

export interface PickOfTheDay {
  sport: 'nfl' | 'nhl' | 'nba' | 'mlb';
  sportLabel: string;
  player: string;
  team: string;
  opp: string;
  market: string;
  marketLabel: string;
  side: 'over' | 'under';
  line: number;
  odds: number; // American odds, e.g. -115 or +125
  modelProb: number; // 0..1 (e.g. 0.582 for 58.2%)
  modelMu?: number | null;
  edge: number; // percentage points (e.g. 9.4 for +9.4pp)
  ev: number; // decimal EV (e.g. 0.082 for +8.2% EV)
  capturedAt?: number; // epoch ms when captured (must be >= odds import time)
  details?: string;
  processScore?: number;
  formL5Pct?: number | null;
  formL10Pct?: number | null;
  formL5Games?: number;
  formL10Games?: number;
  formL5Avg?: number | null;
  formL10Avg?: number | null;
  winReason?: string;
}

export interface OddsImportMeta {
  at: number; // timestamp in epoch ms
  rows: number;
  date: string;
  sport: string;
}

const POTD_KEY_PREFIX = 'gatekeep_potd_v1_';
const IMPORT_KEY_PREFIX = 'gatekeep_odds_import_';

const memoryStore = new Map<string, string>();

function getItem(key: string): string | null {
  if (typeof localStorage !== 'undefined') {
    try { return localStorage.getItem(key); } catch { return null; }
  }
  return memoryStore.get(key) || null;
}

function setItem(key: string, val: string): void {
  if (typeof localStorage !== 'undefined') {
    try { localStorage.setItem(key, val); } catch { /* ignore */ }
  }
  memoryStore.set(key, val);
}

function removeItem(key: string): void {
  if (typeof localStorage !== 'undefined') {
    try { localStorage.removeItem(key); } catch { /* ignore */ }
  }
  memoryStore.delete(key);
}

function potdGateSignature(g: PotdGateConfig): string {
  return `rule_b_v3_both70:${g.formFloor}:${g.modelFloorPct}:${g.requireForm ? 1 : 0}:${g.requireModelFloor ? 1 : 0}`;
}

function formatPctCompact(pct: number): string {
  const rounded = Math.round(pct * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}%` : `${rounded.toFixed(1)}%`;
}

export function formatPotdWinReason(params: {
  formL5Pct?: number | null;
  formL10Pct?: number | null;
  formFloor?: number;
  modelProb: number;
  ev: number;
}): string {
  const floor = params.formFloor ?? 70;
  const l10 = params.formL10Pct ?? null;
  const l5 = params.formL5Pct ?? null;

  let formPart = '';
  if (l5 !== null && l5 >= floor && l10 !== null && l10 >= floor) {
    formPart = `Form L5 ${l5}% · Form L10 ${l10}%`;
  } else if (l10 !== null && l10 >= floor) {
    formPart = l5 !== null ? `Form L5 ${l5}% · Form L10 ${l10}%` : `Form L10 ${l10}%`;
  } else if (l5 !== null && l5 >= floor) {
    formPart = l10 !== null ? `Form L5 ${l5}% (L10 ${l10}%)` : `Form L5 ${l5}%`;
  } else if (l10 !== null) {
    formPart = `Form L10 ${l10}%`;
  } else if (l5 !== null) {
    formPart = `Form L5 ${l5}%`;
  }

  const modelPart = `Model ${Math.round(params.modelProb * 100)}%`;
  const evPart = `EV +${formatPctCompact(params.ev * 100)}`;

  return [formPart, modelPart, evPart].filter(Boolean).join(' · ');
}

export function passesPotdPickGates(pick: PickOfTheDay, gateCfg: PotdGateConfig): boolean {
  if (!pick || !(pick.ev > 0) || !Number.isFinite(pick.edge) || Math.abs(pick.edge) > 50) {
    return false;
  }
  if (gateCfg.requireModelFloor && !(pick.modelProb >= gateCfg.modelFloor - 1e-9)) {
    return false;
  }
  if (gateCfg.requireForm) {
    const hasL5 = typeof pick.formL5Pct === 'number' && Number.isFinite(pick.formL5Pct);
    const hasL10 = typeof pick.formL10Pct === 'number' && Number.isFinite(pick.formL10Pct);
    if (!hasL5 || !hasL10) return false;
    if ((pick.formL5Pct as number) < gateCfg.formFloor) return false;
    if ((pick.formL10Pct as number) < gateCfg.formFloor) return false;
  }
  if (pick.modelMu != null && Number.isFinite(pick.modelMu)) {
    const muCheck = evaluateMuClearance(pick.modelMu, pick.line, pick.side);
    if (muCheck.hasMu && muCheck.isThin) return false;
  }
  return true;
}

/**
 * Evaluates form + model + EV + strict μ clearance gates on a candidate and enriches it with
 * `formL5Pct`, `formL10Pct`, `formL5Avg`, `formL10Avg`, and `winReason`.
 * Returns `null` if any active gate fails.
 */
function buildQualifiedCandidate(
  base: PickOfTheDay,
  logsNewestFirst: number[] | null | undefined,
  gateCfg: PotdGateConfig
): PickOfTheDay | null {
  if (!(base.ev > 0) || !Number.isFinite(base.edge) || Math.abs(base.edge) > 50) {
    return null;
  }
  if (gateCfg.requireModelFloor && !(base.modelProb >= gateCfg.modelFloor - 1e-9)) {
    return null;
  }

  const sideUpper = base.side.toUpperCase() as 'OVER' | 'UNDER';
  const cardForm = computePlayerCardForm(logsNewestFirst, base.line, sideUpper);
  const gate = evaluatePlayFormGate({
    form: cardForm,
    mu: base.modelMu,
    line: base.line,
    side: sideUpper,
    formFloor: gateCfg.formFloor,
    minL5Floor: 60,
    requireBothWindows: true,
    enforceForm: gateCfg.requireForm,
    strictMu: true
  });
  if (!gate.passed) return null;

  const l5Pct = gate.l5Pct;
  const l10Pct = gate.l10Pct;

  const winReason = formatPotdWinReason({
    formL5Pct: l5Pct,
    formL10Pct: l10Pct,
    formFloor: gateCfg.formFloor,
    modelProb: base.modelProb,
    ev: base.ev
  });

  return {
    ...base,
    formL5Pct: l5Pct,
    formL10Pct: l10Pct,
    formL5Games: cardForm.l5.games,
    formL10Games: cardForm.l10.games,
    formL5Avg: cardForm.l5.avgStat,
    formL10Avg: cardForm.l10.avgStat,
    winReason
  };
}

/**
 * Rule B comparator among qualified POTD survivors:
 *  1. EV descending (primary)
 *  2. Tie-break: higher modelProb
 *  3. Tie-break: higher edge_pp
 */
export function comparePotdCandidates(a: PickOfTheDay, b: PickOfTheDay): number {
  if (Math.abs(b.ev - a.ev) > 1e-12) {
    return b.ev - a.ev;
  }
  if (Math.abs(b.modelProb - a.modelProb) > 1e-12) {
    return b.modelProb - a.modelProb;
  }
  if (Math.abs(b.edge - a.edge) > 1e-12) {
    return b.edge - a.edge;
  }
  return 0;
}

/**
 * Records that a successful odds import occurred for a sport and slate date.
 * Automatically clears any stale pre-import POTD cache.
 */
export function recordOddsImport(sport: string, date: string, rows: number, at?: number): void {
  const meta: OddsImportMeta = {
    at: at || Date.now(),
    rows,
    date,
    sport
  };
  setItem(`${IMPORT_KEY_PREFIX}${sport}_${date}`, JSON.stringify(meta));
  // Invalidate old pre-import cached pick
  clearCachedPickOfTheDay(sport, date);
}

/**
 * Returns metadata about the latest odds import for this sport and date.
 */
export function getOddsImportMeta(sport: string, date: string): OddsImportMeta | null {
  try {
    const raw = getItem(`${IMPORT_KEY_PREFIX}${sport}_${date}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.at === 'number' && parsed.rows > 0) {
        return parsed as OddsImportMeta;
      }
    }
    // Also check generic posted odds key if it matches today's import
    const postedRaw = getItem(`gatekeep_posted_odds_v1_${sport}`);
    if (postedRaw) {
      const parsed = JSON.parse(postedRaw);
      if (parsed && typeof parsed.at === 'number' && parsed.rows > 0) {
        return { at: parsed.at, rows: parsed.rows, date, sport };
      }
    }
  } catch { /* ignore */ }
  return null;
}

/**
 * Strict odds gate check: returns true only if odds were imported for this sport & slate date.
 */
export function hasOddsImport(sport: string, date: string): boolean {
  const meta = getOddsImportMeta(sport, date);
  return meta !== null && meta.rows > 0;
}

/**
 * Purges cached POTD for a given sport and date.
 */
export function clearCachedPickOfTheDay(sport: string, date: string): void {
  removeItem(`${POTD_KEY_PREFIX}${sport}_${date}`);
}

/**
 * Gets cached Pick of the Day with strict odds + form + model gating:
 * - If no odds import exists for this date, returns null (not undefined) and purges cache.
 * - If cached pick was captured BEFORE the import time, violates active gate signature/floors,
 *   or has impossible edge (|edge| > 50) / invalid EV, purges cache and returns undefined so it recomputes.
 */
export function getCachedPickOfTheDay(sport: string, date: string, bet?: BettableConfig): PickOfTheDay | null | undefined {
  if (!date) return undefined;

  // Strict odds gate: Must have an import record for this date
  const importMeta = getOddsImportMeta(sport, date);
  if (!importMeta || importMeta.rows <= 0) {
    clearCachedPickOfTheDay(sport, date);
    return null;
  }

  const gateCfg = getPotdGateConfig(bet);
  const expectedSig = potdGateSignature(gateCfg);

  try {
    const raw = getItem(`${POTD_KEY_PREFIX}${sport}_${date}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && !parsed.none && parsed.player && parsed.odds != null && parsed.ev > 0) {
        const validEdge = parsed.edge != null && Math.abs(parsed.edge) <= 50;
        const validTime = parsed.capturedAt && parsed.capturedAt >= importMeta.at;
        const validSig = parsed.gateSig === expectedSig;
        const validGates = passesPotdPickGates(parsed as PickOfTheDay, gateCfg);
        if (validEdge && validTime && validSig && validGates) {
          return parsed as PickOfTheDay;
        } else {
          clearCachedPickOfTheDay(sport, date);
          return undefined;
        }
      }
    }
  } catch { /* ignore */ }
  return undefined;
}

/**
 * Saves cached Pick of the Day ensuring post-import timestamp and active gate signature.
 * Clears stale cache if `pick` is null.
 */
export function saveCachedPickOfTheDay(sport: string, date: string, pick: PickOfTheDay | null, bet?: BettableConfig): void {
  try {
    if (!pick) {
      clearCachedPickOfTheDay(sport, date);
      return;
    }
    const gateCfg = getPotdGateConfig(bet);
    if (passesPotdPickGates(pick, gateCfg) && pick.odds != null) {
      const importMeta = getOddsImportMeta(sport, date);
      const postImportTime = importMeta ? Math.max(importMeta.at, Date.now()) : Date.now();
      setItem(`${POTD_KEY_PREFIX}${sport}_${date}`, JSON.stringify({
        ...pick,
        gateSig: potdGateSignature(gateCfg),
        capturedAt: pick.capturedAt && pick.capturedAt >= (importMeta?.at || 0) ? pick.capturedAt : postImportTime
      }));
    } else {
      clearCachedPickOfTheDay(sport, date);
    }
  } catch { /* ignore */ }
}

/**
 * NBA Pick of the Day:
 * Scans all players and all 7 markets on the slate.
 * Strictly requires BOTH a posted line and a posted price from the current import,
 * REAL inputs, known active availability, usage floor, juice limit,
 * positive EV, |edge_pp| <= 50, form L5/L10 >= floor (logs required), and modelProb >= floor.
 * Ranks survivors by EV desc (then modelProb, then edge).
 */
export function getNbaPickOfTheDay(
  projections: NbaPlayerProjection[],
  oddsMap: NbaOddsMap,
  settings: NbaSettings,
  bet: BettableConfig,
  date?: string
): PickOfTheDay | null {
  if (date) {
    if (!hasOddsImport('nba', date)) return null;
    const cached = getCachedPickOfTheDay('nba', date, bet);
    if (cached !== undefined) return cached;
  }
  const gateCfg = getPotdGateConfig(bet);
  const candidates: PickOfTheDay[] = [];

  for (const p of projections) {
    if (p.inputsSource !== 'REAL' || !availabilityOk(p.availability)) continue;

    for (const m of NBA_MARKETS) {
      const mp = p.markets[m];
      if (!mp) continue;
      if (usageIssue('nba', m, mp.mu, mp.pm, bet) !== null) continue;

      // p.recentLogs is stored oldest-first; reverse so newest game is first
      const logsNewestFirst = (p.recentLogs && p.recentLogs.length > 0)
        ? p.recentLogs.map(g => g.counts[m]).reverse()
        : [];

      for (const line of mp.lines) {
        const entry = oddsMap[nbaOddsKey(m, p.playerId, line)];
        if (!entry || (entry.over == null && entry.under == null)) continue;

        const evaluated = evalNbaRow(p, m, line, entry, settings);
        if (!evaluated.decision.hasMarket) continue;

        if (entry.over != null) {
          const edgePp = calculateEdgePp(evaluated.pOver, entry.over);
          const evVal = evaluated.decision.evOver ?? calculateEv(evaluated.pOver, entry.over);
          if (edgePp !== null && evVal !== null && evVal > 0 && juiceIssue(entry.over, bet) === null) {
            const cand = buildQualifiedCandidate({
              sport: 'nba',
              sportLabel: 'NBA Props',
              player: p.name,
              team: p.team,
              opp: p.opp,
              market: m,
              marketLabel: NBA_MARKET_LABEL[m] || m.toUpperCase(),
              side: 'over',
              line,
              odds: entry.over,
              modelProb: evaluated.pOver,
              modelMu: mp.mu,
              edge: edgePp,
              ev: evVal
            }, logsNewestFirst, gateCfg);
            if (cand) candidates.push(cand);
          }
        }

        if (entry.under != null) {
          const edgePp = calculateEdgePp(evaluated.pUnder, entry.under);
          const evVal = evaluated.decision.evUnder ?? calculateEv(evaluated.pUnder, entry.under);
          if (edgePp !== null && evVal !== null && evVal > 0 && juiceIssue(entry.under, bet) === null) {
            const cand = buildQualifiedCandidate({
              sport: 'nba',
              sportLabel: 'NBA Props',
              player: p.name,
              team: p.team,
              opp: p.opp,
              market: m,
              marketLabel: NBA_MARKET_LABEL[m] || m.toUpperCase(),
              side: 'under',
              line,
              odds: entry.under,
              modelProb: evaluated.pUnder,
              modelMu: mp.mu,
              edge: edgePp,
              ev: evVal
            }, logsNewestFirst, gateCfg);
            if (cand) candidates.push(cand);
          }
        }
      }
    }
  }

  const best = candidates.length > 0 ? candidates.sort(comparePotdCandidates)[0] : null;
  if (best) {
    const importMeta = date ? getOddsImportMeta('nba', date) : null;
    best.capturedAt = importMeta ? Math.max(importMeta.at, Date.now()) : Date.now();
  }
  if (date) saveCachedPickOfTheDay('nba', date, best, bet);
  return best;
}

/**
 * NHL Pick of the Day:
 * Scans all skaters and markets ('sog' and 'pts') on the slate.
 * Strictly applies posted price, EV > 0, |edge| <= 50, form >= floor (logs required), and model >= floor.
 * For the same player, prefers qualifying `sog` over `pts`; does NOT block `pts` if `pts` is their only survivor.
 * Ranks survivors by EV desc (then modelProb, then edge).
 */
export function getNhlPickOfTheDay(
  projections: NhlSkaterProjection[],
  oddsMap: NhlOddsMap,
  settings: NhlSettings,
  bet: BettableConfig,
  date?: string
): PickOfTheDay | null {
  if (date) {
    if (!hasOddsImport('nhl', date) && !Object.values(oddsMap).some(o=>o?.book)) return null;
    // Always recompute from current pregame projections, including an empty slate.
  }
  const gateCfg = getPotdGateConfig(bet);
  const candidates: PickOfTheDay[] = [];

  for (const p of projections) {
    if (p.inputsSource !== 'REAL' || p.availability !== 'ACTIVE') continue;

    const sogCandidates: PickOfTheDay[] = [];
    const ptsCandidates: PickOfTheDay[] = [];

    const markets: NhlMarket[] = ['sog', 'pts'];
    for (const m of markets) {
      const mp = marketOf(p, m);
      if (!mp) continue;
      if (usageIssue('nhl', m, mp.mu, null, bet) !== null) continue;

      // NHL recentShots & recentPoints are stored newest-first
      const logsNewestFirst = m === 'sog' ? p.recentShots : p.recentPoints;

      for (const line of mp.lines) {
        const entry = oddsMap[nhlOddsKey(m, p.playerId, line)];
        if (!entry || (entry.over == null && entry.under == null) || (logsNewestFirst?.length ?? 0) < 10) continue;

        const evaluated = evalNhlRow(p, m, line, entry, settings);
        if (!evaluated || !evaluated.decision.hasMarket) continue;

        const bucket = m === 'sog' ? sogCandidates : ptsCandidates;

        if (entry.over != null && evaluated.decision.tag === 'STAB') {
          const edgePp = calculateEdgePp(evaluated.pOver, entry.over);
          const evVal = evaluated.decision.evOver ?? calculateEv(evaluated.pOver, entry.over);
          if (edgePp !== null && evVal !== null && evVal > 0 && juiceIssue(entry.over, bet) === null) {
            const cand = buildQualifiedCandidate({
              sport: 'nhl',
              sportLabel: 'NHL Shots+Points',
              player: p.name,
              team: p.team,
              opp: p.opp,
              market: m,
              marketLabel: m === 'sog' ? 'Shots on Goal' : 'Points',
              side: 'over',
              line,
              odds: entry.over,
              modelProb: evaluated.pOver,
              modelMu: mp.mu,
              edge: edgePp,
              ev: evVal
            }, logsNewestFirst, gateCfg);
            if (cand) bucket.push(cand);
          }
        }

        if (entry.under != null && evaluated.decision.tag === 'FADE') {
          const edgePp = calculateEdgePp(evaluated.pUnder, entry.under);
          const evVal = evaluated.decision.evUnder ?? calculateEv(evaluated.pUnder, entry.under);
          if (edgePp !== null && evVal !== null && evVal > 0 && juiceIssue(entry.under, bet) === null) {
            const cand = buildQualifiedCandidate({
              sport: 'nhl',
              sportLabel: 'NHL Shots+Points',
              player: p.name,
              team: p.team,
              opp: p.opp,
              market: m,
              marketLabel: m === 'sog' ? 'Shots on Goal' : 'Points',
              side: 'under',
              line,
              odds: entry.under,
              modelProb: evaluated.pUnder,
              modelMu: mp.mu,
              edge: edgePp,
              ev: evVal
            }, logsNewestFirst, gateCfg);
            if (cand) bucket.push(cand);
          }
        }
      }
    }

    // Prefer sog when BOTH sog and pts qualify for the same player;
    // do NOT block pts if pts is the only survivor for that player.
    if (sogCandidates.length > 0) {
      candidates.push(...sogCandidates);
    } else if (ptsCandidates.length > 0) {
      candidates.push(...ptsCandidates);
    }
  }

  const best = candidates.length > 0 ? candidates.sort(comparePotdCandidates)[0] : null;
  if (best) {
    const importMeta = date ? getOddsImportMeta('nhl', date) : null;
    best.capturedAt = importMeta ? Math.max(importMeta.at, Date.now()) : Date.now();
  }

  return best;
}

/**
 * NFL Pick of the Day:
 * Scans NFL prop snapshots.
 * Strictly requires posted line & price, BET status, real inputs, active availability,
 * positive EV, |edge| <= 50, form >= floor (logs required), and model >= floor.
 */
export function getNflPickOfTheDay(
  snapshots: NflPropSnapshot[],
  bet?: BettableConfig,
  date?: string,
  games?: Record<string, NflGameContext> | NflGameContext[]
): PickOfTheDay | null {
  if (date) {
    if (!hasOddsImport('nfl', date)) return null;
    const cached = getCachedPickOfTheDay('nfl', date, bet);
    if (cached !== undefined) return cached;
  }
  const gateCfg = getPotdGateConfig(bet);
  const candidates: PickOfTheDay[] = [];

  for (const s of snapshots) {
    if (s.cardStatus !== 'BET') continue;
    if (s.hasMarket === false) continue;
    if (s.inputsSource !== 'REAL') continue;
    if (!availabilityOk(s.availability)) continue;

    const rawOdds = s.lean === 'OVER' ? s.overOdds : s.underOdds;
    if (!rawOdds || !rawOdds.trim()) continue;
    const parsedOdds = parseOdds(rawOdds);
    if (!parsedOdds) continue;
    const oddsNum = parsedOdds.us;
    if (bet && juiceIssue(oddsNum, bet) !== null) continue;

    const prob = s.lean === 'OVER' ? s.p_over : s.p_under;
    const edgePp = calculateEdgePp(prob, oddsNum);
    const evVal = (s.ev !== null && s.ev !== undefined) ? s.ev : calculateEv(prob, oddsNum);
    if (edgePp === null || evVal === null || evVal <= 0) continue;

    const cleanOpp = resolveNflSnapshotOpp(s, games);
    const logsNewestFirst: number[] = Array.isArray((s as any).recentReceptions)
      ? (s as any).recentReceptions
      : [];

    const cand = buildQualifiedCandidate({
      sport: 'nfl',
      sportLabel: 'NFL Receptions',
      player: s.player,
      team: s.team,
      opp: cleanOpp === 'TBD' ? '' : cleanOpp,
      market: 'rec',
      marketLabel: 'Receptions',
      side: s.lean.toLowerCase() as 'over' | 'under',
      line: s.line,
      odds: oddsNum,
      modelProb: prob,
      modelMu: s.mu,
      edge: edgePp,
      ev: evVal
    }, logsNewestFirst, gateCfg);

    if (cand) candidates.push(cand);
  }

  const best = candidates.length > 0 ? candidates.sort(comparePotdCandidates)[0] : null;
  if (best) {
    const importMeta = date ? getOddsImportMeta('nfl', date) : null;
    best.capturedAt = importMeta ? Math.max(importMeta.at, Date.now()) : Date.now();
  }
  if (date) saveCachedPickOfTheDay('nfl', date, best, bet);
  return best;
}

/**
 * MLB Pick of the Day:
 * Scans MLB batter rows.
 * Strictly requires posted line & price, PLAY status, real inputs, active availability,
 * positive EV, |edge| <= 50, form >= floor (logs required), and model >= floor.
 */
export function getMlbPickOfTheDay(
  allRows: {
    batter: MlbBatterInput;
    hit: MlbHitProjection;
    gate: MlbGateResult;
    game: MlbGameMatchup;
    price: { over: string; under: string; line?: number };
  }[],
  date?: string,
  bet?: BettableConfig
): PickOfTheDay | null {
  if (date) {
    if (!hasOddsImport('mlb', date)) return null;
    const cached = getCachedPickOfTheDay('mlb', date, bet);
    if (cached !== undefined) return cached;
  }
  const gateCfg = getPotdGateConfig(bet);
  const candidates: PickOfTheDay[] = [];

  for (const r of allRows) {
    if (r.gate.call !== 'PLAY') continue;
    if (!r.hit.inputsReal) continue;
    if (r.batter.availability === 'OUT' || r.batter.availability === 'NOT_IN_LINEUP') continue;
    if (!r.price.over || !r.price.over.trim()) continue;

    const parsedOdds = parseOdds(r.price.over);
    if (!parsedOdds) continue;
    const oddsNum = parsedOdds.us;
    if (bet && juiceIssue(oddsNum, bet) !== null) continue;

    const prob = r.gate.calP;
    const edgePp = calculateEdgePp(prob, oddsNum);
    const evVal = (r.gate.ev !== null && r.gate.ev !== undefined) ? r.gate.ev : calculateEv(prob, oddsNum);
    if (edgePp === null || evVal === null || evVal <= 0) continue;

    const logsNewestFirst: number[] = Array.isArray((r.batter as any).recentHits)
      ? (r.batter as any).recentHits
      : [];

    const cand = buildQualifiedCandidate({
      sport: 'mlb',
      sportLabel: 'MLB 0.5-Hits',
      player: r.batter.name,
      team: r.batter.team,
      opp: r.batter.isHome ? r.game.away : r.game.home,
      market: 'hit',
      marketLabel: '0.5 Hits',
      side: 'over',
      line: r.price.line !== undefined ? r.price.line : 0.5,
      odds: oddsNum,
      modelProb: prob,
      modelMu: r.hit.raw ?? (Number.isFinite(r.hit.ba) ? r.hit.ba * (r.hit.ab || 4) : null),
      edge: edgePp,
      ev: evVal
    }, logsNewestFirst, gateCfg);

    if (cand) candidates.push(cand);
  }

  const best = candidates.length > 0 ? candidates.sort(comparePotdCandidates)[0] : null;
  if (best) {
    const importMeta = date ? getOddsImportMeta('mlb', date) : null;
    best.capturedAt = importMeta ? Math.max(importMeta.at, Date.now()) : Date.now();
  }
  if (date) saveCachedPickOfTheDay('mlb', date, best, bet);
  return best;
}

/**
 * Identifies the single overall best play across all 4 sports using Process + gate rules.
 */
export function getOverallBestPick(picks: (PickOfTheDay | null)[], bet?: BettableConfig): PickOfTheDay | null {
  const gateCfg = getPotdGateConfig(bet);
  const valid = picks.filter((p): p is PickOfTheDay => p !== null && passesPotdPickGates(p, gateCfg));
  if (valid.length === 0) return null;
  valid.sort(comparePotdCandidates);
  return valid[0];
}
