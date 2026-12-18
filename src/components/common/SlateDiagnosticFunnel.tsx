import React, { useState, useMemo } from 'react';
import { Filter, ChevronDown, ChevronUp, AlertTriangle, CheckCircle, BarChart3, ShieldAlert } from 'lucide-react';
import { PlayItem } from './TodaysPlaysSection';
import { CardRow } from '../../lib/card_core';
import { normalizeMarketKey } from '../../lib/picker_grading';
import { priceMarket } from '../../lib/odds';

interface SlateDiagnosticFunnelProps {
  plays: PlayItem[];
  focusedEdgePlays: PlayItem[];
  sport?: string;
  cardRows?: CardRow[];
  date?: string;
}

interface FunnelStage {
  name: string;
  count: number;
  excludedCount: number;
  exclusionReasons: Record<string, number>;
}

interface DisagreementItem {
  id: string;
  player: string;
  market: string;
  side: string;
  line: number;
  odds: number | null;
  engineTag: string;
  engineReason: string;
  pickerBucket: string;
  disagreementReason: string;
}

interface CalibrationSlice {
  market: string;
  side: string;
  count: number;
  distinctSlates: number;
  forecastAvg: number;
  bookAvg: number | null;
  actualHitRate: number | null;
  brierModel: number | null;
  brierBook: number | null;
}

export const SlateDiagnosticFunnel: React.FC<SlateDiagnosticFunnelProps> = ({
  plays,
  focusedEdgePlays,
  sport = 'nhl',
  cardRows = [],
  date
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<'funnel' | 'disagreements' | 'calibration'>('funnel');

  // 1. Funnel Stages Breakdown
  const funnelData = useMemo(() => {
    // Stage 1: Priced Offers
    const pricedOffers = plays.filter(p => p.hasOdds !== false && p.odds != null);

    // Stage 2: Engine Qualified
    const stage1Exclusions: Record<string, number> = {};
    const engineQualified: PlayItem[] = [];
    for (const p of pricedOffers) {
      if (p.engineTag === 'PASS' || p.isEngineQualified === false) {
        const reason = p.engineReason || 'Engine PASS';
        stage1Exclusions[reason] = (stage1Exclusions[reason] || 0) + 1;
      } else {
        engineQualified.push(p);
      }
    }

    // Stage 3: Eligible EDGE
    const stage2Exclusions: Record<string, number> = {};
    const eligibleEdge: PlayItem[] = [];
    for (const p of engineQualified) {
      if (p.isEdge) {
        eligibleEdge.push(p);
      } else {
        const reason = (p as any).gateReason || (p as any)._gateReason || 'Disqualified by Picker Gate';
        stage2Exclusions[reason] = (stage2Exclusions[reason] || 0) + 1;
      }
    }

    // Stage 4: Focused EDGE (Top 10 EV, max 1 per player/stat)
    const stage3Exclusions: Record<string, number> = {};
    const focusedCount = focusedEdgePlays.length;
    const diff = Math.max(0, eligibleEdge.length - focusedCount);
    if (diff > 0) {
      stage3Exclusions['Exceeded Top 10 EV cap or player deduplication'] = diff;
    }

    // Stage 5: Official Parlay Candidates (REAL, ACTIVE, positive EV, sportsbook verified)
    const parlayCandidates = eligibleEdge.filter(p => {
      const inputs = (p as any).inputsSource || (p as any).inputs;
      const avail = (p as any).availability || (p as any).avail;
      const book = (p as any).sportsbook || (p as any).book;
      return inputs === 'REAL' && avail === 'ACTIVE' && Boolean(book) && (p.ev == null || p.ev > 0);
    });
    const stage4Exclusions: Record<string, number> = {};
    const parlayExcluded = Math.max(0, eligibleEdge.length - parlayCandidates.length);
    if (parlayExcluded > 0) {
      stage4Exclusions['Unverified sportsbook, ESTIMATED input, or inactive status'] = parlayExcluded;
    }

    const stages: FunnelStage[] = [
      {
        name: 'Priced Offers',
        count: pricedOffers.length,
        excludedCount: 0,
        exclusionReasons: {}
      },
      {
        name: 'Engine-Qualified Sides',
        count: engineQualified.length,
        excludedCount: pricedOffers.length - engineQualified.length,
        exclusionReasons: stage1Exclusions
      },
      {
        name: 'Eligible EDGE',
        count: eligibleEdge.length,
        excludedCount: engineQualified.length - eligibleEdge.length,
        exclusionReasons: stage2Exclusions
      },
      {
        name: 'Focused EDGE (Top 10)',
        count: focusedCount,
        excludedCount: diff,
        exclusionReasons: stage3Exclusions
      },
      {
        name: 'Official Parlay Candidates',
        count: parlayCandidates.length,
        excludedCount: parlayExcluded,
        exclusionReasons: stage4Exclusions
      }
    ];

    return stages;
  }, [plays, focusedEdgePlays]);

  // 2. Disagreements Audit
  const disagreements: DisagreementItem[] = useMemo(() => {
    const list: DisagreementItem[] = [];
    for (const p of plays) {
      const engineTag = p.engineTag || 'UNKNOWN';
      const isQualified = p.isEngineQualified ?? (engineTag === 'STAB' || engineTag === 'FADE');
      const isEdge = Boolean(p.isEdge);
      const isSafe = Boolean(p.isSafe);
      const pickerBucket = isEdge ? 'EDGE' : (isSafe ? 'SAFE' : 'AVOID');

      // Disagreement case A: Engine STAB or FADE, but Picker classified as AVOID
      if (isQualified && pickerBucket === 'AVOID') {
        list.push({
          id: String(p.id),
          player: p.player,
          market: p.marketLabel || p.market,
          side: p.side,
          line: p.line,
          odds: p.odds,
          engineTag,
          engineReason: p.engineReason || 'Engine qualified',
          pickerBucket,
          disagreementReason: (p as any).gateReason || (p as any)._gateReason || 'Failed picker gate (form, juice, or threshold)'
        });
      }

      // Disagreement case B: Engine PASS, but Model Prob >= 60% (diagnostic model lean)
      if (engineTag === 'PASS' && (p.prob ?? 0) >= 0.60) {
        list.push({
          id: String(p.id),
          player: p.player,
          market: p.marketLabel || p.market,
          side: p.side,
          line: p.line,
          odds: p.odds,
          engineTag,
          engineReason: p.engineReason || 'Engine PASS',
          pickerBucket,
          disagreementReason: `Model ${( (p.prob ?? 0) * 100).toFixed(1)}% lean preserved as research row; not actionable`
        });
      }
    }
    return list;
  }, [plays]);

  // 3. Calibration Comparison: Model vs 2-sided De-vigged BET99 Probabilities
  const calibrationSlices: CalibrationSlice[] = useMemo(() => {
    // Collect rows with known settled actuals from cardRows and plays
    const slices: Record<string, {
      market: string;
      side: string;
      models: number[];
      books: number[];
      actuals: number[];
      slates: Set<string>;
    }> = {};

    const markets = ['shots', 'points'];
    const sides = ['OVER', 'UNDER'];

    for (const m of markets) {
      for (const s of sides) {
        slices[`${m}:${s}`] = {
          market: m === 'shots' ? 'Shots on Goal' : 'Points',
          side: s,
          models: [],
          books: [],
          actuals: [],
          slates: new Set<string>()
        };
      }
    }

    // Include settled cardRows
    for (const r of cardRows) {
      if (r.result === 'PUSH' || r.result === 'VOID' || r.result == null || r.actual == null) continue;
      const rAny = r as any;
      const m = normalizeMarketKey(r.market);
      const s = String(rAny.side || r.lean || 'OVER').toUpperCase();
      const key = `${m}:${s}`;
      const bucket = slices[key];
      if (!bucket) continue;

      const pModel = rAny.prob ?? (s === 'OVER' ? rAny.pOver : rAny.pUnder) ?? 0.5;
      const y = r.result === 'HIT' ? 1 : 0;
      bucket.models.push(pModel);
      bucket.actuals.push(y);
      if (r.date) bucket.slates.add(r.date);

      // De-vig BET99 2-sided market if over and under odds are present
      if (rAny.overOdds != null && rAny.underOdds != null) {
        const dv = priceMarket(rAny.overOdds, rAny.underOdds);
        if (dv?.twoWay) {
          const pBook = s === 'OVER' ? dv.fairOver : dv.fairUnder;
          bucket.books.push(pBook);
        }
      }
    }

    // Include settled plays in current slate
    for (const p of plays) {
      const res = (p as any).result;
      if (res !== 'HIT' && res !== 'MISS') continue;
      const m = normalizeMarketKey(p.market);
      const s = String(p.side || 'OVER').toUpperCase();
      const key = `${m}:${s}`;
      const bucket = slices[key];
      if (!bucket) continue;

      const pModel = p.prob ?? 0.5;
      const y = res === 'HIT' ? 1 : 0;
      bucket.models.push(pModel);
      bucket.actuals.push(y);
      if (date) bucket.slates.add(date);

      const over = p.overOdds ?? (p as any).bothOdds?.overOdds;
      const under = p.underOdds ?? (p as any).bothOdds?.underOdds;
      if (over != null && under != null) {
        const dv = priceMarket(over, under);
        if (dv?.twoWay) {
          const pBook = s === 'OVER' ? dv.fairOver : dv.fairUnder;
          bucket.books.push(pBook);
        }
      }
    }

    return Object.values(slices).map(sl => {
      const n = sl.models.length;
      if (n === 0) {
        return {
          market: sl.market,
          side: sl.side,
          count: 0,
          distinctSlates: sl.slates.size,
          forecastAvg: 0,
          bookAvg: null,
          actualHitRate: null,
          brierModel: null,
          brierBook: null
        };
      }

      const forecastAvg = sl.models.reduce((a, b) => a + b, 0) / n;
      const actualHitRate = sl.actuals.reduce((a, b) => a + b, 0) / n;
      const brierModel = sl.models.reduce((sum, p, i) => sum + (p - sl.actuals[i]) ** 2, 0) / n;

      let bookAvg: number | null = null;
      let brierBook: number | null = null;
      if (sl.books.length > 0) {
        bookAvg = sl.books.reduce((a, b) => a + b, 0) / sl.books.length;
        brierBook = sl.books.reduce((sum, p, i) => sum + (p - sl.actuals[i]) ** 2, 0) / sl.books.length;
      }

      return {
        market: sl.market,
        side: sl.side,
        count: n,
        distinctSlates: Math.max(1, sl.slates.size),
        forecastAvg,
        bookAvg,
        actualHitRate,
        brierModel,
        brierBook
      };
    });
  }, [cardRows, plays, date]);

  return (
    <div className="bg-[#0b0f14] border border-[#222d3e] rounded-xl overflow-hidden font-mono text-xs">
      <button
        onClick={() => setIsOpen(v => !v)}
        className="w-full flex items-center justify-between px-3 py-2 bg-[#121824] hover:bg-[#182232] text-slate-300 transition cursor-pointer"
      >
        <div className="flex items-center gap-2">
          <Filter className="w-3.5 h-3.5 text-cyan-400" />
          <span className="font-bold text-white uppercase tracking-wider text-[11px]">
            Slate Diagnostic Funnel &amp; Calibration Audit
          </span>
          {funnelData[0] && (
            <span className="px-2 py-0.5 rounded-full bg-cyan-950/60 text-cyan-300 border border-cyan-800/50 text-[10px]">
              {funnelData[0].count} priced &rarr; {funnelData[2].count} eligible EDGE &rarr; {funnelData[3].count} focused
            </span>
          )}
          {disagreements.length > 0 && (
            <span className="px-1.5 py-0.2 rounded bg-amber-950/80 text-amber-300 border border-amber-700/60 text-[10px]">
              {disagreements.length} flagged
            </span>
          )}
        </div>
        <div className="flex items-center gap-1 text-[#8b97ac] text-[11px]">
          <span>{isOpen ? 'Collapse' : 'Expand Funnel'}</span>
          {isOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </div>
      </button>

      {isOpen && (
        <div className="p-3 space-y-3 bg-[#0d131d]">
          {/* Sub-tab Navigation */}
          <div className="flex items-center gap-1 border-b border-[#222d3e] pb-2">
            <button
              onClick={() => setActiveTab('funnel')}
              className={`px-3 py-1 rounded-lg text-xs font-semibold cursor-pointer ${
                activeTab === 'funnel' ? 'bg-cyan-500 text-slate-950' : 'text-[#8b97ac] hover:text-white'
              }`}
            >
              Exclusion Funnel
            </button>
            <button
              onClick={() => setActiveTab('disagreements')}
              className={`px-3 py-1 rounded-lg text-xs font-semibold cursor-pointer flex items-center gap-1 ${
                activeTab === 'disagreements' ? 'bg-cyan-500 text-slate-950' : 'text-[#8b97ac] hover:text-white'
              }`}
            >
              Engine vs Picker Flags ({disagreements.length})
            </button>
            <button
              onClick={() => setActiveTab('calibration')}
              className={`px-3 py-1 rounded-lg text-xs font-semibold cursor-pointer flex items-center gap-1 ${
                activeTab === 'calibration' ? 'bg-cyan-500 text-slate-950' : 'text-[#8b97ac] hover:text-white'
              }`}
            >
              <BarChart3 className="w-3 h-3" /> BET99 Calibration
            </button>
          </div>

          {/* TAB 1: Funnel View */}
          {activeTab === 'funnel' && (
            <div className="space-y-2">
              <div className="grid grid-cols-1 md:grid-cols-5 gap-2">
                {funnelData.map((stage, i) => (
                  <div key={stage.name} className="bg-[#121927] border border-[#222d3e] rounded-xl p-2.5 space-y-1">
                    <div className="flex items-center justify-between text-[10px] text-[#8b97ac] uppercase">
                      <span>Step {i + 1}</span>
                      {stage.excludedCount > 0 && (
                        <span className="text-amber-400 font-bold">-{stage.excludedCount}</span>
                      )}
                    </div>
                    <div className="text-sm font-bold text-white">{stage.name}</div>
                    <div className="text-lg font-bold text-cyan-300">{stage.count}</div>
                    {Object.keys(stage.exclusionReasons).length > 0 && (
                      <div className="pt-1.5 border-t border-[#1c2637] space-y-0.5 text-[10px] text-[#8b97ac]">
                        <div className="font-semibold text-slate-400">Exclusions:</div>
                        {Object.entries(stage.exclusionReasons).map(([r, c]) => (
                          <div key={r} className="flex items-center justify-between gap-1 text-[9px]">
                            <span className="truncate" title={r}>{r}</span>
                            <span className="font-bold text-amber-400">-{c}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* TAB 2: Disagreements View */}
          {activeTab === 'disagreements' && (
            <div className="space-y-2">
              {disagreements.length === 0 ? (
                <div className="p-4 text-center text-[#556277] bg-[#121927] rounded-xl border border-[#222d3e]">
                  No engine vs picker gate disagreements. Decisions are aligned across board and card.
                </div>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-[#222d3e]">
                  <table className="w-full text-left text-[11px]">
                    <thead className="bg-[#121927] text-[#8b97ac] uppercase text-[9px] border-b border-[#222d3e]">
                      <tr>
                        <th className="p-2">Player &amp; Market</th>
                        <th className="p-2">Engine Tag</th>
                        <th className="p-2">Picker Bucket</th>
                        <th className="p-2">Disagreement Reason</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#1c2637] bg-[#0b0f14]">
                      {disagreements.map(d => (
                        <tr key={d.id} className="hover:bg-[#121927]/60">
                          <td className="p-2 font-bold text-white">
                            {d.player} <span className="text-cyan-400 font-normal">({d.market} {d.side} {d.line})</span>
                          </td>
                          <td className="p-2">
                            <span className={`px-1.5 py-0.5 rounded font-bold text-[10px] ${
                              d.engineTag === 'STAB' ? 'bg-emerald-950 text-emerald-300 border border-emerald-700'
                              : d.engineTag === 'FADE' ? 'bg-purple-950 text-purple-300 border border-purple-700'
                              : 'bg-[#182232] text-slate-400 border border-[#222d3e]'
                            }`}>
                              {d.engineTag}
                            </span>
                          </td>
                          <td className="p-2">
                            <span className={`px-1.5 py-0.5 rounded font-bold text-[10px] ${
                              d.pickerBucket === 'EDGE' ? 'bg-emerald-950 text-emerald-300 border border-emerald-700'
                              : d.pickerBucket === 'SAFE' ? 'bg-blue-950 text-blue-300 border border-blue-700'
                              : 'bg-red-950/80 text-red-300 border border-red-700/60'
                            }`}>
                              {d.pickerBucket}
                            </span>
                          </td>
                          <td className="p-2 text-slate-300">{d.disagreementReason}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* TAB 3: Calibration View */}
          {activeTab === 'calibration' && (
            <div className="space-y-2">
              <div className="text-[10px] text-[#8b97ac]">
                Comparing Model probability vs two-sided de-vigged BET99 prices on evaluated offers. Brier score closer to 0 indicates superior probability calibration.
              </div>
              <div className="overflow-x-auto rounded-xl border border-[#222d3e]">
                <table className="w-full text-left text-[11px]">
                  <thead className="bg-[#121927] text-[#8b97ac] uppercase text-[9px] border-b border-[#222d3e]">
                    <tr>
                      <th className="p-2">Market &amp; Side</th>
                      <th className="p-2 text-right">Decisions (N)</th>
                      <th className="p-2 text-right">Distinct Slates</th>
                      <th className="p-2 text-right">Model Forecast</th>
                      <th className="p-2 text-right">BET99 De-Vigged</th>
                      <th className="p-2 text-right">Actual Hit Rate</th>
                      <th className="p-2 text-right">Model Brier</th>
                      <th className="p-2 text-right">Book Brier</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1c2637] bg-[#0b0f14]">
                    {calibrationSlices.map(s => (
                      <tr key={`${s.market}_${s.side}`} className="hover:bg-[#121927]/60">
                        <td className="p-2 font-bold text-white">
                          {s.market} <span className={s.side === 'OVER' ? 'text-emerald-400' : 'text-purple-400'}>{s.side}</span>
                        </td>
                        <td className="p-2 text-right text-slate-300">{s.count}</td>
                        <td className="p-2 text-right text-slate-300">{s.distinctSlates}</td>
                        <td className="p-2 text-right text-cyan-300 font-bold">
                          {(s.forecastAvg * 100).toFixed(1)}%
                        </td>
                        <td className="p-2 text-right text-slate-300">
                          {s.bookAvg !== null ? `${(s.bookAvg * 100).toFixed(1)}%` : '—'}
                        </td>
                        <td className="p-2 text-right font-bold text-white">
                          {s.actualHitRate !== null ? `${(s.actualHitRate * 100).toFixed(1)}%` : '—'}
                        </td>
                        <td className="p-2 text-right font-bold text-emerald-400">
                          {s.brierModel !== null ? s.brierModel.toFixed(3) : '—'}
                        </td>
                        <td className="p-2 text-right text-slate-400">
                          {s.brierBook !== null ? s.brierBook.toFixed(3) : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
