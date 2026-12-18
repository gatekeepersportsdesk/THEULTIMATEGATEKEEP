import { fmtAmerican } from './odds';
import { PlayerCardForm } from './player_card_form';

export type CopyBucket = 'edge' | 'safe';

export interface CopyablePlayItem {
  id?: string | number;
  player: string;
  team: string;
  opp: string;
  market: string;
  marketLabel?: string;
  side: 'OVER' | 'UNDER' | 'over' | 'under';
  line: number;
  odds: number | null;
  quoteLabel?: string;
  pLean?: number;
  prob?: number;
  edge: number;
  ev?: number | null;
  hasMarket?: boolean;
  hasOdds?: boolean;
  modelMu?: number | null;
  unit?: string;
  form?: PlayerCardForm | null;
  processScore?: number | null;
}

export interface FormatCopiedPlaysOptions {
  sportLabel: string;
  bucket: CopyBucket;
  plays: CopyablePlayItem[];
  date: string;
  safeThreshold?: number;
  marketFilter?: string;
  copiedAt?: string;
  preserveOrder?: boolean;
}

export interface CopiedPlaysResult {
  text: string;
  count: number;
  toast: string;
}

const SEPARATOR = '----------------------------------------------------------------------';

/**
 * Only rows with real posted odds on the chosen side can be copied.
 * Unpriced / model-only rows are strictly excluded.
 */
export function isPlayPriced(p: CopyablePlayItem): boolean {
  return (
    p.hasMarket !== false &&
    p.hasOdds !== false &&
    p.odds !== null &&
    p.odds !== undefined &&
    Number.isFinite(p.odds)
  );
}

/**
 * Formats L5 and L10 hit rate + average for clipboard export.
 * When form logs are missing for either window, emits "—" (never fabricates 0%).
 */
export function formatPlayFormSegment(form?: PlayerCardForm | null): string {
  const formatWindow = (
    w: PlayerCardForm['l5'] | undefined
  ): string => {
    if (!w || w.games <= 0 || w.hitRatePct === null || w.hitRatePct === undefined || !Number.isFinite(w.hitRatePct)) {
      return '—';
    }
    const pctStr = `${Math.round(w.hitRatePct)}%`;
    if (w.avgStat !== null && w.avgStat !== undefined && Number.isFinite(w.avgStat)) {
      return `${pctStr} (avg ${w.avgStat})`;
    }
    if (w.hits !== null && w.hits !== undefined && w.games > 0) {
      return `${w.hits}/${w.games} (${pctStr})`;
    }
    return pctStr;
  };

  const l5Text = formatWindow(form?.l5);
  const l10Text = formatWindow(form?.l10);
  return `L5: ${l5Text} | L10: ${l10Text}`;
}

/**
 * Formats a single ranked play line containing full offline picker context.
 */
export function formatCopiedPlayLine(p: CopyablePlayItem, index: number): string {
  const rank = index + 1;
  const team = (p.team || '').trim() || 'TBD';
  const opp = (p.opp || '').trim() || 'TBD';
  const matchup = `${team} vs ${opp}`;
  const marketDisplay = (p.marketLabel || p.market || '').trim() || 'PROP';
  const sideDisplay = String(p.side || 'OVER').toUpperCase();
  const oddsStr = p.odds !== null && p.odds !== undefined && Number.isFinite(p.odds)
    ? fmtAmerican(p.odds)
    : '—';

  const prob = p.pLean ?? p.prob ?? 0.5;
  const modelStr = `Model ${(prob * 100).toFixed(1)}%`;

  const parts: string[] = [
    `${rank}. ${p.player}`,
    matchup,
    `${marketDisplay} ${sideDisplay} ${p.line}`,
    p.quoteLabel ?? oddsStr,
    modelStr
  ];

  if (p.edge !== null && p.edge !== undefined && Number.isFinite(p.edge) && Math.abs(p.edge) <= 50) {
    parts.push(`Edge ${p.edge >= 0 ? '+' : ''}${p.edge.toFixed(1)}pp`);
  }

  if (p.ev !== null && p.ev !== undefined && Number.isFinite(p.ev)) {
    const evPct = p.ev * 100;
    parts.push(`EV ${evPct >= 0 ? '+' : ''}${evPct.toFixed(1)}%`);
  }

  if (p.modelMu !== null && p.modelMu !== undefined && Number.isFinite(p.modelMu)) {
    parts.push(`μ ${p.modelMu >= 10 ? p.modelMu.toFixed(1) : p.modelMu.toFixed(2)}`);
  }

  let effectiveForm = p.form;
  if (!effectiveForm || !effectiveForm.hasForm) {
    const pAny = p as any;
    if (pAny.formL5Games != null || pAny.formL10Games != null) {
      const l5Games = pAny.formL5Games ?? 0;
      const l10Games = pAny.formL10Games ?? 0;
      const l5Hits = pAny.formL5Hits ?? (l5Games && pAny.formL5Pct != null ? Math.round((pAny.formL5Pct / 100) * l5Games) : 0);
      const l10Hits = pAny.formL10Hits ?? (l10Games && pAny.formL10Pct != null ? Math.round((pAny.formL10Pct / 100) * l10Games) : 0);
      effectiveForm = {
        l5: { games: l5Games, hits: l5Hits, hitRatePct: pAny.formL5Pct ?? 0, avgStat: pAny.formL5Avg ?? null },
        l10: { games: l10Games, hits: l10Hits, hitRatePct: pAny.formL10Pct ?? 0, avgStat: pAny.formL10Avg ?? null },
        hasForm: l5Games > 0 || l10Games > 0,
        whyThisLean: '',
        oppTier: 'neutral',
        oppBadge: ''
      };
    }
  }

  parts.push(formatPlayFormSegment(effectiveForm));

  if (p.processScore !== null && p.processScore !== undefined && Number.isFinite(p.processScore)) {
    const normalized = p.processScore >= 10 ? p.processScore - 10 : p.processScore;
    parts.push(`Process ${normalized.toFixed(2)}`);
  }

  return parts.join(' | ');
}

/**
 * Builds the complete clipboard text block + toast message for Edge or Safe bucket exports.
 */
export function formatCopiedPlaysBlock(options: FormatCopiedPlaysOptions): CopiedPlaysResult {
  const {
    sportLabel,
    bucket,
    plays,
    date,
    safeThreshold = 0.58,
    marketFilter = 'all',
    copiedAt,
    preserveOrder = true
  } = options;

  const pricedPlays = plays.filter(isPlayPriced);

  if (pricedPlays.length === 0) {
    const emptyMsg = `No ${bucket} plays for ${date}`;
    return {
      text: emptyMsg,
      count: 0,
      toast: emptyMsg
    };
  }

  const ordered = preserveOrder
    ? pricedPlays
    : [...pricedPlays].sort((a, b) => (b.edge ?? -Infinity) - (a.edge ?? -Infinity));

  const timeStr = copiedAt ?? new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const sportUpper = (sportLabel || '').trim().toUpperCase();
  const bucketHeader = bucket === 'edge' ? 'EDGE PLAYS' : 'SAFE PLAYS';
  const safePct = Math.round(safeThreshold * 100);
  const baseFilter = bucket === 'edge'
    ? 'High edge + model≥60% + form≥70% (L5≥60%)'
    : `Model≥${safePct}% + form≥70% (L5≥60%), non-Edge`;
  const filterLine = marketFilter && marketFilter !== 'all'
    ? `${baseFilter} | Market: ${marketFilter}`
    : baseFilter;

  const headerLines = [
    `GATEKEEP — ${sportUpper} ${bucketHeader} | Date: ${date} | Copied: ${timeStr}`,
    `Filters: ${filterLine}`,
    SEPARATOR
  ];

  const bodyLines = ordered.map((p, idx) => formatCopiedPlayLine(p, idx));
  const countLabel = `${ordered.length} ${ordered.length === 1 ? 'play' : 'plays'}`;
  const footerLines = [
    SEPARATOR,
    `Count: ${countLabel}`
  ];

  return {
    text: [...headerLines, ...bodyLines, ...footerLines].join('\n'),
    count: ordered.length,
    toast: `Copied ${ordered.length} ${bucket} ${ordered.length === 1 ? 'play' : 'plays'}`
  };
}

/**
 * Generates official clipboard text directly from a saved snapshot record (P0).
 */
export function formatCopiedSnapshotBlock(snapshot: any): CopiedPlaysResult {
  const sportUpper = (snapshot.sport || '').trim().toUpperCase();
  const bucketHeader = snapshot.bucket === 'edge'
    ? (snapshot.view === 'focused' ? 'FOCUSED EDGE PLAYS (TRIAL)' : 'EDGE PLAYS')
    : snapshot.bucket === 'safe' ? 'SAFE PLAYS' : 'TODAYS PLAYS';
  const timeStr = snapshot.lockTimeFormatted || '00:00';
  const snapIdStr = `Snapshot ID: ${snapshot.snapshotId}`;
  const baseFilter = snapshot.view === 'focused'
    ? 'Focused Paper Trial (Top 10 by EV · Max 1 per player/stat)'
    : snapshot.bucket === 'edge'
    ? 'High edge + model≥60% + form≥70% (L5≥60%)'
    : `Model≥${Math.round(((snapshot.activeFilters?.safeThreshold) ?? 0.58) * 100)}% + form≥70% (L5≥60%), non-Edge`;
  const filterLine = snapshot.marketFilter && snapshot.marketFilter !== 'all'
    ? `${baseFilter} | Market: ${snapshot.marketFilter}`
    : baseFilter;

  const headerLines = [
    `GATEKEEP — ${sportUpper} ${bucketHeader} | Date: ${snapshot.slateDate} | Locked: ${timeStr}`,
    `Filters: ${filterLine}`,
    snapIdStr,
    SEPARATOR
  ];

  const bodyLines = (snapshot.legs || []).map((leg: any, idx: number) => {
    const side = String(leg.side).toUpperCase();
    const over = side === 'OVER' ? leg.odds ?? leg.bothOdds?.overOdds : leg.bothOdds?.overOdds;
    const under = side === 'UNDER' ? leg.odds ?? leg.bothOdds?.underOdds : leg.bothOdds?.underOdds;
    const chosen = side === 'OVER' ? over : under;
    const quoteLabel = [
      `Pick price: ${fmtAmerican(chosen)}`,
      `Over: ${fmtAmerican(over)}`,
      `Under: ${fmtAmerican(under)}`,
      `Book: ${leg.sportsbook || '—'}`,
      `Quote time: ${leg.quoteTime || '—'}`
    ].join(' | ');
    return formatCopiedPlayLine({
      quoteLabel,
      player: leg.player,
      team: leg.team,
      opp: leg.opp,
      market: leg.market,
      marketLabel: leg.marketLabel,
      side: leg.side,
      line: leg.line,
      odds: leg.odds,
      prob: leg.modelProb,
      pLean: leg.modelProb,
      edge: leg.edgeBreakEven ?? leg.edge,
      ev: leg.ev,
      modelMu: leg.modelMu,
      unit: leg.unit,
      form: leg.form,
      formL5Games: leg.formL5Games,
      formL10Games: leg.formL10Games,
      formL5Hits: leg.formL5Hits,
      formL10Hits: leg.formL10Hits,
      formL5Pct: leg.formL5Pct,
      formL10Pct: leg.formL10Pct,
      formL5Avg: leg.formL5Avg,
      formL10Avg: leg.formL10Avg
    } as any, idx);
  });

  const countLabel = `${(snapshot.legs || []).length} ${(snapshot.legs || []).length === 1 ? 'play' : 'plays'}`;
  const footerLines = [
    SEPARATOR,
    `Count: ${countLabel}`
  ];

  return {
    text: [...headerLines, ...bodyLines, ...footerLines].join('\n'),
    count: (snapshot.legs || []).length,
    toast: `Copied ${(snapshot.legs || []).length} ${snapshot.bucket} ${(snapshot.legs || []).length === 1 ? 'play' : 'plays'}`
  };
}
