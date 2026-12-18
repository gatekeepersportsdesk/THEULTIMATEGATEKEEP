import { exactCents } from '../../lib/personal_bets';
import { getTodayIsoDate } from '../../lib/dates';
import React, { useState, useEffect } from 'react';
import { X, Check, DollarSign, Layers } from 'lucide-react';
import { PersonalBet, BetSport, BetSide, BetResult, createPersonalBet } from '../../lib/personal_bets';
import { useDisplaySettings } from './DisplaySettingsContext';

interface LogBetModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSave: (bet: PersonalBet) => Promise<boolean>;
  initialBet?: Partial<PersonalBet> | null;
}

const SPORT_MARKETS: Record<BetSport, { id: string; label: string }[]> = {
  nba: [
    { id: 'points', label: 'Points (PTS)' },
    { id: 'rebounds', label: 'Rebounds (REB)' },
    { id: 'assists', label: 'Assists (AST)' },
    { id: 'threes', label: '3-Pointers (3PM)' },
    { id: 'pra', label: 'PTS + REB + AST' },
    { id: 'steals', label: 'Steals (STL)' },
    { id: 'blocks', label: 'Blocks (BLK)' }
  ],
  nhl: [
    { id: 'sog', label: 'Shots on Goal (SOG)' },
    { id: 'points', label: 'Points (PTS)' }
  ],
  nfl: [
    { id: 'receptions', label: 'Receptions (REC)' }
  ],
  mlb: [
    { id: 'hits', label: '0.5+ Hits (HITS)' }
  ]
};

export const LogBetModal: React.FC<LogBetModalProps> = ({
  isOpen,
  onClose,
  onSave,
  initialBet
}) => {
  const { displayCfg, formatStake } = useDisplaySettings();
  const isCurrency = displayCfg.mode === 'currency';

  const [sport, setSport] = useState<BetSport>('nhl');
  const [player, setPlayer] = useState('');
  const [team, setTeam] = useState('');
  const [opp, setOpp] = useState('');
  const [market, setMarket] = useState('sog');
  const [side, setSide] = useState<BetSide>('OVER');
  const [line, setLine] = useState('0.5');
  const [odds, setOdds] = useState('-110');

  // Stake tracking ($ wise)
  const [stakeType, setStakeType] = useState<'cash' | 'bonus'>('cash');
  const [cashDollars, setCashDollars] = useState('0.25');
  const [bonusDollars, setBonusDollars] = useState('2.00');

  // Confirmed sportsbook cash payout
  const [payoutInput, setPayoutInput] = useState('');

  const [date, setDate] = useState(() => getTodayIsoDate());
  const [result, setResult] = useState<BetResult>('PENDING');
  const [actual, setActual] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      if (initialBet) {
        setSport(initialBet.sport || 'nhl');
        setPlayer(initialBet.player || '');
        setTeam(initialBet.team || '');
        setOpp(initialBet.opp || '');
        setMarket(initialBet.market || (SPORT_MARKETS[initialBet.sport || 'nhl']?.[0]?.id || 'sog'));
        setSide(initialBet.side || 'OVER');
        setLine(initialBet.line !== undefined ? String(initialBet.line) : '0.5');
        setOdds(initialBet.odds !== undefined ? (initialBet.odds > 0 ? `+${initialBet.odds}` : String(initialBet.odds)) : '-110');
        setDate(initialBet.date || getTodayIsoDate());
        setResult(initialBet.result || 'PENDING');
        setActual(initialBet.actual !== undefined && initialBet.actual !== null ? String(initialBet.actual) : '');
        setNotes(initialBet.notes || '');

        const isBonus = initialBet.stakeType === 'bonus';
        setStakeType(isBonus ? 'bonus' : 'cash');

        if (initialBet.stakeCents !== undefined) {
          setCashDollars((initialBet.stakeCents / 100).toFixed(2));
        } else if (initialBet.stake !== undefined) {
          setCashDollars(Number(initialBet.stake).toFixed(2));
        } else {
          setCashDollars('0.25');
        }

        if (initialBet.promoStakeCents !== undefined) {
          setBonusDollars((initialBet.promoStakeCents / 100).toFixed(2));
        } else {
          setBonusDollars('2.00');
        }

        if (initialBet.payoutCents !== null && initialBet.payoutCents !== undefined) {
          setPayoutInput((initialBet.payoutCents / 100).toFixed(2));
        } else {
          setPayoutInput('');
        }
      } else {
        setPlayer('');
        setTeam('');
        setOpp('');
        setLine('0.5');
        setOdds('-110');
        setStakeType('cash');
        setCashDollars('0.25');
        setBonusDollars('2.00');
        setPayoutInput('');
        setDate(getTodayIsoDate());
        setResult('PENDING');
        setActual('');
        setNotes('');
      }
      setError(null);
    }
  }, [isOpen, initialBet, displayCfg.unitValue]);

  const handleSportChange = (s: BetSport) => {
    setSport(s);
    const validMarkets = SPORT_MARKETS[s]?.map(m => m.id) || ['points'];
    if (!validMarkets.includes(market)) {
      setMarket(validMarkets[0] || 'points');
    }
  };

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!player.trim()) {
      setError('Player or ticket title is required.');
      return;
    }

    const parsedLine = parseFloat(line);
    if (isNaN(parsedLine) || parsedLine < 0) {
      setError('Please enter a valid line number.');
      return;
    }

    const cleanOddsStr = odds.trim().replace('+', '');
    const parsedOdds = Number(cleanOddsStr);
    if (!Number.isSafeInteger(parsedOdds) || Math.abs(parsedOdds)<100) {
      setError('Please enter valid American odds (e.g. -110 or +135).');
      return;
    }

    let stakeUnits = 1.0;
    let stakeCents: number | undefined = undefined;
    let promoStakeCents: number | undefined = undefined;

    const rawStake = stakeType==='bonus' ? bonusDollars : cashDollars;
    const amount = exactCents(rawStake);
    if (!amount) { setError('Use a positive amount with at most two decimal places.'); return; }
    if (/^\d+$/.test(rawStake.trim()) && amount>=1000 && !window.confirm('Record $'+(amount/100).toFixed(2)+'? For cents enter '+rawStake+'c.')) return;
    stakeCents = stakeType==='bonus' ? 0 : amount;
    promoStakeCents = stakeType==='bonus' ? amount : undefined;
    stakeUnits = amount/100;
    const payoutCents = payoutInput.trim() ? exactCents(payoutInput) : null;
    if (payoutInput.trim() && payoutCents===null) { setError('Enter the exact credited amount.');return; }

    const parsedActual = actual.trim() !== '' ? parseFloat(actual) : null;

    const savedBet = createPersonalBet({
      id: initialBet?.id, createdAt:initialBet?.createdAt,
      ...(player.trim()===initialBet?.player && initialBet.sport===sport && date===initialBet.date ? {gameId:initialBet.gameId,playerId:initialBet.playerId}:{}),
      date,
      sport,
      player: player.trim(),
      team: team.trim().toUpperCase(),
      opp: opp.trim().toUpperCase(),
      market: market.trim().toLowerCase(),
      side,
      line: parsedLine,
      odds: parsedOdds,
      stake: Math.round(stakeUnits * 1000) / 1000,
      stakeType,
      stakeCents,
      promoStakeCents,
      payoutCents,
      result,
      actual: parsedActual,
      notes: notes.trim(),
      source: initialBet?.id ? initialBet.source : (initialBet?.isParlay ? 'potd_parlay' : 'manual'),
      isParlay: Boolean(initialBet?.isParlay),
      legs: initialBet?.legs ? [...initialBet.legs] : undefined
    });

    if(!await onSave(savedBet))return;
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in font-mono">
      <div className="bg-[#0f1520] border border-[#222d3e] rounded-2xl w-full max-w-lg shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Modal Header */}
        <div className="flex items-center justify-between p-4 border-b border-[#222d3e] bg-[#121824]">
          <div className="flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-400"></span>
            <h3 className="font-bold text-white text-base uppercase tracking-wider">
              {initialBet?.id ? 'Edit Personal Wager' : initialBet?.isParlay ? 'Log Placed Parlay' : 'Log Personal Wager'}
            </h3>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded-lg text-[#8b97ac] hover:text-white hover:bg-[#182232] transition cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body / Form */}
        <form onSubmit={handleSubmit} className="p-5 overflow-y-auto space-y-4">
          {error && (
            <div className="p-3 rounded-xl bg-rose-950/80 border border-rose-600/50 text-rose-200 text-xs">
              {error}
            </div>
          )}

          {/* Parlay Context Banner (if logging a multi-leg parlay) */}
          {initialBet?.isParlay && initialBet.legs && (
            <div className="bg-[#121824] border border-cyan-500/40 rounded-xl p-3 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-bold text-cyan-300 flex items-center gap-1.5 uppercase">
                  <Layers className="w-4 h-4 text-cyan-400" />
                  {initialBet.legs.length}-Leg Parlay Ticket
                </span>
                <span className="text-[#8b97ac]">Counted once (1 ticket, 1 stake)</span>
              </div>
              <div className="divide-y divide-[#222d3e]/50 text-xs text-[#8b97ac]">
                {initialBet.legs.map((leg, idx) => (
                  <div key={idx} className="py-1 flex items-center justify-between">
                    <span className="text-white font-semibold">
                      {idx + 1}. {leg.player}
                    </span>
                    <span>
                      {leg.side} {leg.line} {leg.market}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Stake Type Selection: Cash vs Bonus */}
          <div>
            <label className="text-[11px] text-[#8b97ac] uppercase tracking-wider block mb-1.5 font-bold">
              Stake Funding Source
            </label>
            <div className="grid grid-cols-2 gap-2 bg-[#0b0f14] p-1 rounded-xl border border-[#222d3e]">
              <button
                type="button"
                onClick={() => setStakeType('cash')}
                className={`py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                  stakeType === 'cash'
                    ? 'bg-emerald-500 text-slate-950 shadow-sm'
                    : 'text-[#8b97ac] hover:text-white'
                }`}
              >
                Cash Wager
              </button>
              <button
                type="button"
                onClick={() => setStakeType('bonus')}
                className={`py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                  stakeType === 'bonus'
                    ? 'bg-purple-500 text-slate-950 shadow-sm'
                    : 'text-[#8b97ac] hover:text-white'
                }`}
              >
                Bonus / Promo Bet ($0 Cash)
              </button>
            </div>
          </div>

          {/* Sport Switcher (if single bet) */}
          {!initialBet?.isParlay && (
            <div>
              <label className="text-[11px] text-[#8b97ac] uppercase tracking-wider block mb-1">
                Sport
              </label>
              <div className="grid grid-cols-4 gap-1.5 bg-[#0b0f14] p-1 rounded-xl border border-[#222d3e]">
                {(['nba', 'nhl', 'nfl', 'mlb'] as BetSport[]).map(s => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => handleSportChange(s)}
                    className={`py-1.5 rounded-lg text-xs font-bold uppercase transition cursor-pointer ${
                      sport === s
                        ? s === 'nba' ? 'bg-orange-500 text-slate-950 shadow-sm'
                          : s === 'nhl' ? 'bg-cyan-400 text-slate-950 shadow-sm'
                          : s === 'nfl' ? 'bg-sky-500 text-slate-950 shadow-sm'
                          : 'bg-amber-400 text-amber-950 shadow-sm'
                        : 'text-[#8b97ac] hover:text-white'
                    }`}
                  >
                    {s.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Player & Matchup */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="text-[11px] text-[#8b97ac] uppercase tracking-wider block mb-1">
                {initialBet?.isParlay ? 'Ticket Title *' : 'Player Name *'}
              </label>
              <input
                type="text"
                placeholder={initialBet?.isParlay ? 'e.g. 2-Leg NHL Parlay' : 'e.g. Connor McDavid'}
                value={player}
                onChange={e => setPlayer(e.target.value)}
                required
                className="w-full bg-[#0b0f14] border border-[#222d3e] rounded-xl px-3 py-2 text-sm text-white placeholder:text-[#556277] outline-none focus:border-cyan-400"
              />
            </div>
            <div>
              <label className="text-[11px] text-[#8b97ac] uppercase tracking-wider block mb-1">
                Date (YYYY-MM-DD)
              </label>
              <input
                type="date"
                value={date}
                onChange={e => setDate(e.target.value)}
                required
                className="w-full bg-[#0b0f14] border border-[#222d3e] rounded-xl px-3 py-2 text-sm text-white outline-none focus:border-cyan-400"
              />
            </div>
          </div>

          {!initialBet?.isParlay && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-[11px] text-[#8b97ac] uppercase tracking-wider block mb-1">
                  Team (Optional)
                </label>
                <input
                  type="text"
                  placeholder="e.g. EDM"
                  value={team}
                  onChange={e => setTeam(e.target.value.toUpperCase())}
                  maxLength={4}
                  className="w-full bg-[#0b0f14] border border-[#222d3e] rounded-xl px-3 py-2 text-sm text-white placeholder:text-[#556277] outline-none focus:border-cyan-400 uppercase"
                />
              </div>
              <div>
                <label className="text-[11px] text-[#8b97ac] uppercase tracking-wider block mb-1">
                  Opponent (Optional)
                </label>
                <input
                  type="text"
                  placeholder="e.g. CGY"
                  value={opp}
                  onChange={e => setOpp(e.target.value.toUpperCase())}
                  maxLength={4}
                  className="w-full bg-[#0b0f14] border border-[#222d3e] rounded-xl px-3 py-2 text-sm text-white placeholder:text-[#556277] outline-none focus:border-cyan-400 uppercase"
                />
              </div>
            </div>
          )}

          {/* Market & Side (if single bet) */}
          {!initialBet?.isParlay && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-[11px] text-[#8b97ac] uppercase tracking-wider block mb-1">
                  Market
                </label>
                <select
                  value={market}
                  onChange={e => setMarket(e.target.value)}
                  className="w-full bg-[#0b0f14] border border-[#222d3e] rounded-xl px-3 py-2 text-sm text-white outline-none focus:border-cyan-400 cursor-pointer"
                >
                  {SPORT_MARKETS[sport]?.map(m => (
                    <option key={m.id} value={m.id}>{m.label}</option>
                  )) || <option value="sog">Shots on Goal</option>}
                </select>
              </div>
              <div>
                <label className="text-[11px] text-[#8b97ac] uppercase tracking-wider block mb-1">
                  Side (Over / Under)
                </label>
                <div className="grid grid-cols-2 gap-2 bg-[#0b0f14] p-1 rounded-xl border border-[#222d3e]">
                  <button
                    type="button"
                    onClick={() => setSide('OVER')}
                    className={`py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                      side === 'OVER' ? 'bg-emerald-500 text-slate-950 shadow-sm' : 'text-[#8b97ac] hover:text-white'
                    }`}
                  >
                    OVER
                  </button>
                  <button
                    type="button"
                    onClick={() => setSide('UNDER')}
                    className={`py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                      side === 'UNDER' ? 'bg-orange-500 text-slate-950 shadow-sm' : 'text-[#8b97ac] hover:text-white'
                    }`}
                  >
                    UNDER
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Line & American Odds */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-[11px] text-[#8b97ac] uppercase tracking-wider block mb-1">
                {initialBet?.isParlay ? 'Total Legs' : 'Line'}
              </label>
              <input
                type="number"
                step="0.5"
                min="0"
                value={line}
                onChange={e => setLine(e.target.value)}
                className="w-full bg-[#0b0f14] border border-[#222d3e] rounded-xl px-3 py-2 text-sm text-white font-bold outline-none focus:border-cyan-400 text-center"
              />
            </div>
            <div>
              <label className="text-[11px] text-[#8b97ac] uppercase tracking-wider block mb-1">
                Accepted American Odds
              </label>
              <input
                type="text"
                placeholder="+100"
                value={odds}
                onChange={e => setOdds(e.target.value)}
                className="w-full bg-[#0b0f14] border border-[#222d3e] rounded-xl px-3 py-2 text-sm text-white font-bold outline-none focus:border-cyan-400 text-center"
              />
            </div>
          </div>

          {/* Stake Input with Quick Choices & Cents Precision */}
          {/* Stake Input with Quick Choices & Cents Precision */}
          <div className="bg-[#0b0f14] p-3 rounded-xl border border-[#222d3e] space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-bold text-white uppercase text-[11px]">
                {stakeType === 'bonus'
                  ? 'Bonus / Promo Stake ($)'
                  : 'Cash Stake ($)'}
              </span>
              {stakeType === 'bonus' ? (
                <span className="text-[10px] text-purple-400 font-bold">
                  $0.00 User Cash Risked
                </span>
              ) : (
                <span className="text-[10px] text-emerald-400 font-bold">
                  $0.01 precision saved
                </span>
              )}
            </div>

            {/* Quick chips */}
            {stakeType === 'bonus' ? (
              <div className="flex items-center gap-1.5 flex-wrap">
                {['1.00', '2.00', '5.00', '10.00'].map(amt => (
                  <button
                    key={amt}
                    type="button"
                    onClick={() => setBonusDollars(amt)}
                    className={`px-2.5 py-1 text-xs rounded-lg border font-bold transition cursor-pointer ${
                      bonusDollars === amt
                        ? 'bg-purple-600 text-white border-purple-400'
                        : 'bg-[#182232] text-[#8b97ac] border-[#222d3e] hover:text-white'
                    }`}
                  >
                    ${amt}
                  </button>
                ))}
              </div>
            ) : (
              <div className="flex items-center gap-1.5 flex-wrap">
                {['0.25', '0.50', '1.00', '2.00', '5.00', '10.00'].map(amt => (
                  <button
                    key={amt}
                    type="button"
                    onClick={() => setCashDollars(amt)}
                    className={`px-2.5 py-1 text-xs rounded-lg border font-bold transition cursor-pointer ${
                      cashDollars === amt
                        ? 'bg-emerald-600 text-white border-emerald-400'
                        : 'bg-[#182232] text-[#8b97ac] border-[#222d3e] hover:text-white'
                    }`}
                  >
                    ${amt}
                  </button>
                ))}
              </div>
            )}

            {/* Custom input */}
            <div className="relative">
              <span className="absolute left-3 top-2 text-[#556277] text-sm">$</span>
              <input
                type="text" inputMode="decimal"
                value={stakeType === 'bonus' ? bonusDollars : cashDollars}
                onChange={e => {
                  if (stakeType === 'bonus') setBonusDollars(e.target.value);
                  else setCashDollars(e.target.value);
                }}
                className="w-full bg-[#182232] border border-[#222d3e] rounded-xl pl-7 pr-3 py-1.5 text-sm text-white font-bold outline-none focus:border-cyan-400"
              />
            </div>
            <div className="text-xs text-cyan-300">Enter 0.25 or 25c for 25 cents. Amount in dollars {((exactCents(stakeType==='bonus' ? bonusDollars : cashDollars) ?? 0)/100).toFixed(2)}</div>
            {stakeType === 'bonus' && (
              <p className="text-[10px] text-purple-300/80">
                A promotional bonus ticket risks $0 of your cash. Tracked separately in My Bets.
              </p>
            )}
          </div>

          {/* Confirmed Sportsbook Payout */}
          <div>
            <label className="text-[11px] text-[#8b97ac] uppercase tracking-wider block mb-1 font-bold">
              Total cash returned, including any returned stake
            </label>
            <div className="relative">
              <span className="absolute left-3 top-2 text-[#556277] text-sm">$</span>
              <input
                type="number"
                step="0.01"
                min="0"
                placeholder="Optional confirmed cash credited by sportsbook (supports $0)"
                value={payoutInput}
                onChange={e => setPayoutInput(e.target.value)}
                className="w-full bg-[#0b0f14] border border-[#222d3e] rounded-xl pl-7 pr-3 py-2 text-sm text-white placeholder:text-[#556277] outline-none focus:border-cyan-400"
              />
            </div>
            <p className="text-[10px] text-[#556277] mt-1">
              Enter total cash credited to your balance (e.g. $0.50 on a winning 25¢ single, or $30.00 on a winning parlay). Prevents double-counting stakes.
            </p>
          </div>

          {/* Result & Actual Outcome */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 border-t border-[#222d3e]/70">
            <div>
              <label className="text-[11px] text-[#8b97ac] uppercase tracking-wider block mb-1">
                Status / Result
              </label>
              <select
                value={result}
                onChange={e => setResult(e.target.value as BetResult)}
                className="w-full bg-[#0b0f14] border border-[#222d3e] rounded-xl px-3 py-2 text-sm text-white outline-none focus:border-cyan-400 cursor-pointer"
              >
                <option value="PENDING">PENDING (Awaiting game)</option>
                <option value="HIT">HIT (Won)</option>
                <option value="MISS">MISS (Lost)</option>
                <option value="PUSH">PUSH (Tied)</option>
                <option value="VOID">VOID (DNP / Canceled)</option>
              </select>
            </div>
            <div>
              <label className="text-[11px] text-[#8b97ac] uppercase tracking-wider block mb-1">
                Actual Stat Outcome
              </label>
              <input
                type="number"
                step="1"
                placeholder="Official result"
                value={actual}
                onChange={e => setActual(e.target.value)}
                className="w-full bg-[#0b0f14] border border-[#222d3e] rounded-xl px-3 py-2 text-sm text-white outline-none focus:border-cyan-400"
              />
            </div>
          </div>

          {/* Notes */}
          <div>
            <label className="text-[11px] text-[#8b97ac] uppercase tracking-wider block mb-1">
              Notes (Optional)
            </label>
            <input
              type="text"
              placeholder="e.g. Placed on Bet99, boosted odds"
              value={notes}
              onChange={e => setNotes(e.target.value)}
              className="w-full bg-[#0b0f14] border border-[#222d3e] rounded-xl px-3 py-2 text-sm text-white placeholder:text-[#556277] outline-none focus:border-cyan-400"
            />
          </div>

          {/* Actions */}
          <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-[#222d3e]">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-xs font-semibold text-[#8b97ac] hover:text-white hover:bg-[#182232] transition cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-5 py-2 rounded-xl text-xs font-bold bg-emerald-500 hover:bg-emerald-400 text-slate-950 flex items-center gap-1.5 shadow-md transition cursor-pointer"
            >
              <Check className="w-4 h-4 stroke-[2.5]" />
              {initialBet?.id ? 'Update Wager' : 'Save Wager'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
