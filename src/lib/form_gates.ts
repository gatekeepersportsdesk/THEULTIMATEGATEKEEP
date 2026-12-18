/**
 * Shared Form, Model, and Mean-Clearance (μ) Hard Gates
 *
 * Single source of truth used across:
 *  - Today's Plays buckets (Edge / Safe / Avoid)
 *  - Pick of the Day (POTD)
 *  - Parlay Picker / Ticket Builder candidate legs & auto-built tickets
 *  - History & Calibration optional live-gate filter
 *
 * Rules:
 *  1. Form is computed at the exact bettable line and side (`computePlayerCardForm`).
 *  2. Missing form logs -> DISQUALIFY when `enforceForm` is active (never invent 0%).
 *  3. Hard L5 floor: reject if L5 has games and L5 hit% < 60%, EVEN IF L10 >= 70% or model % is high.
 *  4. Primary form floor: require L5 hit% >= 70% OR L10 hit% >= 70%. Prefer L5 >= 70% AND L10 >= 70%.
 *  5. Soft μ reject:
 *     - Compare model μ against line on the chosen side (`diff = OVER ? μ - line : line - μ`).
 *     - Clear margin = `|line| <= 1.0 ? 0.10 : 0.22` (e.g. catches μ = 2.2–2.4 on O2.5, μ = 1.5–1.7 on U1.5).
 *     - In `strictMu` mode (POTD, Parlay suggestions): reject ANY `diff < clearMargin`.
 *     - In bucket mode (Edge / Safe): demote to Avoid if `diff < clearMargin && (diff < 0 || minPresentHitPct < 75)`.
 */

import { PlayerCardForm, computePlayerCardForm } from './player_card_form';

export interface FormGateInput {
  form?: PlayerCardForm | null;
  mu?: number | null;
  line: number;
  side: 'OVER' | 'UNDER' | 'over' | 'under' | string;
  /** Minimum L5 or L10 hit rate % (default 70) */
  formFloor?: number;
  /** Hard L5 minimum hit rate % (default 60; rejects even when L10 >= 70%) */
  minL5Floor?: number;
  /** Require BOTH L5 >= formFloor AND L10 >= formFloor (true for POTD only) */
  requireBothWindows?: boolean;
  /** Require form logs and floors (default true) */
  enforceForm?: boolean;
  /** Require strictly clear μ margin vs line on chosen side (true for POTD & Parlay suggestions) */
  strictMu?: boolean;
}

export interface MuClearanceResult {
  hasMu: boolean;
  diff: number | null;
  clearMargin: number;
  isThin: boolean;
  isWrongSide: boolean;
}

export interface FormGateResult {
  passed: boolean;
  reason: string | null;
  hasLogs: boolean;
  l5Pct: number | null;
  l10Pct: number | null;
  bothStrong: boolean;
  muCheck: MuClearanceResult;
}

export function evaluateMuClearance(
  mu: number | null | undefined,
  line: number,
  side: 'OVER' | 'UNDER' | 'over' | 'under' | string
): MuClearanceResult {
  const clearMargin = Math.abs(line) <= 1.0 ? 0.10 : 0.22;
  if (mu == null || !Number.isFinite(mu) || !Number.isFinite(line)) {
    return { hasMu: false, diff: null, clearMargin, isThin: false, isWrongSide: false };
  }
  const isUnder = String(side).toUpperCase() === 'UNDER';
  const diff = isUnder ? line - mu : mu - line;
  return {
    hasMu: true,
    diff,
    clearMargin,
    isThin: diff < clearMargin,
    isWrongSide: diff < 0
  };
}

export function evaluatePlayFormGate(input: FormGateInput): FormGateResult {
  const formFloor = input.formFloor ?? 70;
  const minL5Floor = input.minL5Floor ?? 60;
  const requireBothWindows = input.requireBothWindows ?? false;
  const enforceForm = input.enforceForm ?? true;
  const strictMu = input.strictMu ?? false;

  const f = input.form ?? null;
  const l5Games = f?.l5?.games ?? 0;
  const l10Games = f?.l10?.games ?? 0;
  const hasLogs = Boolean(f && f.hasForm && (l5Games > 0 || l10Games > 0));

  const l5Pct =
    l5Games > 0 && f?.l5?.hitRatePct != null && Number.isFinite(f.l5.hitRatePct)
      ? f.l5.hitRatePct
      : null;
  const l10Pct =
    l10Games > 0 && f?.l10?.hitRatePct != null && Number.isFinite(f.l10.hitRatePct)
      ? f.l10.hitRatePct
      : null;

  const clearsL5 = l5Pct !== null && l5Pct >= formFloor;
  const clearsL10 = l10Pct !== null && l10Pct >= formFloor;
  const bothStrong = clearsL5 && clearsL10;
  const muCheck = evaluateMuClearance(input.mu, input.line, input.side);

  if (enforceForm) {
    if (!hasLogs) {
      return {
        passed: false,
        reason: 'No form logs',
        hasLogs,
        l5Pct,
        l10Pct,
        bothStrong: false,
        muCheck
      };
    }

    if (requireBothWindows) {
      if (l5Pct === null || l10Pct === null) {
        return {
          passed: false,
          reason: 'Needs both L5 & L10 logs',
          hasLogs,
          l5Pct,
          l10Pct,
          bothStrong: false,
          muCheck
        };
      }
      if (l5Pct < minL5Floor) {
        return {
          passed: false,
          reason: `L5 ${l5Pct}% < ${minL5Floor}%`,
          hasLogs,
          l5Pct,
          l10Pct,
          bothStrong: false,
          muCheck
        };
      }
      if (!clearsL5 || !clearsL10) {
        return {
          passed: false,
          reason: `Requires L5 ≥${formFloor}% & L10 ≥${formFloor}%`,
          hasLogs,
          l5Pct,
          l10Pct,
          bothStrong: false,
          muCheck
        };
      }
    } else {
      if (l5Pct !== null && l5Pct < minL5Floor) {
        return {
          passed: false,
          reason: `L5 ${l5Pct}% < ${minL5Floor}%`,
          hasLogs,
          l5Pct,
          l10Pct,
          bothStrong: false,
          muCheck
        };
      }

      if (!clearsL5 && !clearsL10) {
        return {
          passed: false,
          reason: `Form < ${formFloor}%`,
          hasLogs,
          l5Pct,
          l10Pct,
          bothStrong: false,
          muCheck
        };
      }
    }
  }

  if (muCheck.hasMu && muCheck.isThin) {
    if (strictMu) {
      return {
        passed: false,
        reason: muCheck.isWrongSide ? 'μ on wrong side of line' : 'Soft μ vs line',
        hasLogs,
        l5Pct,
        l10Pct,
        bothStrong,
        muCheck
      };
    }

    const presentPcts = [l5Pct, l10Pct].filter((v): v is number => v !== null);
    const minPresentPct = presentPcts.length > 0 ? Math.min(...presentPcts) : 0;
    if (muCheck.isWrongSide || minPresentPct < 75) {
      return {
        passed: false,
        reason: muCheck.isWrongSide ? 'Soft μ (wrong side)' : 'Soft μ + borderline form',
        hasLogs,
        l5Pct,
        l10Pct,
        bothStrong,
        muCheck
      };
    }
  }

  return {
    passed: true,
    reason: null,
    hasLogs,
    l5Pct,
    l10Pct,
    bothStrong,
    muCheck
  };
}

export interface FrozenFormLock {
  l5Pct: number | null;
  l10Pct: number | null;
  l5Avg: number | null;
  l10Avg: number | null;
  l5Games: number;
  l10Games: number;
}

export function formLockToCardForm(lock?: FrozenFormLock | null): PlayerCardForm | null {
  if (!lock) return null;
  const hasForm = (lock.l5Games ?? 0) > 0 || (lock.l10Games ?? 0) > 0;
  if (!hasForm) return null;
  return {
    l5: {
      games: lock.l5Games,
      hits: lock.l5Pct != null ? Math.round((lock.l5Pct / 100) * lock.l5Games) : 0,
      hitRatePct: lock.l5Pct,
      avgStat: lock.l5Avg
    },
    l10: {
      games: lock.l10Games,
      hits: lock.l10Pct != null ? Math.round((lock.l10Pct / 100) * lock.l10Games) : 0,
      hitRatePct: lock.l10Pct,
      avgStat: lock.l10Avg
    },
    hasForm: true,
    whyThisLean: '',
    oppTier: 'neutral',
    oppBadge: ''
  };
}

export function extractFormLock(
  logsNewestFirst: number[] | null | undefined,
  line: number,
  side: 'OVER' | 'UNDER' | 'over' | 'under'
): FrozenFormLock | undefined {
  const cf = computePlayerCardForm(logsNewestFirst, line, String(side).toUpperCase() === 'UNDER' ? 'UNDER' : 'OVER');
  if (!cf.hasForm) return undefined;
  return {
    l5Pct: cf.l5.hitRatePct,
    l10Pct: cf.l10.hitRatePct,
    l5Avg: cf.l5.avgStat,
    l10Avg: cf.l10.avgStat,
    l5Games: cf.l5.games,
    l10Games: cf.l10.games
  };
}
