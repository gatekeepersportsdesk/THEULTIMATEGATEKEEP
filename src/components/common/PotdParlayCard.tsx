import {provenance} from '../../lib/nhl_evidence';
import { getTodayIsoDate } from '../../lib/dates';
import { americanToDecimal } from '../../lib/odds';
import React, { useState, useEffect, useMemo } from 'react';
import { Layers, Sparkles, Plus, TrendingUp, ShieldCheck, ArrowRight, Check, HelpCircle, Lock, AlertCircle, Info } from 'lucide-react';
import {
  OfficialPotdParlay,
  ParlayPoolOption,
  ParlayGameOption,
  loadPotdParlayPrefs,
  savePotdParlayPrefs,
  buildOfficialParlayOfTheDay,
  RawPlayCandidate,
  LockedPaperParlay,
  LockedPaperParlayLeg,
  calculate5050MarketCushion,
  validatePreLockTicket,
  saveLockedPaperParlay,
  getLastGeneratedPreview, saveLastGeneratedPreview,
  fingerprintTicketLegs,
  getLockedPaperParlays
} from '../../lib/potd_parlay';
import { PersonalBet, PersonalBetLeg, createParlayBet } from '../../lib/personal_bets';
import { PSport } from '../../lib/parlay_core';
import { fmtAmerican } from '../../lib/odds';
import { formatLockTimeWithZone } from '../../lib/picker_contracts';
import { LockedPaperParlaysSection } from './LockedPaperParlaysSection';

interface PotdParlayCardProps {
  visible:boolean;
  boardView:'mixed'|'edge'|'safe'|'focused';
  marketFilter:string;
  markLegs:(ids:string[])=>void;
  edgePlays: RawPlayCandidate[];
  safePlays: RawPlayCandidate[];
  sport?: PSport;
  date?: string;
  onLogBet?: (draft: Partial<PersonalBet>) => void;
}

export const PotdParlayCard: React.FC<PotdParlayCardProps> = ({
  edgePlays,boardView,marketFilter,markLegs,visible,
  safePlays,
  sport = 'nhl',
  date,
  onLogBet
}) => {
  const activeDate = date || getTodayIsoDate();

  // Load saved preferences with first-use defaults (2 legs, mixed pool, cross-game)
  const [localPrefs, setPrefs] = useState(() => loadPotdParlayPrefs());
  const prefs=useMemo(()=>({...localPrefs,poolChoice:boardView==='focused'?'edge' as const:boardView}),[localPrefs,boardView]);
  const [captureError,fail]=useState(false);
  useEffect(()=>{
    const warn=()=>fail(true);
    window.addEventListener('gatekeep_capture_error',warn);
    return ()=>window.removeEventListener('gatekeep_capture_error',warn);
  },[]);
  const [lockToast, setLockToast] = useState<{ message: string; isError?: boolean } | null>(null);

  const past = activeDate < getTodayIsoDate();
  const [quoted, setQuoted] = useState({fp:'',value:'',time:0});
  useEffect(()=>{setLockToast(null);setQuoted({fp:'',value:'',time:0})},[activeDate,prefs]);
  const handleUpdateLegs = (n: number) => {
    const next = { ...prefs, legsCount: n };
    setPrefs(next);
    savePotdParlayPrefs(next);
  };

  const handleUpdateGame = (gameChoice: ParlayGameOption) => {
    const next = { ...prefs, gameChoice };
    setPrefs(next);
    savePotdParlayPrefs(next);
  };

  // Build the official parlay deterministically
  const potdParlay: OfficialPotdParlay | null = useMemo(() => {
    if (past) return null;
    return buildOfficialParlayOfTheDay({
      edgePlays,
      safePlays,
      legsCount: prefs.legsCount,
      poolChoice: prefs.poolChoice,
      gameChoice: prefs.gameChoice,
      sport,
      date: activeDate
    });
  }, [edgePlays, safePlays, prefs.legsCount, prefs.poolChoice, prefs.gameChoice, sport, activeDate, past]);

  useEffect(()=>{
    if (visible && !past && potdParlay?.ticket && !potdParlay.fallbackTo2Leg)
      saveLastGeneratedPreview(sport,activeDate,potdParlay,boardView,marketFilter);
  },[past, sport, activeDate, potdParlay,boardView,marketFilter,visible]);
  const previous = past && marketFilter==='all' && boardView!=='focused' ? getLastGeneratedPreview(sport,activeDate,prefs) : null;
  const activeTicket = potdParlay?.ticket ?? null;
  const legIds=JSON.stringify(activeTicket?.legs.map(l=>String(l.id))??[]);
  useEffect(()=>{markLegs(JSON.parse(legIds))},[legIds,markLegs]);
  const activeJointProb = potdParlay?.jointProb ?? 0;
  const activeFairAmerican = potdParlay?.fairAmerican ?? null;
  const activeExplanation = potdParlay?.ticketExplanation ?? '';
  // Check if active ticket is already locked
  const existingLocks = useMemo(() => getLockedPaperParlays(sport, activeDate), [sport, activeDate, lockToast]);
  const activeFp = useMemo(() => {
    if (!activeTicket) return '';
    return fingerprintTicketLegs(activeTicket.legs.map((l: any) => ({
      playerId: l.playerId,gameId:l.gameId,
      playerName: l.playerName || l.player,
      market: l.market,
      line: l.line,
      side: l.side,
      odds: l.side === 'OVER' ? l.overOdds : l.underOdds
    })));
  }, [activeTicket]);

  const quoteKey=JSON.stringify([activeDate,activeFp,marketFilter,boardView,prefs.legsCount,prefs.poolChoice,prefs.gameChoice,
    activeTicket?.legs.map(l=>[l.gameId,l.playerId,l.market,l.line,l.side,l.overOdds,l.underOdds])]);
  useEffect(()=>{setQuoted({fp:'',value:'',time:0})},[quoteKey]);
  useEffect(()=>{
    if(!quoted.time)return;
    const timer=setTimeout(()=>setQuoted({fp:'',value:'',time:0}),Math.max(0,quoted.time+3600000-Date.now()));
    return ()=>clearTimeout(timer);
  },[quoted.time]);
  const priceText = quoted.fp === quoteKey && Date.now()>=quoted.time && Date.now()-quoted.time<3600000 ? quoted.value : '';
  const bookQuote = /^[+-]?\d+$/.test(priceText) && Math.abs(Number(priceText))>=100 && Number.isSafeInteger(Number(priceText)) ? Number(priceText) : null;
  const isAlreadyLocked = useMemo(() => {
    if (!activeFp) return false;
    return existingLocks.some(t => fingerprintTicketLegs(t.legs) === activeFp && (t.bookAmerican??null)===bookQuote);
  }, [existingLocks, activeFp,bookQuote]);
  const hasPush=!!activeTicket?.legs.some(l=>Number.isInteger(l.line));
  const cross=!!activeTicket&&new Set(activeTicket.legs.map(l=>l.gameId)).size===activeTicket.legs.length;
  const reducedOdds=hasPush&&cross&&activeTicket?Math.max(0,activeTicket.legs.reduce((v,l)=>v*(l.pLean*(1-(l.pPush??0))+(l.pPush??0)),1)-activeJointProb):null;
  const mainEligible=cross&&!hasPush&&bookQuote!=null&&activeJointProb*americanToDecimal(bookQuote)>1;


  const handleLockTicket = (ticketToLock: typeof activeTicket, explanationText: string, legsCountToLock: number) => {
    if (!ticketToLock) return;
    if(bookQuote!==null && (Date.now()<quoted.time||Date.now()-quoted.time>=3600000)){
      setQuoted({fp:'',value:'',time:0});setLockToast({message:'Confirm a current combined price.',isError:true});return;
    }

    // Validate pre-lock conditions: game still pregame, juice <= configured limit, REAL inputs, ACTIVE status
    const validation = validatePreLockTicket(ticketToLock as any, {
      maxJuice: -175, slateDate: activeDate
    });
    if (!validation.valid) {
      setLockToast({ message: validation.error || 'Cannot lock ticket', isError: true });
      setTimeout(() => setLockToast(null), 4000);
      return;
    }

    const legs: LockedPaperParlayLeg[] = ticketToLock.legs.map((l: any, i: number) => {
      const exp = (ticketToLock===activeTicket ? potdParlay?.legExplanations : potdParlay?.alternative2Leg?.legExplanations)?.[i];
      const odds = (l.side === 'OVER' ? l.overOdds : l.underOdds) ?? l.odds ?? null;
      const cushion = calculate5050MarketCushion(l.side, l.pLean ?? l.prob ?? 0.5, l.line, l.overOdds, l.underOdds);
      return {
        id: l.id, startTimeUtc:l.startTimeUtc,
        player: l.playerName || l.player,
        playerName: l.playerName || l.player,
        playerId: l.playerId,
        gameId: l.gameId,
        team: l.team,
        opp: l.opp,
        market: l.market,
        side: l.side,
        line: l.line,
        sportsbook: l.sportsbook || l.book,
        book: l.sportsbook || l.book,
        quoteTime: l.quoteTime,
        odds,
        overOdds: l.overOdds,
        underOdds: l.underOdds,
        prob: l.pLean*(1-(l.pPush??0)),pPush:l.pPush,date:activeDate,
        pLean: l.pLean ?? l.prob ?? 0.5,
        ev: exp?.ev ?? null,
        formStr: exp?.formStr,
        cushionPP: cushion?.cushionPP ?? null,
        cushionFormatted: cushion?.cushionFormatted ?? 'Unavailable',
        reason: exp?.reason,
        inputs: l.inputs,
        availability: l.availability
      };
    });

    const fp = fingerprintTicketLegs(legs);
    const hash = Math.abs(fp.split('').reduce((acc, c) => ((acc << 5) - acc) + c.charCodeAt(0) | 0, 0)).toString(16).slice(0, 6);
    const lockedTicket: LockedPaperParlay = {
      boardView,marketFilter,modelProvenance:provenance(),
      id: `paper_potd_${sport.toLowerCase()}_${activeDate}_${hash}_${ticketToLock===activeTicket?bookQuote??"paper":"alt"}`,
      sport: sport.toLowerCase(),
      date: activeDate,
      lockedAtUtc: new Date().toISOString(),
      lockedAtMs: Date.now(),
      lockedAtFormatted: formatLockTimeWithZone(Date.now()),
      isExplicitlyLocked: true,
      legsCount: legs.length,
      role: ticketToLock !== activeTicket ? 'alternative' : !mainEligible ? 'research' : potdParlay?.fallbackTo2Leg || legs.length!==2 ? 'alternative' : 'main',
      bookAmerican: ticketToLock === activeTicket ? bookQuote ?? undefined : undefined,
      correlated: ticketToLock.correlated,
      poolChoice: prefs.poolChoice,
      gameChoice: prefs.gameChoice,
      jointProb: (ticketToLock as any).jointP ?? (ticketToLock as any).jointProb ?? 0,
      fairAmerican: (ticketToLock as any).fairAmerican ?? null,
      ticketExplanation: explanationText,
      legs
    };

    const res = saveLockedPaperParlay(lockedTicket);
    const legSummary = legs.map(l => `${l.player} ${l.side} ${l.line}`).join(', ');
    if (!res.success) { setLockToast({message:res.error || 'Could not save ticket',isError:true});return; }
    if (res.isDuplicate) {
      setLockToast({
        message: `Reused existing lock #${res.ticket.id.slice(-6).toUpperCase()} (${legs.length} legs): ${legSummary}`,
        isError: false
      });
    } else {
      setLockToast({
        message: `Locked paper ticket #${lockedTicket.id.slice(-6).toUpperCase()} (${legs.length} legs): ${legSummary} · ${((lockedTicket.jointProb) * 100).toFixed(1)}% joint prob`,
        isError: false
      });
    }
    setTimeout(() => setLockToast(null), 4000);
  };

  const handlePlaceParlay = (parlayTicket: typeof activeTicket) => {
    if (!onLogBet || !parlayTicket) return;
    const check=validatePreLockTicket(parlayTicket,{slateDate:activeDate,maxJuice:-175});
    if(!check.valid){setLockToast({message:check.error||'Refresh this slate',isError:true});return}

    const legs: PersonalBetLeg[] = parlayTicket.legs.map((l: any) => ({
      sport: l.sport || sport,
      player: l.playerName || l.player, gameId:l.gameId,playerId:l.playerId,
      team: l.team,
      opp: l.opp,
      market: l.market,
      side: l.side,
      line: l.line,
      odds: (l.side === 'OVER' ? l.overOdds : l.underOdds) ?? l.odds ?? undefined
    }));

    const combinedOdds = parlayTicket===activeTicket && bookQuote != null && Date.now()>=quoted.time && Date.now()-quoted.time<3600000 ? bookQuote :
      Number(window.prompt('Enter the actual BET99 combined American odds (e.g. +220)'));
    if (!Number.isSafeInteger(combinedOdds) || Math.abs(combinedOdds)<100) return;
    const parlayDraft = createParlayBet({
      legs,
      combinedOdds,
      stake: 0.25,
      stakeCents: 25,
      sport,
      date: activeDate,
      source: 'potd_parlay'
    });

    onLogBet(parlayDraft);
  };

  return (
    <div className="bg-[#0e1624] border border-cyan-500/40 rounded-2xl p-4 shadow-xl space-y-3 font-mono">
      {/* Toast Notification */}
      {lockToast && (
        <div
          role="status"
          className={`p-2.5 rounded-xl border text-xs font-mono flex items-center justify-between gap-2 shadow-lg animate-fadeIn ${
            lockToast.isError
              ? 'bg-rose-950/90 border-rose-500 text-rose-200'
              : 'bg-emerald-950/90 border-emerald-500 text-emerald-200'
          }`}
        >
          <div className="flex items-center gap-2">
            {lockToast.isError ? <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" /> : <Check className="w-4 h-4 text-emerald-400 shrink-0" />}
            <span>{lockToast.message}</span>
          </div>
          <button onClick={() => setLockToast(null)} className="text-slate-400 hover:text-white cursor-pointer">
            &times;
          </button>
        </div>
      )}

      {captureError&&<p role="alert" className="text-amber-300">Could not save the preview or first suggestion. Check browser storage.</p>}
      {/* Header and Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#222d3e] pb-3">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-xl bg-cyan-500/10 border border-cyan-500/30 flex items-center justify-center text-cyan-400">
            <Sparkles className="w-4 h-4 fill-current" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-bold text-white uppercase tracking-wider font-display">
                {past ? 'Parlay history' : 'Parlay selector'} · {activeDate}
              </h3>
              <span className="text-[10px] px-2 py-0.5 rounded bg-cyan-950 text-cyan-300 border border-cyan-800 font-bold">
                {past ? 'Read only' : 'Live model · separate from Trial v1.1'}
              </span>
            </div>
            <p className="text-[11px] text-[#8b97ac] mt-0.5">
              {past ? 'Saved history · preview filters apply to archived previews only' : 'Cross-game uses the best eligible leg per game. Same-game and Any Game search up to 30 legs.'}
            </p>
          </div>
        </div>

        {/* Configuration Controls */}
        <div className="flex items-center gap-2 flex-wrap">
          {/* Leg Count selector */}
          <div className="flex items-center gap-1 bg-[#0b0f14] p-1 rounded-xl border border-[#222d3e] text-xs">
            {[2, 3, 4, 5].map(n => (
              <button
                key={n}
                onClick={() => handleUpdateLegs(n)}
                className={`px-2.5 py-1 rounded-lg font-bold transition cursor-pointer ${
                  prefs.legsCount === n
                    ? 'bg-cyan-500 text-slate-950 shadow-sm'
                    : 'text-[#8b97ac] hover:text-white'
                }`}
              >
                {n} Legs
              </button>
            ))}
          </div>

          {/* Game Separation Selector */}
          <div className="flex items-center gap-1 bg-[#0b0f14] p-1 rounded-xl border border-[#222d3e] text-xs">
            <button
              onClick={() => handleUpdateGame('cross')}
              className={`px-2 py-1 rounded-lg transition cursor-pointer ${
                prefs.gameChoice === 'cross'
                  ? 'bg-sky-500 text-slate-950 font-bold'
                  : 'text-[#8b97ac] hover:text-white'
              }`}
            >
              Cross-Game
            </button>
            <button
              onClick={() => handleUpdateGame('sgp')}
              className={`px-2 py-1 rounded-lg transition cursor-pointer ${
                prefs.gameChoice === 'sgp'
                  ? 'bg-amber-500 text-slate-950 font-bold'
                  : 'text-[#8b97ac] hover:text-white'
              }`}
              title="Correlated same-game parlay (SGP) priced through Gaussian copula"
            >
              Same-Game
            </button>
            <button
              onClick={() => handleUpdateGame('any')}
              className={`px-2 py-1 rounded-lg transition cursor-pointer ${
                prefs.gameChoice === 'any'
                  ? 'bg-purple-500 text-slate-950 font-bold'
                  : 'text-[#8b97ac] hover:text-white'
              }`}
            >
              Any Game
            </button>
          </div>
        </div>
      </div>

      {/* Main Ticket Card or Empty State */}
      {past ? <div className="text-sm text-slate-300">
        {previous ? <><strong>Saved pregame preview · {previous.lockedAtFormatted} · {previous.legs.length} legs</strong>
          {previous.legs.map(l=><p key={l.id}>{l.player} · {l.team} vs {l.opp} · {l.market} {l.side} {l.line} · {l.odds}</p>)}</>
          : 'No saved preview for this date and combination. Any locked tickets appear below.'}
      </div> : !activeTicket ? (
        <div className="bg-[#121824] rounded-xl border border-[#222d3e] p-6 text-center space-y-2">
          <div className="flex items-center justify-center gap-2 text-amber-400">
            <Info className="w-5 h-5" />
            <span className="font-bold text-sm">
              {potdParlay?.ticketExplanation ? 'Ticket Cannot Be Formed' : 'No qualifying parlay candidates available'}
            </span>
          </div>
          <p className="text-xs text-[#8b97ac] max-w-md mx-auto">
            {potdParlay?.ticketExplanation || `A ${prefs.legsCount}-leg ${prefs.gameChoice === 'cross' ? 'cross-game' : prefs.gameChoice} parlay from the ${prefs.poolChoice.toUpperCase()} pool requires at least ${prefs.legsCount} positive-EV singles with verified form logs.`}
          </p>
          <p className="text-[11px] text-[#556277]">
            Any previously locked paper parlays remain safely preserved below.
          </p>
        </div>
      ) : (
        <div className="bg-[#121824] rounded-xl border border-[#222d3e] p-3.5 space-y-3">
          {/* Fallback & Preview Notice Banners */}
          {potdParlay?.fallbackTo2Leg && (
            <div className="bg-amber-950/40 border border-amber-500/40 rounded-xl px-3 py-1.5 text-xs text-amber-300 flex items-center gap-2">
              <span className="font-bold">2-Leg Fallback:</span>
              <span>Requested {prefs.legsCount}-leg parlay could not be formed. Showing best eligible 2-leg alternative.</span>
            </div>
          )}

          <div className="text-xs text-slate-300 flex flex-wrap items-center gap-3">
            <span>{activeTicket.correlated ? 'Simulated teammate dependence · other effects unmeasured' : 'Independence estimate · unmeasured dependencies excluded'}</span>
            <span className={mainEligible?'text-emerald-300':'text-amber-300'}>{mainEligible?'Positive estimated ticket EV':!cross?'Research only · shared game effects remain unverified':hasPush?'Research only · reduced-ticket payout requires book rules':bookQuote==null?'Research only · enter the combined quote to evaluate':'Research only · ticket EV is not positive'}</span>
            {reducedOdds!=null&&<span>Push with no losses (including all pushes) {(100*reducedOdds).toFixed(1)}% · at least one loss {(100*(1-activeJointProb-reducedOdds)).toFixed(1)}%</span>}
            <label>BET99 combined odds <input className="w-24 px-2 py-1 rounded bg-slate-800 text-white" value={priceText}
              placeholder="+220" onChange={e=>setQuoted({fp:quoteKey,value:e.target.value.trim(),time:Date.now()})}/></label>
            {bookQuote!==null && <span>Return on $0.25 if all win ${(.25*americanToDecimal(bookQuote)).toFixed(2)}
              {activeTicket.legs.some(l=>Number.isInteger(l.line)) ? ' · push-adjusted ticket EV unavailable' :
                ' · Estimated EV '+((activeJointProb*americanToDecimal(bookQuote)-1)*100).toFixed(1)+'%'}</span>}
          </div>
          {/* Pricing Summary & Actions */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="bg-[#0b0f14] border border-[#222d3e] rounded-xl px-3 py-1.5 text-center">
                <span className="text-[10px] text-[#8b97ac] uppercase block">Joint Hit Prob</span>
                <span className="text-base font-bold text-emerald-400">
                  {(activeJointProb * 100).toFixed(1)}%
                </span>
              </div>
              <div className="bg-[#0b0f14] border border-[#222d3e] rounded-xl px-3 py-1.5 text-center">
                <span className="text-[10px] text-[#8b97ac] uppercase block">Fair Price</span>
                <span className="text-base font-bold text-white">
                  {activeFairAmerican !== null ? fmtAmerican(activeFairAmerican) : '—'}
                </span>
              </div>
              <div className="text-xs text-[#8b97ac] max-w-sm">
                <span className="text-cyan-300 font-semibold">{activeExplanation}</span>
              </div>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              {/* Action Button: Lock Paper Ticket */}
              <button
                onClick={() => handleLockTicket(activeTicket, activeExplanation, prefs.legsCount)}
                className={`px-3.5 py-2 font-bold uppercase tracking-wider text-xs rounded-xl flex items-center gap-1.5 transition cursor-pointer shadow-sm ${
                  isAlreadyLocked
                    ? 'bg-cyan-950 text-cyan-300 border border-cyan-500/70 hover:bg-cyan-900'
                    : 'bg-[#182232] hover:bg-[#223048] text-cyan-300 border border-cyan-500/50'
                }`}
                title="Lock an immutable paper record of this ticket with its exact legs, prices, and timestamp"
              >
                <Lock className="w-4 h-4 text-cyan-400" />
                <span>{isAlreadyLocked ? 'Paper Ticket Locked' : mainEligible?(activeTicket.legs.length===2?'Lock paper ticket':'Lock alternative ticket'):'Lock research ticket'}</span>
              </button>

              {/* Action Button: Log to My Bets */}
              {onLogBet && (
                <button
                  onClick={() => handlePlaceParlay(activeTicket)}
                  className="px-4 py-2 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold uppercase tracking-wider text-xs rounded-xl flex items-center gap-1.5 shadow-sm transition cursor-pointer"
                  title="Open bet slip to log this ticket as a real cash wager in My Bets"
                >
                  <Plus className="w-4 h-4 stroke-[3]" />
                  <span>+ Record placed bet</span>
                </button>
              )}
            </div>
          </div>

          {/* Legs Table */}
          <div className="divide-y divide-[#222d3e]/60 pt-1">
            {activeTicket.legs.map((leg: any, idx: number) => {
              const name = leg.playerName || leg.player;
              const pick=[...edgePlays,...safePlays].find(p=>String(p.id)===String(leg.id));
              const odds = (leg.side === 'OVER' ? leg.overOdds : leg.underOdds) ?? leg.odds;
              const exp = potdParlay?.legExplanations[idx];
              const cushion = calculate5050MarketCushion(leg.side, leg.pLean ?? leg.prob ?? 0.5, leg.line, leg.overOdds, leg.underOdds);
              const cushionStr = cushion ? cushion.cushionFormatted : (leg.cushionFormatted || 'Unavailable');

              return (
                <div key={idx} className="py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-[#182232] text-[#8b97ac] border border-[#222d3e]">
                      LEG {idx + 1}
                    </span>
                    <span className="text-white font-bold truncate">{name}</span>
                    <span className="text-[10px] text-[#8b97ac]">({leg.team} vs {leg.opp})</span>
                    <span className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                      leg.side === 'OVER'
                        ? 'bg-emerald-950 text-emerald-300 border border-emerald-800'
                        : 'bg-orange-950 text-orange-300 border border-orange-800'
                    }`}>
                      {leg.side} {leg.line} {String(leg.market).toUpperCase()}
                    </span>
                    <span className="text-[#8b97ac] font-mono">
                      {odds !== null && odds !== undefined ? fmtAmerican(odds) : '—'}
                    </span>
                    <span className="text-[10px] text-cyan-400">
                      {leg.sportsbook || 'BET99'}
                    </span>
                  </div>

                  <div className="flex items-center gap-2.5 text-[#8b97ac] text-[11px]">
                    <span className="text-cyan-300 font-semibold font-mono">
                      {Math.round(leg.pLean*(1-(leg.pPush??0))*100)}% outright{leg.pPush>0&&<span> · {(leg.pPush*100).toFixed(1)}% push</span>}
                    </span>
                    <span className="text-[#3b4758]">·</span>
                    <span className={`font-mono font-semibold px-1.5 py-0.2 rounded border text-[10px] ${
                      cushionStr !== 'Unavailable' && cushionStr.startsWith('+')
                        ? 'bg-emerald-950/70 text-emerald-300 border-emerald-800/80'
                        : 'bg-[#182232] text-[#8b97ac] border-[#222d3e]'
                    }`} title="50/50 Market Cushion: blended model & no-vig market edge">
                      50/50 cushion: {cushionStr}
                    </span>
                    {exp?.ev !== null && exp?.ev !== undefined && (
                      <span className="text-emerald-400 font-bold font-mono">
                        +{Math.round(exp.ev * 100)}% EV
                      </span>
                    )}

                  </div>
                  {pick&&<div className="w-full text-slate-300 leading-5">
                    <strong className="text-cyan-300">{pick.isEdge?'EDGE':'SAFE'} · </strong>
                    Mean {leg.mu.toFixed(2)} vs line {leg.line} · {exp?.formStr}
                    {odds!=null && <> · Break-even {(100/americanToDecimal(odds)).toFixed(1)}%</>}
                    <p>{pick.engineReason}</p>
                  </div>}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 2-LEG ALTERNATIVE CONTRAST BOX (WHEN 3, 4, OR 5 LEGS REQUESTED) */}
      {potdParlay?.alternative2Leg && (
        <div className="bg-[#121824]/90 border border-amber-500/40 rounded-xl p-3.5 space-y-2">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div className="flex items-center gap-2">
              <span className="text-[10px] uppercase font-bold px-2 py-0.5 rounded bg-amber-950 text-amber-300 border border-amber-800">
                2-Leg Contrast Alternative
              </span>
              <span className="text-xs font-bold text-white">
                Best Eligible 2-Leg Ticket: {(potdParlay.alternative2Leg.jointProb * 100).toFixed(1)}% Joint Hit Prob
              </span>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xs font-bold text-amber-300">
                +{potdParlay.alternative2Leg.diffPp.toFixed(1)}pp higher win probability
              </span>
              <button
                onClick={() => handleUpdateLegs(2)}
                className="px-2.5 py-1 text-[11px] bg-[#182232] hover:bg-[#202d42] text-cyan-300 border border-[#222d3e] rounded-lg transition cursor-pointer"
              >
                Switch to 2 Legs
              </button>
              <button
                onClick={() => handleLockTicket(
                  potdParlay.alternative2Leg!.ticket,
                  potdParlay.alternative2Leg!.explanation,
                  2
                )}
                className="px-2.5 py-1 text-[11px] bg-[#182232] hover:bg-[#202d42] text-cyan-300 border border-cyan-500/40 rounded-lg transition cursor-pointer flex items-center gap-1"
                title="Lock this 2-leg alternative ticket"
              >
                <Lock className="w-3 h-3 text-cyan-400" />
                <span>Lock 2-Leg</span>
              </button>
              {onLogBet && (
                <button
                  onClick={() => handlePlaceParlay(potdParlay.alternative2Leg!.ticket)}
                  className="px-2.5 py-1 text-[11px] bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold rounded-lg transition cursor-pointer flex items-center gap-1"
                >
                  <Plus className="w-3 h-3 stroke-[3]" />
                  <span>Log 2-Leg</span>
                </button>
              )}
            </div>
          </div>

          <p className="text-[11px] text-[#8b97ac]">
            Comparing higher-leg parlays against the optimal 2-leg ticket protects bankrolls against compounding tail risk:
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 text-xs text-[#cbd5e1]">
            {potdParlay.alternative2Leg.legExplanations.map((leg, i) => (
              <div key={i} className="bg-[#0b0f14] p-2 rounded-lg border border-[#222d3e] flex items-center justify-between">
                <span>
                  <b className="text-white">{leg.player}</b> {leg.side} {leg.line} {leg.market}
                </span>
                <span className="text-emerald-400 font-semibold font-mono">
                  {Math.round(leg.prob * 100)}% ({leg.odds != null ? fmtAmerican(leg.odds) : '—'})
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Saved Locked Paper Parlays Section */}
      <LockedPaperParlaysSection key={activeDate}
        sport={sport}
        date={activeDate}
        onLogBet={past ? undefined : onLogBet}
      />
    </div>
  );
};
