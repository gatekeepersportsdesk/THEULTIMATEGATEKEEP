/**
 * Gatekeep Sports Desk — Canonical NHL Offer Contract & Verification
 *
 * Implements requirement 2:
 * "Build one canonical NHL offer object from the real projection and imported quote.
 * Carry game ID, player ID, exact line and side, book, quote timestamp if known,
 * both available prices, REAL/estimated input status, availability, dispersion,
 * pWin/pPush/pLoss, frozen form counts and the effective filter settings.
 * Use it for the desk, buckets, copy, official parlays and grading.
 * Never invent a missing field. Apply the user's actual juice cap on every actionable path."
 */

import { NhlSkaterProjection, NhlMarket, NhlOddsEntry, NhlSettings } from '../types/nhl';
import { InputsSource, AvailabilityStatus } from './availability';
import { PlayerCardForm, computePlayerCardForm, isFormFightingLean } from './player_card_form';
import { evalNhlRow, marketOf } from './nhl_board';
import { calculateEdgePp, americanToDecimal } from './odds';
import { getCanonicalGameId } from './parlay_core';

export interface CanonicalNhlOffer {
  id: string;
  gameId: string;
  playerId: number;
  player?: string;
  playerName: string;
  team: string;
  opp: string;
  market: NhlMarket;
  marketLabel: string;
  line: number;
  side: 'OVER' | 'UNDER';
  sportsbook?: string;
  book?: string;
  quoteTime?: string;
  odds: number;
  overOdds: number | null;
  underOdds: number | null;
  inputsSource: InputsSource;
  inputs: InputsSource;
  availability: AvailabilityStatus;
  avail: AvailabilityStatus;
  dispersion: number;
  r: number;
  mu: number;
  modelMu: number;
  pWin: number;
  pPush: number;
  pLoss: number;
  prob: number;
  pLean: number;
  edge: number;
  ev: number | null;
  engineTag: 'STAB' | 'FADE' | 'PASS';
  engineReason: string;
  isEngineQualified: boolean;
  isActionableEdge: boolean;
  gateReason?: string | null;
  form?: PlayerCardForm;
  formWarning?: boolean;
  formL5Pct?: number | null;
  formL10Pct?: number | null;
  formL5Hits?: number | null;
  formL5Games?: number | null;
  formL10Hits?: number | null;
  formL10Games?: number | null;
  formL5Avg?: number | null;
  formL10Avg?: number | null;
  filterSettings: NhlSettings;
  bucket?: 'EDGE' | 'SAFE' | 'AVOID';
  isEdge?: boolean;
  isSafe?: boolean;
  unit?: string;
}

/**
 * Builds the canonical NHL offer from a player projection, market, selected line, and odds entry.
 * Evaluates the genuine side and push-aware probability, applying the user's configured juice cap.
 */
export function buildCanonicalNhlOffer(
  p: NhlSkaterProjection,
  m: NhlMarket,
  line: number,
  entry: NhlOddsEntry | undefined,
  settings: NhlSettings,
  date?: string
): CanonicalNhlOffer | null {
  const mp = marketOf(p, m);
  if (!mp) return null;

  const evResult = evalNhlRow(p, m, line, entry, settings);
  if (!evResult) return null;

  const d = evResult.decision;

  // Genuine side selection:
  // Never map every non-FADE decision to OVER.
  // STAB -> OVER
  // FADE -> UNDER
  // PASS -> Determine genuine model lean and best priced side
  let side: 'OVER' | 'UNDER';
  if (d.tag === 'FADE') {
    side = 'UNDER';
  } else if (d.tag === 'STAB') {
    side = 'OVER';
  } else {
    // If under is priced and has better edge/ev or model mu < line
    if (d.edgeUnder !== null && (d.edgeOver === null || d.edgeUnder > d.edgeOver)) {
      side = 'UNDER';
    } else if (d.edgeOver !== null) {
      side = 'OVER';
    } else if (mp.mu < line || evResult.pUnder > evResult.pOver) {
      side = 'UNDER';
    } else {
      side = 'OVER';
    }
  }

  const postedOdds = side === 'UNDER' ? entry?.under : entry?.over;
  if (postedOdds == null) return null;

  const pWin = side === 'UNDER' ? evResult.pUnder : evResult.pOver;
  const pPush = evResult.pPush;
  const pLoss = Math.max(0, 1 - pWin - pPush);
  const live = Math.max(1e-9, 1 - pPush);
  const prob = pWin / live;

  // Push-aware EV: pWin * (decimal - 1) - pLoss
  const dec = americanToDecimal(postedOdds);
  const calculatedEv = pWin * (dec - 1) - pLoss;
  const pushAwareEv = (side === 'UNDER' ? d.evUnder : d.evOver) ?? calculatedEv;

  const edgePp = (side === 'UNDER' ? d.edgeUnder : d.edgeOver) ?? (calculateEdgePp(prob, postedOdds) ?? 0);

  const gameDate = date || new Date().toISOString().split('T')[0];
  const canonicalGameId = getCanonicalGameId(p.team, p.opp, p.gameId != null ? String(p.gameId) : undefined, gameDate);

  const unit = m === 'sog' ? 'SOG' : 'pts';
  const rawLogs = m === 'sog' ? p.recentShots : p.recentPoints;
  const cardForm = computePlayerCardForm(
    rawLogs || [],
    line,
    side,
    {
      oppFactor: mp.oppFactor,
      edge: edgePp,
      marketLabel: unit
    }
  );
  const formWarning = isFormFightingLean(cardForm, side, line);

  // Juice cap verification:
  // e.g. -240 is more juice than -175. If postedOdds < 0 and postedOdds < maxJuice (e.g. -240 < -175)
  const rawJuice = settings.maxJuice ?? -175;
  const maxJuice = -Math.min(175, Math.abs(rawJuice));
  const exceedsJuice = postedOdds < 0 && postedOdds < maxJuice;

  // Form gates: form >= 70% in L5 or L10, L5 >= 60%
  const l5 = cardForm?.l5;
  const l10 = cardForm?.l10;
  const formL5Games = l5?.games ?? 0;
  const formL10Games = l10?.games ?? 0;
  const formL5Hits = l5?.hits ?? 0;
  const formL10Hits = l10?.hits ?? 0;
  const formL5Pct = formL5Games > 0 ? (l5?.hitRatePct ?? null) : null;
  const formL10Pct = formL10Games > 0 ? (l10?.hitRatePct ?? null) : null;
  const formL5Avg = formL5Games > 0 ? (l5?.avgStat ?? null) : null;
  const formL10Avg = formL10Games > 0 ? (l10?.avgStat ?? null) : null;

  const hasFormLogs = formL5Games > 0 || formL10Games > 0;
  const meetsFormFloor = (formL5Pct != null && formL5Pct >= 70) || (formL10Pct != null && formL10Pct >= 70);
  const meetsL5Floor = formL5Pct == null || formL5Pct >= 60;
  const formPasses = hasFormLogs && formL5Games >= 5 && formL10Games >= 10 && meetsFormFloor && meetsL5Floor;

  const isEngineQualified = d.tag === 'STAB' || d.tag === 'FADE';
  const isInputReal = p.inputsSource === 'REAL';
  const isPlayerActive = p.availability === 'ACTIVE';

  let isActionableEdge = false;
  let gateReason: string | null = null;

  if (!Number.isFinite(postedOdds) || Math.abs(postedOdds) < 100) {
    gateReason = 'Invalid price';
  } else if (exceedsJuice) {
    gateReason = `Exceeds max juice (${maxJuice})`;
  } else if (d.tag === 'PASS') {
    gateReason = d.reason || 'Engine PASS';
  } else if (!isEngineQualified) {
    gateReason = 'Not engine qualified';
  } else if (!isPlayerActive) {
    gateReason = `Availability ${p.availability}`;
  } else if (!isInputReal) {
    gateReason = `Input quality ${p.inputsSource}`;
  } else if (!formPasses) {
    gateReason = formL5Pct != null && formL5Pct < 60 ? `L5 hit rate ${Math.round(formL5Pct)}% < 60% floor` : 'Form < 70%';
  } else if (prob < 0.60) {
    gateReason = `Model prob ${(prob * 100).toFixed(1)}% < 60%`;
  } else if (edgePp <= 0) {
    gateReason = 'No positive edge';
  } else if (pushAwareEv <= 0) {
    gateReason = 'Does not survive vig (EV <= 0)';
  } else {
    isActionableEdge = true;
  }

  const isSafe = !isActionableEdge && isEngineQualified && pushAwareEv > 0 && Math.abs(postedOdds) >= 100 && prob >= 0.58 && !exceedsJuice && isInputReal && isPlayerActive && formPasses;
  const bucket: 'EDGE' | 'SAFE' | 'AVOID' = isActionableEdge ? 'EDGE' : (isSafe ? 'SAFE' : 'AVOID');

  const id = `${canonicalGameId}:${p.playerId}:${m}:${line}:${side}`;

  return {
    id,
    gameId: canonicalGameId,
    playerId: p.playerId,
    player: p.name,
    playerName: p.name,
    team: p.team,
    opp: p.opp || '',
    market: m,
    marketLabel: m === 'sog' ? 'Shots on Goal' : 'Points',
    line,
    side,
    sportsbook: entry?.book,
    book: entry?.book,
    quoteTime: entry?.asOf,
    odds: postedOdds,
    overOdds: entry?.over ?? null,
    underOdds: entry?.under ?? null,
    inputsSource: p.inputsSource,
    inputs: p.inputsSource,
    availability: p.availability,
    avail: p.availability,
    dispersion: mp.r,
    r: mp.r,
    mu: mp.mu,
    modelMu: mp.mu,
    pWin,
    pPush,
    pLoss,
    prob,
    pLean: prob,
    edge: edgePp,
    ev: pushAwareEv,
    engineTag: d.tag,
    engineReason: d.reason,
    isEngineQualified,
    isActionableEdge,
    gateReason,
    form: cardForm,
    formWarning,
    formL5Pct,
    formL10Pct,
    formL5Hits,
    formL5Games,
    formL10Hits,
    formL10Games,
    formL5Avg,
    formL10Avg,
    filterSettings: settings,
    bucket,
    isEdge: isActionableEdge,
    isSafe,
    unit
  };
}
