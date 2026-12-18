import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  getNbaPickOfTheDay,
  getNhlPickOfTheDay,
  getNflPickOfTheDay,
  getMlbPickOfTheDay,
  getOverallBestPick,
  recordOddsImport,
  hasOddsImport,
  clearCachedPickOfTheDay,
  PickOfTheDay
} from './pick_of_the_day';
import { NflPropSnapshot } from '../types/nfl';
import { NbaPlayerProjection, NbaSettings, nbaOddsKey, zeroCounts } from '../types/nba';
import { NhlSkaterProjection, NhlSettings, nhlOddsKey } from '../types/nhl';
import { DEFAULT_BETTABLE } from './bettable';
import { calculateEdgePp, calculateEv } from './odds';

const nbaSettings: NbaSettings = { edgeThreshold: 3, maxJuice: 175, showStabsOnly: false };
const nhlSettings: NhlSettings = { edgeThreshold: 3, maxJuice: 175, showStabsOnly: false };

function makeNbaPlayer(opts: {
  id: number;
  name: string;
  muPts: number;
  linePts: number;
  pOverPts: number;
  ptsLogsOldestFirst?: number[];
}): NbaPlayerProjection {
  const counts = (pts: number) => ({ ...zeroCounts(), pts });
  const emptyMarket = (market: keyof ReturnType<typeof zeroCounts>, line: number, mu: number, pOver: number) => ({
    market,
    rate: mu / 34,
    pm: 34,
    mu0: mu,
    oppFactor: 1,
    absFactor: 1,
    level: 1,
    mu,
    r: 10,
    lines: [line],
    defaultLine: line,
    probs: {
      [line]: { p_over: pOver, p_under: 1 - pOver, p_push: 0 }
    }
  });
  return {
    playerId: opts.id,
    name: opts.name,
    team: 'BOS',
    opp: 'NYK',
    pos: 'G',
    group: 'vet',
    pm: 34,
    gp: 25,
    priorGp: 60,
    recentMinutes: [34, 35, 33],
    recentLogs: (opts.ptsLogsOldestFirst || []).map((v, i) => ({
      date: `2026-11-${String(i + 1).padStart(2, '0')}`,
      minutes: 34,
      counts: counts(v)
    })),
    oppSource: 'live',
    lostRotation: 0,
    availability: 'ACTIVE',
    inputsSource: 'REAL',
    markets: {
      pts: emptyMarket('pts', opts.linePts, opts.muPts, opts.pOverPts),
      reb: emptyMarket('reb', 4.5, 4.0, 0.45),
      ast: emptyMarket('ast', 3.5, 3.0, 0.45),
      pra: emptyMarket('pra', 28.5, 25.0, 0.45),
      tpm: emptyMarket('tpm', 2.5, 0.1, 0.10),
      stl: emptyMarket('stl', 1.5, 0.1, 0.10),
      blk: emptyMarket('blk', 1.5, 0.1, 0.10)
    }
  };
}

function makeNhlSkater(opts: {
  id: number;
  name: string;
  sog?: { mu: number; line: number; pOver: number };
  pts?: { mu: number; line: number; pOver: number } | null;
  recentShots?: number[];
  recentPoints?: number[];
}): NhlSkaterProjection {
  return {
    playerId: opts.id,
    name: opts.name,
    team: 'EDM',
    opp: 'CGY',
    pos: 'F',
    toiAvg: 21,
    recentShots: opts.recentShots ?? [],
    recentPoints: opts.recentPoints ?? [],
    oppSource: 'live',
    availability: 'ACTIVE',
    inputsSource: 'REAL',
    sog: {
      market: 'sog',
      mu0: opts.sog?.mu ?? 3.8,
      nEff: 30,
      oppFactor: 1,
      mu: opts.sog?.mu ?? 3.8,
      r: 8,
      lines: [opts.sog?.line ?? 2.5],
      defaultLine: opts.sog?.line ?? 2.5,
      probs: {
        [opts.sog?.line ?? 2.5]: {
          p_over: opts.sog?.pOver ?? 0.65,
          p_under: 1 - (opts.sog?.pOver ?? 0.65),
          p_push: 0
        }
      }
    },
    pts: opts.pts === null ? null : {
      market: 'pts',
      mu0: opts.pts?.mu ?? 1.4,
      nEff: 30,
      oppFactor: 1,
      mu: opts.pts?.mu ?? 1.4,
      r: 6,
      lines: [opts.pts?.line ?? 0.5],
      defaultLine: opts.pts?.line ?? 0.5,
      probs: {
        [opts.pts?.line ?? 0.5]: {
          p_over: opts.pts?.pOver ?? 0.68,
          p_under: 1 - (opts.pts?.pOver ?? 0.68),
          p_push: 0
        }
      }
    }
  };
}

test('pick_of_the_day: NFL returns null if no bettable snapshots', () => {
  const snaps: NflPropSnapshot[] = [
    {
      id: '1', season: 2026, week: 1, book: 'draftkings', kind: 'open', timestamp: '2026-11-03',
      player: 'Player A', pos: 'WR', team: 'KC', gameKey: 'KC-LAC', line: 4.5,
      overOdds: '-110', underOdds: '-110', mu: 4.0, muStructural: 4.0, muAdapted: 4.0,
      dropbacks: 35, shrunkTprr: 0.2, shrunkCatchRate: 0.65, seasonAvg: 4.0, alpha: 0.25,
      p_over: 0.45, p_under: 0.55, fair_over: 0.5, fair_under: 0.5, lean: 'UNDER',
      edge: 0.05, cardStatus: 'PASS', cardReason: 'Edge insufficient',
      oddsOffered: -110, ev: 0.05, hasMarket: true, inputsSource: 'REAL', availability: 'ACTIVE',
      recentReceptions: [2, 3, 2, 1, 3, 2, 3, 1, 2, 3]
    }
  ];
  const pick = getNflPickOfTheDay(snaps, DEFAULT_BETTABLE);
  assert.equal(pick, null);
});

test('pick_of_the_day: low-form high-EV loses to high-form lower-EV (NFL)', () => {
  const snaps: NflPropSnapshot[] = [
    {
      id: '1', season: 2026, week: 1, book: 'draftkings', kind: 'open', timestamp: '2026-11-03',
      player: 'Low Form High EV', pos: 'WR', team: 'CIN', gameKey: 'CIN-BAL', line: 5.5,
      overOdds: '+125', underOdds: '-150', mu: 7.5, muStructural: 7.5, muAdapted: 7.5,
      dropbacks: 40, shrunkTprr: 0.32, shrunkCatchRate: 0.72, seasonAvg: 6.5, alpha: 0.25,
      p_over: 0.65, p_under: 0.35, fair_over: 0.44, fair_under: 0.56, lean: 'OVER',
      edge: 0.21, cardStatus: 'BET', cardReason: 'Meets criteria',
      oddsOffered: 125, ev: 0.28, hasMarket: true, inputsSource: 'REAL', availability: 'ACTIVE',
      // 3/10 = 30% (and 1/5 = 20% L5) -> DISQUALIFIED by form gate (<70%)
      recentReceptions: [4, 6, 3, 2, 4, 7, 3, 2, 8, 4]
    },
    {
      id: '2', season: 2026, week: 1, book: 'draftkings', kind: 'open', timestamp: '2026-11-03',
      player: 'High Form Solid EV', pos: 'WR', team: 'KC', gameKey: 'KC-LAC', line: 4.5,
      overOdds: '-115', underOdds: '-105', mu: 6.2, muStructural: 6.2, muAdapted: 6.2,
      dropbacks: 38, shrunkTprr: 0.28, shrunkCatchRate: 0.70, seasonAvg: 5.8, alpha: 0.25,
      p_over: 0.66, p_under: 0.34, fair_over: 0.53, fair_under: 0.47, lean: 'OVER',
      edge: 0.125, cardStatus: 'BET', cardReason: 'Meets criteria',
      oddsOffered: -115, ev: 0.09, hasMarket: true, inputsSource: 'REAL', availability: 'ACTIVE',
      // 8/10 = 80% over 4.5 -> QUALIFIES
      recentReceptions: [6, 5, 7, 3, 6, 5, 8, 5, 4, 6]
    }
  ];

  const pick = getNflPickOfTheDay(snaps, DEFAULT_BETTABLE);
  assert.ok(pick !== null);
  assert.equal(pick.player, 'High Form Solid EV');
  assert.equal(pick.formL10Pct, 80);
  assert.match(pick.winReason || '', /Form L10 80% · Model 66% · EV \+9%/);
});

test('pick_of_the_day: Rule B — among form+model qualifiers, highest EV wins (even over higher modelProb/Process)', () => {
  const snaps: NflPropSnapshot[] = [
    {
      id: 'higher-proc-lower-ev', season: 2026, week: 1, book: 'draftkings', kind: 'open', timestamp: '2026-11-03',
      player: 'Higher Model Lower EV', pos: 'WR', team: 'KC', gameKey: 'KC-LAC', line: 4.5,
      overOdds: '-140', underOdds: '+110', mu: 6.8, muStructural: 6.8, muAdapted: 6.8,
      dropbacks: 40, shrunkTprr: 0.30, shrunkCatchRate: 0.72, seasonAvg: 6.2, alpha: 0.25,
      p_over: 0.72, p_under: 0.28, fair_over: 0.56, fair_under: 0.44, lean: 'OVER',
      edge: 0.14, cardStatus: 'BET', cardReason: 'Meets criteria',
      oddsOffered: -140, ev: 0.08, hasMarket: true, inputsSource: 'REAL', availability: 'ACTIVE',
      // 100% L10 and higher modelProb (72%) -> higher Process, lower EV (+8%)
      recentReceptions: [6, 7, 5, 6, 8, 5, 7, 6, 5, 6]
    },
    {
      id: 'lower-proc-higher-ev', season: 2026, week: 1, book: 'draftkings', kind: 'open', timestamp: '2026-11-03',
      player: 'Qualified Highest EV', pos: 'WR', team: 'DAL', gameKey: 'DAL-PHI', line: 5.5,
      overOdds: '+110', underOdds: '-130', mu: 6.4, muStructural: 6.4, muAdapted: 6.4,
      dropbacks: 38, shrunkTprr: 0.28, shrunkCatchRate: 0.70, seasonAvg: 6.0, alpha: 0.25,
      p_over: 0.62, p_under: 0.38, fair_over: 0.48, fair_under: 0.52, lean: 'OVER',
      edge: 0.14, cardStatus: 'BET', cardReason: 'Meets criteria',
      oddsOffered: 110, ev: 0.19, hasMarket: true, inputsSource: 'REAL', availability: 'ACTIVE',
      // 70% L10 (clears >=70% gate) and 62% model (clears >=60% gate) -> lower Process, MUCH higher EV (+19%)
      recentReceptions: [6, 7, 4, 6, 7, 5, 6, 4, 7, 6]
    }
  ];

  const pick = getNflPickOfTheDay(snaps, DEFAULT_BETTABLE);
  assert.ok(pick !== null);
  assert.equal(pick.player, 'Qualified Highest EV');
  assert.equal(pick.ev, 0.19);
  assert.equal(pick.formL10Pct, 70);
});

test('pick_of_the_day: no-form rows CANNOT be POTD (returns null when no logs exist)', () => {
  const snaps: NflPropSnapshot[] = [
    {
      id: 'no-logs', season: 2026, week: 1, book: 'draftkings', kind: 'open', timestamp: '2026-11-03',
      player: 'No Form Logs Player', pos: 'WR', team: 'BUF', gameKey: 'BUF-MIA', line: 4.5,
      overOdds: '+110', underOdds: '-130', mu: 6.5, muStructural: 6.5, muAdapted: 6.5,
      dropbacks: 38, shrunkTprr: 0.3, shrunkCatchRate: 0.7, seasonAvg: 6.0, alpha: 0.25,
      p_over: 0.70, p_under: 0.30, fair_over: 0.48, fair_under: 0.52, lean: 'OVER',
      edge: 0.22, cardStatus: 'BET', cardReason: 'Meets criteria',
      oddsOffered: 110, ev: 0.25, hasMarket: true, inputsSource: 'REAL', availability: 'ACTIVE'
      // recentReceptions omitted
    }
  ];
  assert.equal(getNflPickOfTheDay(snaps, DEFAULT_BETTABLE), null);
});

test('pick_of_the_day: modelProb < 0.60 is disqualified and empty board returns null without max-EV fallback', () => {
  const snaps: NflPropSnapshot[] = [
    {
      id: 'sub60', season: 2026, week: 1, book: 'draftkings', kind: 'open', timestamp: '2026-11-03',
      player: 'Sub 60 Model Player', pos: 'WR', team: 'DAL', gameKey: 'DAL-PHI', line: 5.5,
      overOdds: '+120', underOdds: '-140', mu: 6.0, muStructural: 6.0, muAdapted: 6.0,
      dropbacks: 36, shrunkTprr: 0.28, shrunkCatchRate: 0.68, seasonAvg: 5.8, alpha: 0.25,
      p_over: 0.59, p_under: 0.41, fair_over: 0.45, fair_under: 0.55, lean: 'OVER',
      edge: 0.135, cardStatus: 'BET', cardReason: 'Meets criteria',
      oddsOffered: 120, ev: 0.298, hasMarket: true, inputsSource: 'REAL', availability: 'ACTIVE',
      recentReceptions: [7, 6, 8, 7, 6, 7, 6, 8, 7, 6] // 100% L10!
    }
  ];
  // Even with 100% form and +29.8% EV, modelProb 59% < 60% floor -> returns null (NEVER falls back to max-EV)
  assert.equal(getNflPickOfTheDay(snaps, DEFAULT_BETTABLE), null);
});

test('pick_of_the_day: NFL excludes negative or zero EV rows', () => {
  const snaps: NflPropSnapshot[] = [
    {
      id: '1', season: 2026, week: 1, book: 'draftkings', kind: 'open', timestamp: '2026-11-03',
      player: 'Player Zero EV', pos: 'WR', team: 'KC', gameKey: 'KC-LAC', line: 4.5,
      overOdds: '-110', underOdds: '-110', mu: 6.0, muStructural: 6.0, muAdapted: 6.0,
      dropbacks: 35, shrunkTprr: 0.2, shrunkCatchRate: 0.65, seasonAvg: 4.0, alpha: 0.25,
      p_over: 0.65, p_under: 0.35, fair_over: 0.5, fair_under: 0.5, lean: 'OVER',
      edge: 0.0, cardStatus: 'BET', cardReason: '',
      oddsOffered: -110, ev: 0.0, hasMarket: true, inputsSource: 'REAL', availability: 'ACTIVE',
      recentReceptions: [6, 6, 6, 6, 6]
    }
  ];
  assert.equal(getNflPickOfTheDay(snaps, DEFAULT_BETTABLE), null);
});

test('pick_of_the_day: NBA reverses oldest-first logs for L5/L10, requires BOTH >=70%, and crowns highest EV survivor', () => {
  // Player A: clears BOTH L5 (100%) AND L10 (70%) when reversed from oldest-first
  const playerA = makeNbaPlayer({
    id: 1,
    name: 'Consistent Both Guard',
    muPts: 25.0,
    linePts: 21.5,
    pOverPts: 0.66,
    ptsLogsOldestFirst: [25, 26, 14, 18, 17, 25, 24, 28, 26, 23]
  });
  // Player B: L5=100% but L10=50% (<70%) -> disqualified under strict L5+L10 POTD rule despite higher EV!
  const playerB = makeNbaPlayer({
    id: 2,
    name: 'Weak L10 Star',
    muPts: 27.0,
    linePts: 22.5,
    pOverPts: 0.68,
    ptsLogsOldestFirst: [15, 16, 14, 12, 18, 25, 26, 27, 25, 24]
  });
  // Player C: Missing logs altogether
  const playerC = makeNbaPlayer({
    id: 3,
    name: 'No Logs Center',
    muPts: 28.0,
    linePts: 20.5,
    pOverPts: 0.72,
    ptsLogsOldestFirst: []
  });

  const odds = {
    [nbaOddsKey('pts', 1, 21.5)]: { over: -115, under: -105 },
    [nbaOddsKey('pts', 2, 22.5)]: { over: +115, under: -145 },
    [nbaOddsKey('pts', 3, 20.5)]: { over: +120, under: -150 }
  };

  const pick = getNbaPickOfTheDay([playerA, playerB, playerC], odds, nbaSettings, DEFAULT_BETTABLE);
  assert.ok(pick !== null);
  assert.equal(pick.player, 'Consistent Both Guard');
  assert.equal(pick.formL5Pct, 100);
  assert.equal(pick.formL10Pct, 70);
  assert.match(pick.winReason || '', /Form L5 100% · Form L10 70%/);
});

test('pick_of_the_day: NHL prefers sog when both sog and pts qualify for same player, keeps pts if only survivor', () => {
  // Same player qualifies in BOTH sog (pOver 0.64, -110) and pts (pOver 0.72, +100 -> higher EV & processScore)
  const mcDavid = makeNhlSkater({
    id: 97,
    name: 'Connor McDavid',
    sog: { mu: 4.1, line: 3.5, pOver: 0.64 },
    pts: { mu: 1.6, line: 0.5, pOver: 0.72 },
    recentShots: [5, 4, 6, 4, 5, 2, 4, 5, 4, 6], // 90% > 3.5
    recentPoints: [2, 1, 2, 1, 1, 1, 2, 1, 0, 2] // 90% > 0.5
  });

  const oddsBoth = {
    [nhlOddsKey('sog', 97, 3.5)]: { over: -110, under: -110 },
    [nhlOddsKey('pts', 97, 0.5)]: { over: +100, under: -120 }
  };

  const pick1 = getNhlPickOfTheDay([mcDavid], oddsBoth, nhlSettings, DEFAULT_BETTABLE);
  assert.ok(pick1 !== null);
  assert.equal(pick1.player, 'Connor McDavid');
  assert.equal(pick1.market, 'sog', 'Must prefer sog when both sog and pts qualify for same player');

  // Now McDavid's sog misses form (<70%), while pts clears form (90%) -> pts must NOT be blocked!
  const mcDavidPtsOnly = makeNhlSkater({
    id: 97,
    name: 'Connor McDavid',
    sog: { mu: 4.1, line: 3.5, pOver: 0.64 },
    pts: { mu: 1.6, line: 0.5, pOver: 0.72 },
    recentShots: [1, 2, 1, 3, 2, 1, 4, 2, 1, 2], // 10% > 3.5 -> fails
    recentPoints: [2, 1, 2, 1, 1, 1, 2, 1, 0, 2] // 90% > 0.5 -> passes!
  });

  const pick2 = getNhlPickOfTheDay([mcDavidPtsOnly], oddsBoth, nhlSettings, DEFAULT_BETTABLE);
  assert.ok(pick2 !== null);
  assert.equal(pick2.player, 'Connor McDavid');
  assert.equal(pick2.market, 'pts', 'Must allow pts when it is the only qualifying market for that player');
});

test('pick_of_the_day: MLB returns null when no plays have PLAY status or missing form logs', () => {
  const rows = [
    {
      batter: { id: 1, name: 'Pass Batter', team: 'NYY', slot: 5, isHome: true, hand: 'R', seasonBa: 0.250, oppSp: 'Cole', oppHand: 'R', confirmed: true, park: 1.0, gamePk: 100, recentHits: [1, 1, 1, 1, 1] },
      hit: { calP: 0.65, inputsReal: true, platoon: 'RvR' },
      gate: { call: 'PASS' as const, reasons: ['SLOT'], calP: 0.65, modelP: 0.65, fair: 0.55, edge: 10.0, quality: 'REAL', ev: 0.08, units: 1 },
      game: { gamePk: 100, away: 'BOS', home: 'NYY', awaySp: { name: 'Sale', hand: 'L', kPct: 0.28 }, homeSp: { name: 'Cole', hand: 'R', kPct: 0.30 }, park: 1.0, status: 'Final', confirmed: true },
      price: { over: '-140', under: '+110', line: 0.5 }
    },
    {
      batter: { id: 2, name: 'No Logs Play Batter', team: 'LAD', slot: 1, isHome: false, hand: 'L', seasonBa: 0.320, oppSp: 'P3', oppHand: 'R', confirmed: true, park: 1.0, gamePk: 101 },
      hit: { calP: 0.75, inputsReal: true, platoon: 'LvR' },
      gate: { call: 'PLAY' as const, reasons: [], calP: 0.75, modelP: 0.75, fair: 0.66, edge: 9.0, quality: 'REAL', ev: 0.14, units: 1 },
      game: { gamePk: 101, away: 'LAD', home: 'SF', awaySp: { name: 'P4', hand: 'L', kPct: 0.22 }, homeSp: { name: 'P3', hand: 'R', kPct: 0.20 }, park: 1.0, status: 'Pre-game', confirmed: true },
      price: { over: '-150', under: '+120', line: 0.5 }
    }
  ];
  assert.equal(getMlbPickOfTheDay(rows as any), null);
});

test('pick_of_the_day: MLB picks qualified PLAY batter by EV descending and requires form >=70%', () => {
  const rows = [
    {
      batter: { id: 1, name: 'Batter A', team: 'NYY', slot: 2, isHome: true, hand: 'R', seasonBa: 0.300, oppSp: 'P1', oppHand: 'R', confirmed: true, park: 1.0, gamePk: 100, recentHits: [0, 0, 1, 0, 1, 0, 0, 1, 0, 0] }, // 30% -> disqualified!
      hit: { calP: 0.72, inputsReal: true, platoon: 'RvR' },
      gate: { call: 'PLAY' as const, reasons: [], calP: 0.72, modelP: 0.72, fair: 0.65, edge: 7.0, quality: 'REAL', ev: 0.20, units: 1 },
      game: { gamePk: 100, away: 'BOS', home: 'NYY', awaySp: { name: 'P1', hand: 'L', kPct: 0.20 }, homeSp: { name: 'P2', hand: 'R', kPct: 0.25 }, park: 1.0, status: 'Pre-game', confirmed: true },
      price: { over: '-110', under: '-110', line: 0.5 }
    },
    {
      batter: { id: 2, name: 'Batter B Qualified', team: 'LAD', slot: 1, isHome: false, hand: 'L', seasonBa: 0.320, oppSp: 'P3', oppHand: 'R', confirmed: true, park: 1.0, gamePk: 101, recentHits: [1, 2, 1, 0, 1, 1, 1, 2, 0, 1] }, // 80% > 0.5!
      hit: { calP: 0.75, inputsReal: true, platoon: 'LvR' },
      gate: { call: 'PLAY' as const, reasons: [], calP: 0.75, modelP: 0.75, fair: 0.66, edge: 9.0, quality: 'REAL', ev: 0.14, units: 1 },
      game: { gamePk: 101, away: 'LAD', home: 'SF', awaySp: { name: 'P4', hand: 'L', kPct: 0.22 }, homeSp: { name: 'P3', hand: 'R', kPct: 0.20 }, park: 1.0, status: 'Pre-game', confirmed: true },
      price: { over: '-150', under: '+120', line: 0.5 }
    }
  ];
  const pick = getMlbPickOfTheDay(rows as any);
  assert.ok(pick !== null);
  assert.equal(pick.player, 'Batter B Qualified');
  assert.equal(pick.formL10Pct, 80);
  assert.equal(pick.line, 0.5);
});

test('pick_of_the_day: getOverallBestPick ranks qualified picks by EV descending (tie-break modelProb, edge) and filters failing gates', () => {
  const pNfl: PickOfTheDay = {
    sport: 'nfl', sportLabel: 'NFL Receptions', player: 'CeeDee Lamb', team: 'DAL', opp: 'PHI',
    market: 'rec', marketLabel: 'Receptions', side: 'over', line: 6.5, odds: -110,
    modelProb: 0.67, edge: 14.6, ev: 0.11,
    formL5Pct: 80, formL10Pct: 80, processScore: 10.75
  };
  const pNbaFailModel: PickOfTheDay = {
    sport: 'nba', sportLabel: 'NBA Props', player: 'Sub 60 High EV', team: 'GSW', opp: 'LAL',
    market: 'tpm', marketLabel: '3-Pointers Made', side: 'over', line: 3.5, odds: +120,
    modelProb: 0.58, edge: 12.5, ev: 0.27,
    formL5Pct: 80, formL10Pct: 80, processScore: 10.80
  };
  const pNhlHighestEv: PickOfTheDay = {
    sport: 'nhl', sportLabel: 'NHL Shots+Points', player: 'Nathan MacKinnon', team: 'COL', opp: 'CBJ',
    market: 'sog', marketLabel: 'Shots on Goal', side: 'over', line: 3.5, odds: -115,
    modelProb: 0.62, edge: 8.5, ev: 0.16,
    formL5Pct: 80, formL10Pct: 70, processScore: 10.60
  };
  const pMissingForm: PickOfTheDay = {
    sport: 'mlb', sportLabel: 'MLB 0.5-Hits', player: 'No Form Slugger', team: 'NYY', opp: 'BOS',
    market: 'hit', marketLabel: '0.5 Hits', side: 'over', line: 0.5, odds: -120,
    modelProb: 0.72, edge: 17.5, ev: 0.25
  };

  // Nathan MacKinnon (EV +16%) beats CeeDee Lamb (EV +11%) even though Lamb had higher modelProb & processScore
  const best = getOverallBestPick([pNfl, pNbaFailModel, pNhlHighestEv, pMissingForm, null]);
  assert.ok(best !== null);
  assert.equal(best.sport, 'nhl');
  assert.equal(best.player, 'Nathan MacKinnon');
  assert.equal(best.ev, 0.16);

  // Tie-break when EV is equal: higher modelProb wins
  const pTieLowModel: PickOfTheDay = { ...pNhlHighestEv, player: 'Lower Model', modelProb: 0.62, edge: 12.0, ev: 0.15 };
  const pTieHighModel: PickOfTheDay = { ...pNfl, player: 'Higher Model', modelProb: 0.68, edge: 9.0, ev: 0.15 };
  const tieWinner = getOverallBestPick([pTieLowModel, pTieHighModel]);
  assert.equal(tieWinner?.player, 'Higher Model');
});

test('pick_of_the_day: Kartye-type row (+110 and 57% model) produces edge ~+9.4pp, never 1000pp', () => {
  const edgePp = calculateEdgePp(0.57, '+110');
  assert.ok(edgePp !== null);
  assert.ok(edgePp >= 8.5 && edgePp <= 10.5, `Expected ~9.4pp but got ${edgePp}`);
  assert.ok(edgePp < 50, 'Edge must never be inflated');

  const evVal = calculateEv(0.57, '+110');
  assert.ok(evVal !== null && evVal > 0);
  assert.ok(Math.abs(evVal - 0.197) < 0.01);
});

test('pick_of_the_day: hard sanity check rejects impossible edge > 50pp', () => {
  const validEdge = calculateEdgePp(0.95, -110);
  assert.ok(validEdge !== null && validEdge < 50);

  const impossibleEdge = calculateEdgePp(0.95, '+300');
  assert.equal(impossibleEdge, null, 'Edges exceeding 50pp on standard props must be rejected as invalid');
});

test('pick_of_the_day: strict odds gate + configurable settings: cold load null, custom floor unlocks, tightening invalidates cache', () => {
  const slateDate = '2026-11-10';
  clearCachedPickOfTheDay('nfl', slateDate);

  const snaps: NflPropSnapshot[] = [
    {
      id: 'kartye-test', season: 2026, week: 1, book: 'draftkings', kind: 'open', timestamp: slateDate,
      player: 'Tye Kartye', pos: 'WR', team: 'SEA', gameKey: 'SEA-SF', line: 1.5,
      overOdds: '-130', underOdds: '+110', mu: 1.2, muStructural: 1.2, muAdapted: 1.2,
      dropbacks: 30, shrunkTprr: 0.15, shrunkCatchRate: 0.65, seasonAvg: 1.2, alpha: 0.25,
      p_over: 0.43, p_under: 0.57, fair_over: 0.52, fair_under: 0.48, lean: 'UNDER',
      edge: 0.09, cardStatus: 'BET', cardReason: 'Meets criteria',
      oddsOffered: 110, ev: 0.12, hasMarket: true, inputsSource: 'REAL', availability: 'ACTIVE',
      recentReceptions: [1, 0, 2, 1, 1, 1, 0, 1, 2, 0] // 80% under 1.5 (8/10)
    }
  ];

  // 1. Cold load before import -> returns null
  assert.equal(hasOddsImport('nfl', slateDate), false);
  const coldPick = getNflPickOfTheDay(snaps, DEFAULT_BETTABLE, slateDate);
  assert.equal(coldPick, null, 'Must return null before odds are imported');

  // 2. Import odds
  const tImport = Date.now();
  recordOddsImport('nfl', slateDate, 1, tImport);
  assert.equal(hasOddsImport('nfl', slateDate), true);

  // 3. Default settings require modelProb >= 60%, so 57% returns null
  assert.equal(getNflPickOfTheDay(snaps, DEFAULT_BETTABLE, slateDate), null);

  // 4. Lowering potdModelFloor to 55 unlocks it with clean form + edge
  const relaxed = { ...DEFAULT_BETTABLE, potdModelFloor: 55 };
  const postImportPick = getNflPickOfTheDay(snaps, relaxed, slateDate);
  assert.ok(postImportPick !== null);
  assert.equal(postImportPick.player, 'Tye Kartye');
  assert.equal(postImportPick.side, 'under');
  assert.equal(postImportPick.odds, 110);
  assert.equal(postImportPick.formL10Pct, 80);
  assert.ok(postImportPick.capturedAt !== undefined && postImportPick.capturedAt >= tImport);
  assert.ok(postImportPick.edge >= 8.5 && postImportPick.edge <= 10.5, `Edge should be ~9.4pp, got ${postImportPick.edge}`);

  // 5. Raising potdFormFloor to 90 invalidates cached pick and returns null
  const strictForm = { ...DEFAULT_BETTABLE, potdModelFloor: 55, potdFormFloor: 90 };
  assert.equal(getNflPickOfTheDay(snaps, strictForm, slateDate), null);
});

test('pick_of_the_day: NFL POTD never leaks synthetic week-code gameKey as opp', () => {
  const slateDate = '2026-11-11';
  recordOddsImport('nfl', slateDate, 1);
  const snaps: NflPropSnapshot[] = [
    {
      id: 'synth-test', season: 2026, week: 10, book: 'draftkings', kind: 'open', timestamp: slateDate,
      player: 'Brock Bowers', pos: 'TE', team: 'LV', gameKey: '2026-10-SEA@LV', line: 4.5,
      overOdds: '-110', underOdds: '-110', mu: 6.2, muStructural: 6.2, muAdapted: 6.2,
      dropbacks: 35, shrunkTprr: 0.25, shrunkCatchRate: 0.72, seasonAvg: 5.5, alpha: 0.2,
      p_over: 0.65, p_under: 0.35, fair_over: 0.5, fair_under: 0.5, lean: 'OVER',
      edge: 0.12, cardStatus: 'BET', cardReason: 'Meets criteria',
      oddsOffered: -110, ev: 0.18, hasMarket: true, inputsSource: 'REAL', availability: 'ACTIVE',
      recentReceptions: [6, 7, 5, 6, 8, 5, 7, 6, 4, 6]
    }
  ];
  const withGame = getNflPickOfTheDay(snaps, DEFAULT_BETTABLE, slateDate, {
    espn123: {
      id: 'espn123', season: 2026, week: 10, day: 'Sunday', kickoff: 'Sun 4:05 PM ET',
      away: 'SEA', home: 'LV', spread_home: 3, implied_total_home: 21, spread_away: -3, implied_total_away: 24,
      hasLine: true, played: false
    }
  });
  assert.ok(withGame !== null);
  assert.equal(withGame.opp, 'SEA');

  clearCachedPickOfTheDay('nfl', slateDate);
  const withoutGame = getNflPickOfTheDay(snaps, DEFAULT_BETTABLE, slateDate);
  assert.ok(withoutGame !== null);
  assert.equal(withoutGame.opp, '');
});

test('pick_of_the_day: tightened gates reject soft μ (O2.5 with μ=2.3, U1.5 with μ=1.6) and L5 < 60% despite L10 >= 70%', () => {
  const slateDate = '2026-11-12';
  clearCachedPickOfTheDay('nhl', slateDate);
  recordOddsImport('nhl', slateDate, 3);

  // 1. Will Smith style: O2.5 with L5=60%, L10=50% and μ=2.3 -> rejected by both form & μ!
  const willSmith = makeNhlSkater({
    id: 501,
    name: 'Will Smith',
    sog: { mu: 2.3, line: 2.5, pOver: 0.62 },
    pts: null,
    recentShots: [3, 2, 3, 2, 3, 2, 1, 3, 2, 2] // L5=60%, L10=40%
  });

  // 2. L5=40% (<60% hard reject) even though L10=70% (>=70%) and μ=3.1 is clear!
  const coldL5HotL10 = makeNhlSkater({
    id: 502,
    name: 'Cold L5 Skater',
    sog: { mu: 3.1, line: 2.5, pOver: 0.64 },
    pts: null,
    recentShots: [1, 3, 2, 1, 3, 4, 4, 3, 5, 4] // L5=40%, L10=70%
  });

  // 3. Soft U1.5: μ=1.6 on UNDER 1.5 with L5=80%, L10=80% -> rejected because μ=1.6 is wrong side of 1.5!
  const softUnder = makeNhlSkater({
    id: 503,
    name: 'Soft Under Skater',
    sog: { mu: 1.6, line: 1.5, pOver: 0.35 },
    pts: null,
    recentShots: [1, 0, 1, 2, 1, 1, 0, 1, 2, 1] // L5=80% <= 1.5, L10=80% <= 1.5
  });

  const odds = {
    [nhlOddsKey('sog', 501, 2.5)]: { over: +125, under: -155 },
    [nhlOddsKey('sog', 502, 2.5)]: { over: +110, under: -130 },
    [nhlOddsKey('sog', 503, 1.5)]: { over: -140, under: +115 }
  };

  const pick = getNhlPickOfTheDay([willSmith, coldL5HotL10, softUnder], odds, nhlSettings, DEFAULT_BETTABLE, slateDate);
  assert.equal(pick, null, 'All three candidates must fail tightened L5>=60% and strict μ gates');
});

test('pick_of_the_day: Finnie Pts U0.5 with L10=60% fails tight POTD rule (returns null or overrides to valid survivor)', () => {
  const slateDate = '2026-11-18';
  clearCachedPickOfTheDay('nhl', slateDate);
  recordOddsImport('nhl', slateDate, 2, Date.now() - 1000);

  // Finnie-style: Pts UNDER 0.5, model=66%, clear μ=0.35, L5=80%, L10=60% (<70%!)
  const finnie = makeNhlSkater({
    id: 601,
    name: 'Emmitt Finnie',
    sog: { mu: 1.5, line: 2.5, pOver: 0.25 },
    pts: { mu: 0.35, line: 0.5, pOver: 0.34 }, // pUnder = 0.66 >= 0.60
    recentShots: [2, 1, 2, 1, 2, 3, 1, 2, 1, 2],
    recentPoints: [0, 0, 1, 0, 0, 1, 0, 1, 0, 1] // L5=4/5=80%, L10=6/10=60% <= 0.5
  });

  const finnieOdds = {
    [nhlOddsKey('pts', 601, 0.5)]: { over: +115, under: -145 }
  };

  // Seed an old pre-upgrade cached POTD crown for Finnie (with L10=60%)
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(`gatekeep_potd_v1_nhl_${slateDate}`, JSON.stringify({
      sport: 'nhl',
      sportLabel: 'NHL Shots+Points',
      player: 'Emmitt Finnie',
      team: 'DET',
      opp: 'BUF',
      market: 'pts',
      marketLabel: 'Points',
      side: 'under',
      line: 0.5,
      odds: -145,
      modelProb: 0.66,
      modelMu: 0.35,
      edge: 6.8,
      ev: 0.11,
      formL5Pct: 80,
      formL10Pct: 60,
      gateSig: 'rule_b_v2:70:60:1:1',
      capturedAt: Date.now()
    }));
  }

  // With only Finnie on board, empty POTD must win over a 60% L10 anchor (and old cache must be purged!)
  const emptyResult = getNhlPickOfTheDay([finnie], finnieOdds, nhlSettings, DEFAULT_BETTABLE, slateDate);
  assert.equal(emptyResult, null, 'Finnie Pts U0.5 with L10=60% must fail; empty POTD beats 60% L10 anchor');

  // With a qualified survivor clearing BOTH L5 >= 70% AND L10 >= 70% + model >= 60% + clear μ, that survivor takes POTD
  const validSurvivor = makeNhlSkater({
    id: 602,
    name: 'Valid Survivor',
    sog: { mu: 3.4, line: 2.5, pOver: 0.65 },
    pts: null,
    recentShots: [3, 4, 3, 2, 3, 4, 3, 5, 3, 4] // L5=80%, L10=90% > 2.5
  });
  const bothOdds = {
    ...finnieOdds,
    [nhlOddsKey('sog', 602, 2.5)]: { over: -120, under: -110 }
  };

  const overridden = getNhlPickOfTheDay([finnie, validSurvivor], bothOdds, nhlSettings, DEFAULT_BETTABLE, slateDate);
  assert.ok(overridden !== null);
  assert.equal(overridden.player, 'Valid Survivor');
  assert.equal(overridden.formL5Pct, 80);
  assert.equal(overridden.formL10Pct, 90);
});


