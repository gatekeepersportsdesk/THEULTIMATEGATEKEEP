import {freshQuote,identity,provenance} from './nhl_evidence';
import {outrightWin} from './parlay_core';
import {captureFirst} from './selector_history';
import { getTodayIsoDate } from './dates';
/**
 * Official Selectable NHL Parlay of the Day Engine
 *
 * Requirements:
 *  - First-use defaults: 2 legs, Mixed EDGE+SAFE pool, Cross-game, highest joint win prob.
 *  - Supports 2, 3, 4, 5 legs.
 *  - Whenever 3, 4, or 5 legs are selected, deterministically shows the best eligible 2-leg
 *    alternative alongside the requested ticket with joint hit prob and percentage point difference.
 *  - Bounded search for large candidate pools.
 *  - Deterministic explanations for each leg and overall ticket.
 *  - Preserves user preference choices in localStorage.
 *  - Does not change underlying model math or defaults.
 */

import {
  ParlayLeg,
  ParlayTicket,
  ParlayRules,
  DEFAULT_RULES,
  suggestTickets,
  legIssue,
  PSport,
  getCanonicalGameId
} from './parlay_core';
import { calculateContractPricing, formatLockTimeWithZone } from './picker_contracts';
import { InputsSource, AvailabilityStatus } from './availability';
import { americanToDecimal } from './odds';

export type ParlayPoolOption = 'mixed' | 'edge' | 'safe';
export type ParlayGameOption = 'cross' | 'sgp' | 'any';

export interface PotdParlayPreferences {
  legsCount: number; // 2..5
  poolChoice: ParlayPoolOption;
  gameChoice: ParlayGameOption;
}

export const DEFAULT_POTD_PARLAY_PREFS: PotdParlayPreferences = {
  legsCount: 2,
  poolChoice: 'mixed',
  gameChoice: 'cross'
};

const PREFS_STORAGE_KEY = 'gatekeep_nhl_potd_parlay_prefs_v1';
const FROZEN_TICKET_STORAGE_KEY = 'gatekeep_nhl_frozen_potd_parlay_v1';

export function loadPotdParlayPrefs(): PotdParlayPreferences {
  if (typeof localStorage === 'undefined') return DEFAULT_POTD_PARLAY_PREFS;
  try {
    const raw = localStorage.getItem(PREFS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      const legsCount = Number(parsed.legsCount);
      const poolChoice = ['mixed', 'edge', 'safe'].includes(parsed.poolChoice)
        ? (parsed.poolChoice as ParlayPoolOption)
        : 'mixed';
      const gameChoice = ['cross', 'sgp', 'any'].includes(parsed.gameChoice)
        ? (parsed.gameChoice as ParlayGameOption)
        : 'cross';

      return {
        legsCount: [2, 3, 4, 5].includes(legsCount) ? legsCount : 2,
        poolChoice,
        gameChoice
      };
    }
  } catch { /* ignore corrupted */ }
  return DEFAULT_POTD_PARLAY_PREFS;
}

export function savePotdParlayPrefs(prefs: PotdParlayPreferences): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch { /* ignore */ }
}

export interface RawPlayCandidate {
  slateDate?: string;
  startTimeUtc?: string;
  id?: string | number;
  player: string;
  playerId?: string | number;
  gameId?: string;
  team: string;
  opp: string;
  market: string;
  side: 'OVER' | 'UNDER' | 'over' | 'under';
  line: number;
  odds: number | null;
  overOdds?: number | null;
  underOdds?: number | null;
  bothOdds?: { over?: number | null; under?: number | null };
  prob?: number;
  pLean?: number;
  edge: number;
  ev?: number | null;
  modelMu?: number | null;
  mu?: number | null;
  r?: number | null;
  dispersion?: number | null;
  inputsSource?: InputsSource;
  inputs?: InputsSource;
  availability?: AvailabilityStatus;
  avail?: AvailabilityStatus;
  sportsbook?: string;
  book?: string;
  quoteTime?: string;
  quotedAt?: string;
  bucket?: string;
  isEdge?: boolean;
  isSafe?: boolean;
  form?: any;
  engineTag?: string;
  engineReason?: string;
  isEngineQualified?: boolean;
  pWin?: number;
  pPush?: number;
  pLoss?: number;
}

export interface MarketCushionResult {
  qSide: number;
  qOther: number;
  marketProbability: number;
  blendedProbability: number;
  cushionPP: number;
  cushionFormatted: string;
}

/**
 * 50/50 Market Cushion Precision Check:
 * For each suggested NHL parlay leg on a half-line, computes the 50/50 market cushion
 * when both BET99 prices are available for the exact same player, game, market, line, and import.
 *
 *   qSide = 1 / decimal odds for the selected side
 *   qOther = 1 / decimal odds for the opposite side
 *   marketProbability = qSide / (qSide + qOther)
 *   blendedProbability = (Gatekeep probability + marketProbability) / 2
 *   cushionPP = 100 * (blendedProbability - qSide)
 */
export function calculate5050MarketCushion(
  side: 'OVER' | 'UNDER' | string,
  gatekeepProb: number,
  line: number,
  overOdds: number | null | undefined,
  underOdds: number | null | undefined
): MarketCushionResult | null {
  const isHalfLine = Math.abs(line % 1 - 0.5) < 1e-6;
  if (!isHalfLine) return null;

  if (overOdds == null || underOdds == null || !Number.isFinite(overOdds) || !Number.isFinite(underOdds)) {
    return null;
  }

  const s = String(side).toUpperCase() === 'OVER' ? 'OVER' : 'UNDER';
  const sideOdds = s === 'OVER' ? overOdds : underOdds;
  const otherOdds = s === 'OVER' ? underOdds : overOdds;

  const decSide = americanToDecimal(sideOdds);
  const decOther = americanToDecimal(otherOdds);

  if (decSide <= 1 || decOther <= 1) return null;

  const qSide = 1 / decSide;
  const qOther = 1 / decOther;
  const marketProbability = qSide / (qSide + qOther);
  const blendedProbability = (gatekeepProb + marketProbability) / 2;
  const cushionPP = 100 * (blendedProbability - qSide);

  const rounded = Math.round(cushionPP * 10) / 10;
  const sign = rounded >= 0 ? '+' : '';
  const cushionFormatted = `${sign}${rounded.toFixed(1)} pp`;

  return {
    qSide,
    qOther,
    marketProbability,
    blendedProbability,
    cushionPP: rounded,
    cushionFormatted
  };
}

export interface PotdLegExplanation {
  player: string;
  sport: string;
  market: string;
  side: string;
  line: number;
  odds: number | null;
  overOdds?: number | null;
  underOdds?: number | null;
  prob: number;
  ev: number | null;
  formStr: string;
  reason: string;
  cushionPP?: number | null;
  cushionFormatted: string;
}

export interface LockedPaperParlayLeg {
  pPush?:number; date?:string;
  startTimeUtc?: string;
  id?: string;
  player: string;
  playerName?: string;
  playerId?: string | number;
  gameId: string;
  team: string;
  opp: string;
  market: string;
  side: 'OVER' | 'UNDER';
  line: number;
  sportsbook?: string;
  book?: string;
  quoteTime?: string;
  odds: number | null;
  overOdds?: number | null;
  underOdds?: number | null;
  prob: number;
  pLean?: number;
  ev: number | null;
  formStr?: string;
  cushionPP?: number | null;
  cushionFormatted?: string;
  reason?: string;
  inputs?: string;
  availability?: string;
}

export interface LockedPaperParlay {
  boardView?: string;
  marketFilter?: string;
  role?: 'main' | 'alternative' | 'research';
  modelProvenance?:ReturnType<typeof provenance>;
  bookAmerican?: number;
  correlated?: boolean;
  id: string; // e.g. "paper_potd_nhl_2026-12-13_a8f9b2"
  sport: string;
  date: string;
  lockedAtUtc: string;
  lockedAtMs: number;
  lockedAt?: number;
  lockedAtFormatted: string;
  isExplicitlyLocked: boolean;
  legsCount: number;
  poolChoice: ParlayPoolOption;
  gameChoice: ParlayGameOption;
  jointProb: number;
  fairAmerican: number | null;
  ticketExplanation: string;
  explanation?: string;
  legs: LockedPaperParlayLeg[];
}

export interface OfficialPotdParlay {
  legsCount: number;
  poolChoice?: ParlayPoolOption;
  gameChoice?: ParlayGameOption;
  ticket: ParlayTicket | null;
  jointProb: number;
  fairAmerican: number | null;
  ticketExplanation: string;
  legExplanations: PotdLegExplanation[];
  fallbackTo2Leg?: boolean;
  alternative2Leg?: {
    ticket: ParlayTicket;
    jointProb: number;
    fairAmerican: number | null;
    diffPp: number;
    explanation: string;
    legExplanations: PotdLegExplanation[];
  } | null;
}

/**
 * Converts a raw picker play into a standard ParlayLeg with strict provenance.
 * Never assigns REAL, ACTIVE, EDGE or a bookmaker as a fallback.
 */
export function parlayLegFromPlay(
  p: RawPlayCandidate,
  sport: PSport = 'nhl',
  date: string = new Date().toISOString().split('T')[0]
): ParlayLeg {
  const over = String(p.side).toUpperCase() === 'OVER';
  const side: 'OVER' | 'UNDER' = over ? 'OVER' : 'UNDER';
  const gameId = getCanonicalGameId(p.team, p.opp, p.gameId, date);
  const playerId = p.playerId != null ? String(p.playerId) : p.player.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const prob = p.prob ?? p.pLean ?? 0.5;

  const inputs: InputsSource = (p.inputsSource || p.inputs || 'UNKNOWN') as InputsSource;
  const availability: AvailabilityStatus = (p.availability || p.avail || 'UNKNOWN') as AvailabilityStatus;
  const tag: 'EDGE' | 'NONE' = p.isEdge ? 'EDGE' : (p.bucket === 'EDGE' ? 'EDGE' : 'NONE');
  const mu = p.modelMu ?? p.mu ?? 0;
  const r = p.r ?? p.dispersion ?? null;
  const sportsbook = p.sportsbook || p.book || undefined;
  const quoteTime = p.quoteTime || p.quotedAt || undefined;

  return {
    id: p.id ? String(p.id) : `pl_${playerId}_${p.market}_${p.line}_${side}`,
    src: 'card',
    startTimeUtc: p.startTimeUtc, pPush: p.pPush,
    sport,
    date,
    gameId,
    playerId,
    playerName: (p as any).playerName || p.player || '',
    team: p.team,
    opp: p.opp,
    market: p.market,
    side,
    line: p.line,
    mu,
    pm: null,
    r,
    pLean: prob,
    tag,
    inputs,
    availability,
    overOdds: p.overOdds ?? (p as any).bothOdds?.overOdds ?? (over ? p.odds : null),
    underOdds: p.underOdds ?? (p as any).bothOdds?.underOdds ?? (!over ? p.odds : null),
    teamKey: `${gameId}|${p.team}`,
    form: p.form,
    sportsbook,
    quoteTime
  };
}

/**
 * Builds deterministic explanation for a single leg.
 */
function buildLegExplanation(l: ParlayLeg): PotdLegExplanation {
  const odds = l.side === 'OVER' ? l.overOdds : l.underOdds;
  const pricing = calculateContractPricing(l.pLean*(1-(l.pPush ?? 0)), odds, l.pPush ?? 0);
  const cushion = calculate5050MarketCushion(l.side, l.pLean, l.line, l.overOdds, l.underOdds);
  const cushionFormatted = cushion ? cushion.cushionFormatted : 'Unavailable';
  const cushionPP = cushion ? cushion.cushionPP : null;

  const l5 = l.form?.l5;
  const l10 = l.form?.l10;
  let formStr = 'Form —';
  if (l5 && l5.games > 0 && l10 && l10.games > 0) {
    formStr = `L5 ${l5.hits}/${l5.games} (${Math.round(l5.hitRatePct ?? 0)}%) · L10 ${l10.hits}/${l10.games} (${Math.round(l10.hitRatePct ?? 0)}%)`;
  } else if (l5 && l5.games > 0) {
    formStr = `L5 ${l5.hits}/${l5.games} (${Math.round(l5.hitRatePct ?? 0)}%)`;
  } else if (l10 && l10.games > 0) {
    formStr = `L10 ${l10.hits}/${l10.games} (${Math.round(l10.hitRatePct ?? 0)}%)`;
  }

  const evStr = pricing.ev !== null ? `+${(pricing.ev * 100).toFixed(1)}% EV` : 'Fair Price';
  const reason = `${Math.round(outrightWin(l) * 100)}% win prob · ${evStr} · 50/50 cushion: ${cushionFormatted} · ${formStr}`;

  return {
    player: l.playerName,
    sport: l.sport,
    market: l.market,
    side: l.side,
    line: l.line,
    odds,
    overOdds: l.overOdds,
    underOdds: l.underOdds,
    prob: outrightWin(l),
    ev: pricing.ev,
    formStr,
    reason,
    cushionPP,
    cushionFormatted
  };
}

/**
 * Builds the Official Parlay of the Day for the NHL picker desk.
 */
export function buildOfficialParlayOfTheDay(params: {
  edgePlays: RawPlayCandidate[];
  safePlays: RawPlayCandidate[];
  legsCount?: number;
  poolChoice?: ParlayPoolOption;
  gameChoice?: ParlayGameOption;
  sport?: PSport;
  date?: string;
  rules?: ParlayRules;
}): OfficialPotdParlay | null {
  const legsCount = Math.max(2, Math.min(5, params.legsCount ?? 2));
  const poolChoice = params.poolChoice ?? 'mixed';
  const gameChoice = params.gameChoice ?? 'cross';
  const sport = params.sport ?? 'nhl';
  const date = params.date ?? getTodayIsoDate();
  const rules = { ...DEFAULT_RULES, ...(params.rules || {}), maxJuice: Math.min(175,Math.abs(params.rules?.maxJuice ?? 175)), requireForm:true };

  // 1. Gather Candidate Pool
  let rawCandidates: RawPlayCandidate[] = [];
  if (poolChoice === 'edge') {
    rawCandidates = [...params.edgePlays];
  } else if (poolChoice === 'safe') {
    rawCandidates = [...params.safePlays];
  } else {
    rawCandidates = [...params.edgePlays, ...params.safePlays];
  }

  if (rawCandidates.length < 2) return null;

  // 2. Map and Filter Pool to valid ParlayLegs
  const legs: ParlayLeg[] = [];
  const seenPlayerMarket = new Set<string>();

  for (const p of rawCandidates) {
    if (sport==='nhl' && (!freshQuote(p.quoteTime??p.quotedAt)||Number.isInteger(p.line)&&p.pPush==null))continue;
    if (!p.playerId || !p.gameId || !p.team || !p.opp || p.team === p.opp || p.slateDate !== date ||
        !(Date.parse(p.startTimeUtc ?? '') > Date.now()) || (p.gameId.match(/20\d\d-\d\d-\d\d/)?.[0] ?? date) !== date) continue;
    const l = parlayLegFromPlay(p, sport, date);
    const pmKey = JSON.stringify([l.playerId,l.market]);
    if (seenPlayerMarket.has(pmKey)) continue;
    const chosenOdds = l.side === 'OVER' ? l.overOdds : l.underOdds;
    if (chosenOdds == null || !Number.isFinite(chosenOdds) || Math.abs(chosenOdds)<100 || chosenOdds < -rules.maxJuice ||
        chosenOdds !== p.odds || l.inputs !== 'REAL' || l.availability !== 'ACTIVE' ||
        l.sportsbook?.trim().toLowerCase() !== 'bet99' || !p.isEngineQualified ||
        p.engineTag !== (l.side === 'OVER' ? 'STAB' : 'FADE') ||
        !(l.pLean >= rules.minP && l.pLean <= 1) || !(l.mu>0) || !Number.isFinite(l.line) ||
        !(p.form?.l5?.games >= 5 && p.form?.l10?.games >= 10)) continue;
    const push = p.pPush ?? 0;
    const ev = calculateContractPricing(l.pLean*(1-push), chosenOdds, push).ev;
    if (!(push >= 0 && push < 1) || !(ev != null && ev > 0) || (p.ev != null && !(p.ev > 0))) continue;
    const edge = p.isEdge === true || p.bucket === 'EDGE';
    const safe = p.isSafe === true || p.bucket === 'SAFE';
    if (edge === safe || (edge && (l.pLean < .60 || !(p.edge > 0))) ||
        (poolChoice === 'edge' && !edge) || (poolChoice === 'safe' && !safe)) continue;

    // Check availability and juice
    const parlayMode = gameChoice === 'cross' ? 'cross' : (gameChoice === 'sgp' ? 'sgp' : (poolChoice === 'edge' ? 'edge' : 'safe'));
    const legMode = (parlayMode === 'safe' && l.tag === 'EDGE') ? 'edge' : parlayMode;
    const issue = legIssue(l, legMode, rules);
    if (issue !== null) continue;

    seenPlayerMarket.add(pmKey);
    legs.push(l);
  }

  if (legs.length < 2) return null;

  // For a cross-game ticket only the best eligible player in each game is
  // needed. Preserve the entire game set before applying a simulation cap.
  const ranked=legs.sort((a,b)=>outrightWin(b)-outrightWin(a)||a.id.localeCompare(b.id));
  const seenGames=new Set<string>();
  const boundedPool=gameChoice==='cross'?ranked.filter(l=>{
    if(seenGames.has(l.gameId))return false;
    seenGames.add(l.gameId);return true;
  }):ranked.slice(0,30);

  const parlayMode = gameChoice === 'cross' ? 'cross' : (gameChoice === 'sgp' ? 'sgp' : (poolChoice === 'edge' ? 'edge' : 'safe'));
  const suggestOpts = {
    top: 1,
    sims: 8000,
    allowSameGame: gameChoice === 'any'
  };

  // Independently compute best 2-leg alternative whenever legsCount > 2
  let alt2Tickets: ParlayTicket[] = [];
  if (legsCount > 2) {
    alt2Tickets = suggestTickets(boundedPool, parlayMode, 2, rules, suggestOpts);
  }

  // 4. Suggest best ticket for requested legsCount
  let requestedTickets: ParlayTicket[] = [];
  if (legs.length >= legsCount) {
    requestedTickets = suggestTickets(boundedPool, parlayMode, legsCount, rules, suggestOpts);
  }

  const poolLabel = poolChoice === 'mixed' ? 'Mixed EDGE+SAFE' : poolChoice.toUpperCase();
  const gameLabel = gameChoice === 'cross' ? 'Cross-game' : (gameChoice === 'sgp' ? 'Same-game (SGP)' : 'Any game');

  // If requested longer ticket cannot be built, return fallback 2-leg ticket
  if (requestedTickets.length === 0) {
    if (alt2Tickets.length > 0) {
      const fallbackTicket = alt2Tickets[0];
      const result: OfficialPotdParlay = {
        legsCount,
        poolChoice,
        gameChoice,
        ticket: fallbackTicket,
        jointProb: fallbackTicket.jointP,
        fairAmerican: fallbackTicket.fairAmerican,
        ticketExplanation: `Requested ${legsCount}-leg ${gameLabel.toLowerCase()} ticket could not be formed (${legs.length} qualifying legs available in ${poolLabel} pool). Displaying best eligible 2-leg alternative (${Math.round(fallbackTicket.jointP * 100)}% joint win prob) from ${poolLabel} pool.`,
        legExplanations: fallbackTicket.legs.map(buildLegExplanation),
        fallbackTo2Leg: true,
        alternative2Leg: null
      };

      return result;
    }
    return null;
  }

  const mainTicket = requestedTickets[0];
  const legExplanations = mainTicket.legs.map(buildLegExplanation);
  const ticketExplanation = `Selected ${legsCount}-leg ${gameLabel.toLowerCase()} ticket by estimated outright win probability (${Math.round(mainTicket.jointP * 100)}%) from ${poolLabel} pool with positive single-leg EV.`;

  // 5. When 3, 4, or 5 legs are requested, generate best eligible 2-leg alternative alongside
  let alternative2Leg: OfficialPotdParlay['alternative2Leg'] = null;
  if (legsCount > 2 && alt2Tickets.length > 0) {
    const altTicket = alt2Tickets[0];
    const diffPp = Math.round((altTicket.jointP - mainTicket.jointP) * 1000) / 10;
    const altLegExplanations = altTicket.legs.map(buildLegExplanation);

    alternative2Leg = {
      ticket: altTicket,
      jointProb: altTicket.jointP,
      fairAmerican: altTicket.fairAmerican,
      diffPp,
      explanation: `+${diffPp.toFixed(1)}pp higher joint win probability (${Math.round(altTicket.jointP * 100)}% vs ${Math.round(mainTicket.jointP * 100)}%) with 2 legs.`,
      legExplanations: altLegExplanations
    };
  }

  const result: OfficialPotdParlay = {
    legsCount,
    poolChoice,
    gameChoice,
    ticket: mainTicket,
    jointProb: mainTicket.jointP,
    fairAmerican: mainTicket.fairAmerican,
    ticketExplanation,
    legExplanations,
    fallbackTo2Leg: false,
    alternative2Leg
  };



  return result;
}

const LOCKED_PARLAYS_STORAGE_PREFIX = 'gatekeep_locked_paper_parlays_v1';
const LAST_PREVIEW_STORAGE_PREFIX = 'gatekeep_potd_last_preview_v1';

export function fingerprintTicketLegs(legs: Array<{
  playerId?: string | number;
  player?: string;
  playerName?: string;
  market: string;
  line: number;
  side: string;
  odds?: number | null;
}>): string {
  return identity(legs);
}

export function validatePreLockTicket(
  ticket: ParlayTicket | LockedPaperParlay,
  options?: {
    maxJuice?: number;
    completedGameIds?: Set<string>;
    slateDate?: string;
  }
): { valid: boolean; error?: string } {
  const rawJuice = options?.maxJuice ?? -175;
  const maxJuice = -Math.min(175,Math.abs(rawJuice));
  const completedIds = options?.completedGameIds ?? new Set<string>();

  for (let i = 0; i < ticket.legs.length; i++) {
    const leg = ticket.legs[i];
    const name = (leg as any).playerName || (leg as any).player || `Leg ${i + 1}`;
    const gameId = String((leg as any).gameId || '');

    // 1. Verify game is pregame
    if (completedIds.has(gameId) || (leg as any).isFinal || (leg as any).isCompleted) {
      return {
        valid: false,
        error: `Cannot lock: ${name}'s game has already started or completed.`
      };
    }

    // 2. Verify selected prices meet juice limit
    const odds = (leg as any).odds ?? (leg.side === 'OVER' ? (leg as any).overOdds : (leg as any).underOdds);
    if (odds != null && odds < 0 && odds < maxJuice) {
      return {
        valid: false,
        error: `Cannot lock: ${name} price (${odds}) exceeds configured juice limit (${maxJuice}).`
      };
    }

    // 3. Verify REAL inputs and ACTIVE availability
    const inp = (leg as any).inputsSource || (leg as any).inputs;
    if (inp !== 'REAL') {
      return {
        valid: false,
        error: `Cannot lock: ${name} has unverified inputs (${inp}). Requires REAL.`
      };
    }

    const avail = (leg as any).availability || (leg as any).avail;
    if (avail !== 'ACTIVE') {
      return {
        valid: false,
        error: `Cannot lock: ${name} is not confirmed active (${avail}).`
      };
    }
    const candidate = leg as ParlayLeg;
    if(!freshQuote(candidate.quoteTime))return {valid:false,error:'The BET99 price has expired or has no verified timestamp.'};
    if (!gameId || !leg.playerId || !(Date.parse(candidate.startTimeUtc ?? '') > Date.now()) ||
        (options?.slateDate && candidate.date !== options.slateDate))
      return {valid:false,error:'Game date or pregame status could not be verified.'};
    if (candidate.sportsbook?.toLowerCase() !== 'bet99' || !Number.isFinite(odds) || Math.abs(odds)<100 ||
        !(candidate.pLean * americanToDecimal(odds) > 1))
      return {valid:false,error:'A positive-EV BET99 price is required.'};
  }
  if (ticket.legs.length < 2 || ticket.legs.length > 5 || new Set(ticket.legs.map(l=>String(l.playerId))).size !== ticket.legs.length)
    return {valid:false,error:'Select two to five distinct players.'};
  return { valid: true };
}

export function getLockedPaperParlays(sport: string = 'nhl', date?: string): LockedPaperParlay[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    if (date && date !== 'all') {
      const key = `${LOCKED_PARLAYS_STORAGE_PREFIX}_${sport.toLowerCase()}_${date}`;
      const raw = localStorage.getItem(key);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter(t=>t?.date===date && t.sport?.toLowerCase()===sport.toLowerCase() && Array.isArray(t.legs) && t.legs.every((l:any)=>
        (!l.date || l.date===date) && (String(l.gameId).match(/20\d\d-\d\d-\d\d/)?.[0] ?? date)===date)) : [];
    }
    const prefix = `${LOCKED_PARLAYS_STORAGE_PREFIX}_${sport.toLowerCase()}_`;
    const results: LockedPaperParlay[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(prefix)) {
        try {
          const raw = localStorage.getItem(k);
          if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) results.push(...parsed);
          }
        } catch {}
      }
    }
    const map = new Map<string, LockedPaperParlay>();
    results.forEach(t => {
      if (t && t.id) map.set(t.id, t);
    });
    return Array.from(map.values()).sort((a, b) => ((b.lockedAtMs || b.lockedAt || 0) - (a.lockedAtMs || a.lockedAt || 0)));
  } catch {
    return [];
  }
}

export function saveLockedPaperParlay(parlay: LockedPaperParlay): { success: boolean; isDuplicate: boolean; ticket: LockedPaperParlay; error?: string } {
  if (typeof localStorage === 'undefined') {
    return { success: false, isDuplicate: false, ticket: parlay, error: 'Storage not available' };
  }
  try {
    const key = `${LOCKED_PARLAYS_STORAGE_PREFIX}_${parlay.sport.toLowerCase()}_${parlay.date}`;
    const existingList = getLockedPaperParlays(parlay.sport, parlay.date);
    const newFp = fingerprintTicketLegs(parlay.legs);

    // Idempotent: reuse existing lock if same legs and prices
    const existingMatch = existingList.find(t => fingerprintTicketLegs(t.legs) === newFp && (t.bookAmerican??null)===(parlay.bookAmerican??null));
    if (existingMatch) {
      return { success: true, isDuplicate: true, ticket: existingMatch };
    }

    const stored = JSON.parse(localStorage.getItem(key) ?? '[]');
    if (!Array.isArray(stored)) throw new Error('Unrecognized ticket storage. No changes saved.');
    if(stored.some(t=>t.id===parlay.id))throw Error('Ticket ID already exists. No record replaced.');
    const updated = [parlay, ...stored];
    localStorage.setItem(key, JSON.stringify(updated));

    // Dispatch custom event for cross-component sync
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('gatekeep_paper_parlay_locked', {
        detail: { sport: parlay.sport, date: parlay.date, ticketId: parlay.id }
      }));
    }

    return { success: true, isDuplicate: false, ticket: parlay };
  } catch (err: any) {
    return { success: false, isDuplicate: false, ticket: parlay, error: err.message || 'Storage error' };
  }
}

export function getLastGeneratedPreview(sport: string = 'nhl', date: string, prefs?: PotdParlayPreferences): LockedPaperParlay | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const key = `${LAST_PREVIEW_STORAGE_PREFIX}_${sport.toLowerCase()}_${date}`;
    const raw = (prefs && localStorage.getItem(key+'_'+prefs.legsCount+'_'+prefs.poolChoice+'_'+prefs.gameChoice)) || localStorage.getItem(key);
    if (!raw) return null;
    const ticket = JSON.parse(raw);
    if (prefs && (ticket?.legs?.length !== prefs.legsCount || ticket.poolChoice !== prefs.poolChoice || ticket.gameChoice !== prefs.gameChoice)) return null;
    return ticket?.date === date && ticket?.sport === sport && Array.isArray(ticket.legs) &&
      ticket.legs.every((l:any)=>(!l.date || l.date===date) && (String(l.gameId).match(/20\d\d-\d\d-\d\d/)?.[0] ?? date)===date) ? ticket : null;
  } catch {
    return null;
  }
}

export function saveLastGeneratedPreview(sport: string = 'nhl', date: string, parlay: OfficialPotdParlay | LockedPaperParlay, boardView?:string,marketFilter?:string): void {
  if (typeof localStorage === 'undefined' || !parlay) return;
  try {
    const key = `${LAST_PREVIEW_STORAGE_PREFIX}_${sport.toLowerCase()}_${date}`;
    if ('legs' in parlay && !('ticket' in parlay)) {
      localStorage.setItem(key, JSON.stringify(parlay));
      return;
    }
    const official = parlay as OfficialPotdParlay;
    if (!official.ticket) return;
    const legs: LockedPaperParlayLeg[] = official.ticket.legs.map((l, i) => {
      const exp = official.legExplanations ? official.legExplanations[i] : undefined;
      const cushion = calculate5050MarketCushion(l.side, l.pLean, l.line, l.overOdds, l.underOdds);
      return {
        id: l.id, startTimeUtc:l.startTimeUtc,
        player: l.playerName,
        playerName: l.playerName,
        playerId: l.playerId,
        gameId: l.gameId,
        team: l.team,
        opp: l.opp,
        market: l.market,
        side: l.side,
        line: l.line,
        sportsbook: l.sportsbook,
        book: l.sportsbook,
        quoteTime: l.quoteTime,
        odds: l.side === 'OVER' ? l.overOdds : l.underOdds,
        overOdds: l.overOdds,
        underOdds: l.underOdds,
        prob: outrightWin(l),pPush:l.pPush,date,
        pLean: l.pLean,
        ev: exp?.ev ?? null,
        formStr: exp?.formStr,
        cushionPP: cushion?.cushionPP ?? null,
        cushionFormatted: cushion?.cushionFormatted ?? 'Unavailable',
        reason: exp?.reason,
        inputs: l.inputs,
        availability: l.availability
      };
    });

    const hash = Math.abs(fingerprintTicketLegs(legs).split('').reduce((acc, c) => ((acc << 5) - acc) + c.charCodeAt(0) | 0, 0)).toString(16).slice(0, 6);
    const previewTicket: LockedPaperParlay = {
      id: `preview_potd_${sport.toLowerCase()}_${date}_${hash}`,
      sport: sport.toLowerCase(),
      date,
      lockedAtUtc: new Date().toISOString(),
      lockedAtMs: Date.now(),
      lockedAtFormatted: formatLockTimeWithZone(Date.now()),
      isExplicitlyLocked: false, boardView,marketFilter,modelProvenance:provenance(),
      legsCount: parlay.legsCount,
      poolChoice: (parlay as any).poolChoice || 'mixed',
      gameChoice: (parlay as any).gameChoice || 'cross',
      jointProb: parlay.jointProb,
      fairAmerican: parlay.fairAmerican,
      ticketExplanation: parlay.ticketExplanation,
      legs
    };
    if(boardView && !official.fallbackTo2Leg && captureFirst(localStorage,previewTicket,Date.now()))
      window.dispatchEvent(new Event('gatekeep_first_shown'));
    if(boardView==='focused'||(marketFilter && marketFilter!=='all'))return;
    const specific = key+'_'+legs.length+'_'+previewTicket.poolChoice+'_'+previewTicket.gameChoice;
    if (localStorage.getItem(specific) == null) localStorage.setItem(specific, JSON.stringify(previewTicket));
    localStorage.setItem(key, JSON.stringify(previewTicket));
  } catch { if(typeof window!=='undefined')window.dispatchEvent(new Event('gatekeep_capture_error')); }
}

export function freezeOfficialPotdParlay(sport: string, date: string, parlay: OfficialPotdParlay): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const key = `${FROZEN_TICKET_STORAGE_KEY}_${sport.toLowerCase()}_${date}`;
    localStorage.setItem(key, JSON.stringify(parlay));
  } catch { /* ignore */ }
}

export function getFrozenOfficialPotdParlay(sport: string, date: string): OfficialPotdParlay | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const key = `${FROZEN_TICKET_STORAGE_KEY}_${sport.toLowerCase()}_${date}`;
    const raw = localStorage.getItem(key);
    if (raw) return JSON.parse(raw);
  } catch { /* ignore */ }
  return null;
}
