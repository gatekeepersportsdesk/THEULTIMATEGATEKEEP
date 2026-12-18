import { fetchNhlBoxes, type NhlBoxResult } from '../../lib/nhl_data';
import { recordedPaper } from '../../lib/nhl_paper_result';
import React, { useState, useEffect } from 'react';
import { Lock, Copy, Check, Plus, Layers, AlertCircle, Sparkles } from 'lucide-react';
import { LockedPaperParlay, getLockedPaperParlays } from '../../lib/potd_parlay';
import { fmtAmerican } from '../../lib/odds';
import { PersonalBet, PersonalBetLeg, createParlayBet } from '../../lib/personal_bets';

interface LockedPaperParlaysSectionProps {
  sport?: string;
  date?: string;
  onLogBet?: (draft: Partial<PersonalBet>) => void;
  className?: string;
}

export const LockedPaperParlaysSection: React.FC<LockedPaperParlaysSectionProps> = ({
  sport = 'nhl',
  date = 'all',
  onLogBet,
  className = ''
}) => {
  const [lockedList, setLockedList] = useState<LockedPaperParlay[]>(() => getLockedPaperParlays(sport, date));
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    setLockedList(getLockedPaperParlays(sport, date));
  }, [sport, date]);

  const [boxes,setBoxes]=useState<Record<string,NhlBoxResult>>({});
  useEffect(()=>{lockedList.forEach(t=>recordedPaper(t,boxes,true))},[lockedList,boxes]);
  useEffect(()=>{
    if(sport!=='nhl') return;
    const ids=[...new Set(lockedList.flatMap(t=>t.legs.map(l=>String(l.gameId))).filter(id=>/^\d{10}$/.test(id)).map(Number))];
    if(!ids.length) return;
    let alive=true;
    const refresh=async()=>{
      const results=await fetchNhlBoxes(ids);
      if(alive && results) setBoxes(results);
    };
    void refresh();
    const timer=window.setInterval(refresh,300000);
    return ()=>{alive=false; clearInterval(timer)};
  },[lockedList,sport]);

  // Sync on window custom event
  useEffect(() => {
    const handleUpdate = () => {
      setLockedList(getLockedPaperParlays(sport, date));
    };
    window.addEventListener('gatekeep_paper_parlay_locked', handleUpdate);
    return () => window.removeEventListener('gatekeep_paper_parlay_locked', handleUpdate);
  }, [sport, date]);

  const handleCopyTicket = (ticket: LockedPaperParlay) => {
    const lines = [
      `Gatekeep — Locked Paper Parlay #${ticket.id.slice(-6)} (${sport.toUpperCase()})`,
      `Date: ${ticket.date} | Locked at: ${ticket.lockedAtFormatted}`,
      `Joint Hit Prob: ${(ticket.jointProb * 100).toFixed(1)}% | Fair Odds: ${ticket.fairAmerican != null ? fmtAmerican(ticket.fairAmerican) : '—'}`,
      `Configuration: ${ticket.legsCount} Legs · ${ticket.poolChoice.toUpperCase()} pool · ${ticket.gameChoice.toUpperCase()}`,
      `Legs:`
    ];

    ticket.legs.forEach((leg, i) => {
      const oddsStr = leg.odds != null ? fmtAmerican(leg.odds) : '—';
      const cushionStr = leg.cushionFormatted ? ` | 50/50 cushion: ${leg.cushionFormatted}` : '';
      lines.push(
        `  ${i + 1}. ${leg.player} (${leg.team} vs ${leg.opp}) — ${leg.side} ${leg.line} ${leg.market.toUpperCase()} @ ${oddsStr} (${leg.sportsbook || 'Unknown book'}) | ${(leg.prob * 100).toFixed(1)}% prob${cushionStr}`
      );
    });

    navigator.clipboard.writeText(lines.join('\n'));
    setCopiedId(ticket.id);
    setTimeout(() => setCopiedId(null), 2500);
  };

  const handleLogToMyBets = (ticket: LockedPaperParlay) => {
    if (!onLogBet) return;
    const legs: PersonalBetLeg[] = ticket.legs.map(l => ({
      sport: ticket.sport as any,
      player: l.player, gameId:l.gameId,playerId:l.playerId,
      team: l.team,
      opp: l.opp,
      market: l.market,
      side: l.side,
      line: l.line,
      odds: l.odds ?? undefined
    }));

    const combinedOdds = ticket.bookAmerican ?? Number(window.prompt('Enter actual sportsbook combined odds (e.g. +220)'));
    if (!Number.isSafeInteger(combinedOdds) || Math.abs(combinedOdds)<100) return;
    const parlayDraft = createParlayBet({
      legs,
      combinedOdds,
      stake: 0.25,
      stakeCents: 25,
      sport: ticket.sport as any,
      date: ticket.date,
      source: 'potd_parlay'
    });

    onLogBet(parlayDraft);
  };

  if (lockedList.length === 0) {
    return (
      <div className={`bg-[#0d131f] border border-[#222d3e] rounded-xl p-3 font-mono text-xs ${className}`}>
        <div className="flex items-center justify-between text-[#8b97ac]">
          <div className="flex items-center gap-2">
            <Lock className="w-3.5 h-3.5 text-cyan-400" />
            <span className="font-bold text-white uppercase text-[11px]">
              Locked Paper Parlays (0)
            </span>
          </div>
          <span className="text-[10px] text-[#556277]">
            Click &quot;Lock paper ticket&quot; on any qualifying parlay to save an immutable record.
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className={`bg-[#0d131f] border border-cyan-500/40 rounded-xl p-3.5 font-mono text-xs space-y-3 ${className}`}>
      <div className="flex items-center justify-between flex-wrap gap-2 border-b border-[#222d3e] pb-2">
        <div className="flex items-center gap-2">
          <Lock className="w-4 h-4 text-cyan-400" />
          <h4 className="font-bold text-white uppercase tracking-wider text-xs flex items-center gap-1.5">
            <span>Locked Paper Parlays</span>
            <span className="px-2 py-0.5 rounded-full bg-cyan-950 text-cyan-300 border border-cyan-800 text-[10px]">
              {lockedList.length} saved{date && date !== 'all' ? ` for ${date}` : ''}
            </span>
          </h4>
        </div>
        <span className="text-[11px] text-[#8b97ac]">
          Immutable records preserved across navigation, line moves, and grading
        </span>
      </div>

      <div className="space-y-2.5">
        {lockedList.filter(t=>date==='all'||t.date===date).map((t, tIdx) => (
          <div key={`${t.id || 'ticket'}_${tIdx}`} className="bg-[#121927] border border-[#222d3e] rounded-xl p-3 space-y-2">
            {/* Header */}
            <div className="flex items-center justify-between flex-wrap gap-2 text-[11px]">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="px-2 py-0.5 rounded bg-cyan-950 font-bold text-cyan-300 border border-cyan-800 text-[10px]">
                  #{t.id.slice(-6).toUpperCase()}
                </span>
                <span className="text-white font-bold">
                  {t.legsCount}-Leg {t.gameChoice === 'cross' ? 'Cross-Game' : t.gameChoice === 'sgp' ? 'Same-Game' : 'Mixed'} Ticket
                </span>
                <span className="text-[#8b97ac]">
                  {t.role === 'alternative' ? 'Locked alternative' : t.role==='research'?'Research lock':t.role === 'main' ? 'Locked main' : 'Saved ticket'} · {t.date} · {t.legs.length} legs · <strong className="text-cyan-300">{t.lockedAtFormatted}</strong>
                </span>
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => handleCopyTicket(t)}
                  className="px-2 py-1 rounded bg-[#182232] hover:bg-[#202d42] border border-[#222d3e] text-cyan-300 flex items-center gap-1 text-[10px] transition cursor-pointer"
                  title="Copy locked ticket details to clipboard"
                >
                  {copiedId === t.id ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3 text-cyan-400" />}
                  <span>{copiedId === t.id ? 'Copied' : 'Copy Ticket'}</span>
                </button>
                {onLogBet && (
                  <button
                    onClick={() => handleLogToMyBets(t)}
                    className="px-2.5 py-1 rounded bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold flex items-center gap-1 text-[10px] transition cursor-pointer"
                    title="Transfer this locked paper ticket to My Bets to log a confirmed wager"
                  >
                    <Plus className="w-3 h-3 stroke-[3]" />
                    <span>+ Log to My Bets</span>
                  </button>
                )}
              </div>
            </div>

            {/* Pricing metrics */}
            <div className="flex items-center gap-3 bg-[#0a0f16] px-2.5 py-1.5 rounded-lg border border-[#1c2637] text-[11px] flex-wrap">
              <span className="text-[#8b97ac]">
                {t.legs.some(l=>Number.isInteger(l.line)&&l.pPush==null)?'Legacy forecast · push handling unknown':'All legs win'} <strong className="text-emerald-400">{(t.jointProb * 100).toFixed(1)}%</strong>
              </span>
              <span className="text-[#3b4758]">·</span>
              <span className="text-[#8b97ac]">
                Fair Price: <strong className="text-white">{t.fairAmerican != null ? fmtAmerican(t.fairAmerican) : '—'}</strong>
              </span>
              <span className="text-[#3b4758]">·</span>
              <span className="text-[#8b97ac] truncate max-w-md italic">
                {t.ticketExplanation}
              </span>
            </div>

            {sport==='nhl' && <div className="text-xs text-cyan-200">
              Paper result · {recordedPaper(t,boxes).result} · {recordedPaper(t,boxes).legs.join(' / ')}
              {t.bookAmerican!=null && <> · BET99 {fmtAmerican(t.bookAmerican)}</>}
            </div>}
            {/* Legs table */}
            <div className="divide-y divide-[#1c2637] text-xs">
              {t.legs.map((leg, idx) => (
                <div key={idx} className="py-1.5 flex items-center justify-between flex-wrap gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-[10px] text-[#556277] font-bold">L{idx + 1}</span>
                    <span className="font-bold text-white truncate">{leg.player}</span>
                    <span className="text-[10px] text-[#8b97ac]">({leg.team} vs {leg.opp})</span>
                    <span className={`px-1.5 py-0.2 rounded text-[10px] font-bold ${
                      leg.side === 'OVER'
                        ? 'bg-emerald-950 text-emerald-300 border border-emerald-800'
                        : 'bg-orange-950 text-orange-300 border border-orange-800'
                    }`}>
                      {leg.side} {leg.line} {leg.market.toUpperCase()}
                    </span>
                    <span className="text-white font-mono text-[11px]">
                      {leg.odds != null ? fmtAmerican(leg.odds) : '—'}
                    </span>
                    <span className="text-[10px] text-cyan-400">
                      {leg.sportsbook || 'Unknown book'}
                    </span>
                  </div>

                  <div className="flex items-center gap-2.5 text-[11px] text-[#8b97ac] shrink-0">
                    <span className="text-cyan-300 font-semibold font-mono">
                      {(leg.prob * 100).toFixed(1)}% prob
                    </span>
                    <span className="text-[#3b4758]">·</span>
                    <span className={`font-mono font-semibold px-1.5 py-0.2 rounded border text-[10px] ${
                      leg.cushionFormatted && leg.cushionFormatted !== 'Unavailable' && leg.cushionFormatted.startsWith('+')
                        ? 'bg-emerald-950/70 text-emerald-300 border-emerald-800/80'
                        : 'bg-[#182232] text-[#8b97ac] border-[#222d3e]'
                    }`} title="50/50 Market Cushion: blended model & no-vig market edge">
                      50/50 cushion: {leg.cushionFormatted || 'Unavailable'}
                    </span>
                    {leg.formStr && (
                      <span className="text-[#556277] hidden md:inline text-[10px] font-mono">
                        {leg.formStr}
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
