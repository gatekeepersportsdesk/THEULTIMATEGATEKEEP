import React from 'react';
import { PickOfTheDay, formatPotdWinReason } from '../../lib/pick_of_the_day';
import { Crown, Zap, Trophy } from 'lucide-react';
import { fmtAmerican } from '../../lib/odds';

interface Props {
  pick: PickOfTheDay | null;
  sportLabel: string;
  isOverallBest?: boolean;
  hasImportedOdds?: boolean;
  formFloor?: number;
  modelFloorPct?: number;
  requireForm?: boolean;
  requireModelFloor?: boolean;
}

export const PickOfTheDayCard: React.FC<Props> = ({
  pick,
  sportLabel,
  isOverallBest,
  hasImportedOdds = false,
  formFloor = 70,
  modelFloorPct = 60,
  requireForm = true,
  requireModelFloor = true
}) => {
  const gateParts: string[] = [];
  if (requireForm) gateParts.push(`form ≥${formFloor}%`);
  if (requireModelFloor) gateParts.push(`model ≥${modelFloorPct}%`);
  const gateSummary = gateParts.length > 0 ? gateParts.join(' and ') : 'EV > 0';

  if (!pick) {
    return (
      <div className="bg-[#121824] rounded-2xl border border-[#222d3e] p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-sm">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-[#0f1520] border border-[#222d3e] flex items-center justify-center text-[#556277] shrink-0">
            <Crown className="w-4 h-4 text-[#556277]" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-[10px] font-mono uppercase tracking-wider font-bold text-[#8b97ac]">
                {sportLabel} · Pick of the Day
              </span>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-[#182232] text-amber-400 border border-amber-500/30 font-semibold">
                {hasImportedOdds ? 'No Qualifier' : 'Odds Required'}
              </span>
            </div>
            <p className="text-xs font-mono font-bold text-white mt-1">
              {hasImportedOdds
                ? `No Pick of the Day — no play clears${requireForm ? ` L5 ≥${formFloor}% & L10 ≥${formFloor}%` : ''}${requireModelFloor ? `${requireForm ? ', ' : ' '}model ≥${modelFloorPct}%` : ''}, and clear μ.`
                : 'Import odds to unlock Pick of the Day.'}
            </p>
            <p className="text-[11px] font-mono text-[#8b97ac] mt-0.5">
              {hasImportedOdds
                ? `Empty POTD beats a soft anchor. Never falls back to max-EV or stale cache. Requires posted book price, EV > 0, |edge| ≤ 50pp, clear μ vs line${requireForm ? `, L5 ≥${formFloor}% and L10 ≥${formFloor}% (both logs required)` : ''}${requireModelFloor ? `, and model ≥${modelFloorPct}%` : ''}.`
                : `Ranked by EV descending among survivors clearing EV > 0, clear μ vs line${requireForm ? `, L5 ≥${formFloor}% & L10 ≥${formFloor}%` : ''}${requireModelFloor ? `, and model ≥${modelFloorPct}%` : ''}.`}
            </p>
          </div>
        </div>
        <div className="text-[11px] font-mono text-[#556277] shrink-0 hidden md:block">
          Rule B · L5 &amp; L10 Form Gated
        </div>
      </div>
    );
  }

  const oddsStr = fmtAmerican(pick.odds);
  const evPct = (pick.ev * 100).toFixed(1);
  const isValidEdge = pick.edge != null && Number.isFinite(pick.edge) && Math.abs(pick.edge) <= 50;
  const edgePts = isValidEdge ? `${pick.edge >= 0 ? '+' : ''}${pick.edge.toFixed(1)}pp` : '—';
  const probPct = (pick.modelProb * 100).toFixed(1);
  const whyWon = pick.winReason || formatPotdWinReason({
    formL5Pct: pick.formL5Pct,
    formL10Pct: pick.formL10Pct,
    formFloor,
    modelProb: pick.modelProb,
    ev: pick.ev
  });

  const activeRuleLabels = [
    'Ranked by EV',
    ...(requireForm ? [`L5 & L10 ≥${formFloor}%`] : []),
    ...(requireModelFloor ? [`Model ≥${modelFloorPct}%`] : []),
    'Clear μ'
  ].join(' · ');

  return (
    <div className={`rounded-2xl border p-4 shadow-lg transition relative overflow-hidden ${
      isOverallBest
        ? 'bg-gradient-to-r from-[#111c2a] via-[#122030] to-[#121824] border-amber-500/60 shadow-amber-950/20'
        : 'bg-gradient-to-r from-[#0d1622] to-[#121824] border-cyan-500/50 shadow-cyan-950/20'
    }`}>
      {/* Top Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[#222d3e]/70 mb-3">
        <div className="flex items-center gap-2">
          <div className={`p-1.5 rounded-lg flex items-center justify-center ${
            isOverallBest ? 'bg-amber-400 text-slate-950 font-bold' : 'bg-amber-400/90 text-slate-950 font-bold'
          }`}>
            <Crown className="w-3.5 h-3.5 fill-current" />
          </div>
          <span className="text-xs font-mono uppercase tracking-wider font-bold text-white">
            {sportLabel} · Pick of the Day
          </span>
          <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-amber-950/90 text-amber-300 border border-amber-500/60 flex items-center gap-1">
            <Crown className="w-3 h-3 text-amber-400" />
            POTD
          </span>
          {isOverallBest && (
            <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-amber-400 text-slate-950 flex items-center gap-1">
              <Trophy className="w-3 h-3 fill-current" />
              Slate Best EV
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 text-[11px] font-mono text-[#8b97ac] flex-wrap">
          {pick.capturedAt && (
            <span className="px-2 py-0.5 rounded bg-[#182232] text-cyan-400 border border-[#222d3e] font-semibold">
              Calculated: {new Date(pick.capturedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </span>
          )}
          <span>{activeRuleLabels}</span>
        </div>
      </div>

      {/* Main Pick Content */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        {/* Player and Selection */}
        <div className="space-y-1.5">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-base sm:text-lg font-bold text-white font-display uppercase tracking-wide">
              {pick.player}
            </span>
            <span className="text-xs font-mono px-2 py-0.5 rounded bg-[#182232] text-cyan-300 border border-[#222d3e]">
              {pick.team} {pick.opp ? `vs ${pick.opp}` : ''}
            </span>
            <span className="text-xs font-mono px-2 py-0.5 rounded bg-[#0f1520] text-[#8b97ac] border border-[#222d3e]">
              {pick.marketLabel}
            </span>
          </div>

          <div className="flex items-center gap-2 pt-0.5">
            <span className={`text-xs font-mono font-bold px-2.5 py-1 rounded-lg uppercase tracking-wide border ${
              pick.side === 'over'
                ? 'bg-emerald-950 text-emerald-300 border-emerald-500'
                : 'bg-orange-950 text-orange-300 border-orange-500'
            }`}>
              {pick.side.toUpperCase()} {pick.line}
            </span>
            <span className="text-xs font-mono font-bold text-white bg-[#0f1520] border border-[#222d3e] px-2.5 py-1 rounded-lg">
              {oddsStr}
            </span>
          </div>

          {whyWon && (
            <div className="pt-0.5 flex items-center gap-2 flex-wrap">
              <span className="text-[10px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded bg-amber-950/80 border border-amber-500/40 text-amber-300 font-bold">
                Why it won
              </span>
              <span className="text-xs font-mono font-semibold text-amber-200">
                {whyWon}
              </span>
              {(pick.formL5Pct != null || pick.formL10Pct != null) && (
                <span className="text-[11px] font-mono text-[#8b97ac]">
                  ({pick.formL5Pct != null ? `L5 ${pick.formL5Pct}%${pick.formL5Avg != null ? ` · avg ${pick.formL5Avg}` : ''}` : 'L5 —'}
                  {' | '}
                  {pick.formL10Pct != null ? `L10 ${pick.formL10Pct}%${pick.formL10Avg != null ? ` · avg ${pick.formL10Avg}` : ''}` : 'L10 —'})
                </span>
              )}
            </div>
          )}
        </div>

        {/* Math & EV Metrics */}
        <div className="flex items-center gap-2 sm:gap-3 flex-wrap">
          {pick.modelMu != null && Number.isFinite(pick.modelMu) && (
            <div className="bg-[#0f1520] border border-[#222d3e] rounded-xl px-3 py-1.5 text-center min-w-[76px]">
              <span className="text-[10px] font-mono text-[#8b97ac] uppercase block">Model μ</span>
              <span className="text-xs sm:text-sm font-mono font-bold text-sky-400">
                {pick.modelMu >= 10 ? pick.modelMu.toFixed(1) : pick.modelMu.toFixed(2)}
              </span>
            </div>
          )}

          <div className="bg-[#0f1520] border border-[#222d3e] rounded-xl px-3 py-1.5 text-center min-w-[85px]">
            <span className="text-[10px] font-mono text-[#8b97ac] uppercase block">Model Win</span>
            <span className="text-xs sm:text-sm font-mono font-bold text-white">{probPct}%</span>
          </div>

          <div className="bg-[#0f1520] border border-[#222d3e] rounded-xl px-3 py-1.5 text-center min-w-[85px]">
            <span className="text-[10px] font-mono text-[#8b97ac] uppercase block">Edge</span>
            <span className="text-xs sm:text-sm font-mono font-bold text-emerald-400">{edgePts}</span>
          </div>

          <div className="bg-emerald-950/80 border border-emerald-500 rounded-xl px-3.5 py-1.5 text-center min-w-[100px] shadow-sm shadow-emerald-950/50 flex flex-col justify-center">
            <span className="text-[10px] font-mono text-emerald-300 uppercase font-bold flex items-center justify-center gap-1">
              <Zap className="w-3 h-3 text-emerald-400 fill-current animate-pulse" />
              EV
            </span>
            <span className="text-sm sm:text-base font-mono font-bold text-emerald-300">
              +{evPct}% EV
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};
