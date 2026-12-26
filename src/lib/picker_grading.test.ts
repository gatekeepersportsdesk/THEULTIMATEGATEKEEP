import test from 'node:test';
import assert from 'node:assert/strict';
import {
  freezePickerSnapshot,
  gradePickerWithCardRows,
  getPickerPerformance,
  normalizePlayerName,
  normalizeMarketKey,
  clearDailyPickerSnapshot,
  getDailyPickerSnapshot,
  gradeNbaPickerWithBoxLines,
  gradeNhlPickerWithRawBoxes,
  gradeNflPickerWithGradesPayload,
  getPickerPlaysForInspection,
  classifyPickerBucket,
  seedPickerHistoryFromCsv,
  loadPickerSeedSync,
  getSeededGameByGameRollups,
  resolveNhlScheduleGamesForPendingPlays,
  backfillDuplicatePendingPlays,
  sweepPendingPickerGrades,
  getSweepTargetDates,
  countPendingPickerPlays,
  POTD_SNAPSHOT_VERSION,
  unlockPickerSnapshot,
  restoreOriginalPickerSnapshot,
  formatLockTime
} from './picker_grading';
import { PlayItem } from '../components/common/TodaysPlaysSection';
import { CardRow } from './card_core';
import { PickOfTheDay } from './pick_of_the_day';
import { computePlayerCardForm } from './player_card_form';
import { getTodayIsoDate } from './dates';

test('picker_grading: Normalization helpers', () => {
  assert.strictEqual(normalizePlayerName('Connor McDavid Jr.'), 'connor mcdavid');
  assert.strictEqual(normalizePlayerName('T.J. Watt'), 'tj watt');
  assert.strictEqual(normalizeMarketKey('sog'), 'shots');
  assert.strictEqual(normalizeMarketKey('Points'), 'points');
  assert.strictEqual(normalizeMarketKey('rec'), 'receptions');
  assert.strictEqual(normalizeMarketKey('tpm'), 'threes');
  assert.strictEqual(normalizeMarketKey('reb'), 'rebounds');
  assert.strictEqual(normalizeMarketKey('ast'), 'assists');
  assert.strictEqual(normalizeMarketKey('pra'), 'pra');
});

test('picker_grading: Strict mutually exclusive Edge vs Safe vs Avoid bucket assignment', () => {
  // EDGE beats SAFE even when prob >= safeThreshold
  const edgeHighProb = classifyPickerBucket(0.64, 7.5, true, 0.58);
  assert.deepStrictEqual(edgeHighProb, { isEdge: true, isSafe: false, isAvoid: false });

  // Non-edge with prob >= safeThreshold -> SAFE only
  const safeOnly = classifyPickerBucket(0.62, -1.2, true, 0.58);
  assert.deepStrictEqual(safeOnly, { isEdge: false, isSafe: true, isAvoid: false });

  // Positive edge but prob < 0.55 and < safeThreshold -> AVOID
  const lowProb = classifyPickerBucket(0.51, 3.0, true, 0.58);
  assert.deepStrictEqual(lowProb, { isEdge: false, isSafe: false, isAvoid: true });

  // Unpriced -> AVOID even with high prob
  const noOdds = classifyPickerBucket(0.68, 0, false, 0.58);
  assert.deepStrictEqual(noOdds, { isEdge: false, isSafe: false, isAvoid: true });
});

test('picker_grading: Freezing snapshot classifies exclusive buckets, stamps POTD crown, and protects historical immutability', () => {
  clearDailyPickerSnapshot('nhl_test', '2026-11-09');
  const plays: PlayItem[] = [
    {
      id: 'p1',
      player: 'Connor McDavid',
      team: 'EDM',
      opp: 'CGY',
      market: 'shots',
      side: 'OVER',
      line: 3.5,
      odds: -115,
      prob: 0.62,
      edge: 7.5,
      hasOdds: true,
      hasMarket: true
    },
    {
      id: 'p2',
      player: 'Leon Draisaitl',
      team: 'EDM',
      opp: 'CGY',
      market: 'points',
      side: 'OVER',
      line: 1.5,
      odds: -145,
      prob: 0.61,
      edge: -0.5,
      hasOdds: true,
      hasMarket: true
    },
    {
      id: 'p3',
      player: 'Unpriced Rookie',
      team: 'EDM',
      opp: 'CGY',
      market: 'shots',
      side: 'OVER',
      line: 1.5,
      odds: null,
      prob: 0.60,
      edge: 0,
      hasOdds: false,
      hasMarket: false
    }
  ];

  const potd: PickOfTheDay = {
    sport: 'nhl',
    sportLabel: 'NHL Shots & Points',
    player: 'Connor McDavid',
    team: 'EDM',
    opp: 'CGY',
    market: 'sog',
    marketLabel: 'Shots on Goal',
    side: 'over',
    line: 3.5,
    odds: -115,
    modelProb: 0.62,
    edge: 7.5,
    ev: 0.16
  };

  const date = '2026-11-09';
  const snap1 = freezePickerSnapshot('nhl_test', date, plays, 0.58, false, potd);
  assert.ok(snap1 !== null);
  assert.strictEqual(snap1.plays.length, 3);

  // McDavid meets Edge -> Edge ONLY (NOT Safe) and stamped POTD
  const mcdavid = snap1.plays.find(p => p.player === 'Connor McDavid');
  assert.strictEqual(mcdavid?.isEdge, true);
  assert.strictEqual(mcdavid?.isSafe, false, 'Edge plays must NEVER double-list under Safe');
  assert.strictEqual(mcdavid?.isAvoid, false);
  assert.strictEqual(mcdavid?.isPotd, true);

  // Draisaitl has prob 61% but negative edge -> Safe ONLY (different market: points)
  const drai = snap1.plays.find(p => p.player === 'Leon Draisaitl');
  assert.strictEqual(drai?.isEdge, false);
  assert.strictEqual(drai?.isSafe, true);
  assert.strictEqual(drai?.isAvoid, false);
  assert.strictEqual(drai?.isPotd, false);

  // Unpriced rookie -> Avoid (no odds)
  const rookie = snap1.plays.find(p => p.player === 'Unpriced Rookie');
  assert.strictEqual(rookie?.isAvoid, true);
  assert.strictEqual(rookie?.isEdge, false);
  assert.strictEqual(rookie?.isSafe, false);

  // Re-freezing same date with different plays must return frozen snapshot without mutating
  const mutatedPlays: PlayItem[] = [];
  const snap2 = freezePickerSnapshot('nhl_test', date, mutatedPlays, 0.58);
  assert.strictEqual(snap2?.plays.length, 3, 'Historical membership must stay frozen');
});

test('picker_grading: Grading against multi-market card rows settles shots & points exclusively and supports market/POTD filters', () => {
  const cardRows: CardRow[] = [
    {
      id: 'c1',
      date: '2026-11-09',
      capturedAt: Date.now(),
      gameId: 'g1',
      market: 'shots',
      playerId: 101,
      name: 'Connor McDavid',
      team: 'EDM',
      opp: 'CGY',
      mu: 4.2,
      r: 10,
      line: 3.5,
      lean: 'OVER',
      pOver: 0.62,
      pm: 22,
      avg: 3.8,
      inputs: 'REAL',
      avail: 'ACTIVE',
      result: 'HIT',
      actual: 5,
      minutes: 23,
      err: 0.8
    },
    {
      id: 'c2',
      date: '2026-11-09',
      capturedAt: Date.now(),
      gameId: 'g1',
      market: 'points',
      playerId: 102,
      name: 'Leon Draisaitl',
      team: 'EDM',
      opp: 'CGY',
      mu: 1.7,
      r: 10,
      line: 1.5,
      lean: 'OVER',
      pOver: 0.61,
      pm: 21,
      avg: 1.5,
      inputs: 'REAL',
      avail: 'ACTIVE',
      result: 'HIT',
      actual: 2,
      minutes: 22,
      err: 0.3
    }
  ];

  gradePickerWithCardRows('nhl_test', cardRows);

  const perfAll = getPickerPerformance('nhl_test', 'today', '2026-11-09', 'all');
  assert.strictEqual(perfAll.edge.hits, 1);
  assert.strictEqual(perfAll.edge.decided, 1);
  assert.strictEqual(perfAll.edge.hitRate, 100);
  // Safe bucket must only contain Draisaitl (never McDavid)
  assert.strictEqual(perfAll.safe.hits, 1);
  assert.strictEqual(perfAll.safe.decided, 1);
  assert.strictEqual(perfAll.totalDecided, 2);
  assert.strictEqual(perfAll.potd?.hits, 1);
  assert.strictEqual(perfAll.potd?.decided, 1);

  // Market filter: shots shows only McDavid (Edge), points shows only Draisaitl (Safe)
  const perfShots = getPickerPerformance('nhl_test', 'today', '2026-11-09', 'sog');
  assert.strictEqual(perfShots.edge.decided, 1);
  assert.strictEqual(perfShots.safe.decided, 0);

  const perfPoints = getPickerPerformance('nhl_test', 'today', '2026-11-09', 'points');
  assert.strictEqual(perfPoints.edge.decided, 0);
  assert.strictEqual(perfPoints.safe.decided, 1);

  const potdRows = getPickerPlaysForInspection('nhl_test', 'today', '2026-11-09', 'all', 'all', 'all', true);
  assert.strictEqual(potdRows.length, 1);
  assert.strictEqual(potdRows[0].player, 'Connor McDavid');
  assert.strictEqual(potdRows[0].isPotd, true);
  assert.strictEqual(potdRows[0].result, 'HIT');
});

test('picker_grading: clearDailyPickerSnapshot removes frozen snapshot and allows re-freezing', () => {
  const plays: PlayItem[] = [
    {
      id: 'p_clear',
      player: 'Jalen Brunson',
      team: 'NYK',
      opp: 'MIL',
      market: 'pts',
      side: 'OVER',
      line: 26.5,
      odds: -110,
      prob: 0.65,
      edge: 12.0,
      hasOdds: true,
      hasMarket: true
    }
  ];

  freezePickerSnapshot('nba_test', '2026-11-10', plays, 0.58);
  assert.ok(getDailyPickerSnapshot('nba_test', '2026-11-10') !== null);

  clearDailyPickerSnapshot('nba_test', '2026-11-10');
  assert.strictEqual(getDailyPickerSnapshot('nba_test', '2026-11-10'), null);

  const correctedPlays: PlayItem[] = [
    {
      id: 'p_clear_corr',
      player: 'Jalen Brunson',
      team: 'NYK',
      opp: 'MIL',
      market: 'pts',
      side: 'OVER',
      line: 27.5,
      odds: -105,
      prob: 0.61,
      edge: 8.5,
      hasOdds: true,
      hasMarket: true
    }
  ];
  const snap = freezePickerSnapshot('nba_test', '2026-11-10', correctedPlays, 0.58);
  assert.strictEqual(snap?.plays[0].line, 27.5);
});

test('picker_grading: gradeNbaPickerWithBoxLines grades NBA plays across pts/reb/ast/pra from box lines', () => {
  clearDailyPickerSnapshot('nba_box_test', '2026-11-10');
  const plays: PlayItem[] = [
    {
      id: 'nba_p1',
      player: 'Giannis Antetokounmpo',
      team: 'MIL',
      opp: 'NYK',
      market: 'pts',
      side: 'OVER',
      line: 31.5,
      odds: -115,
      prob: 0.60,
      edge: 6.5,
      hasOdds: true,
      hasMarket: true
    },
    {
      id: 'nba_p2',
      player: 'Karl-Anthony Towns',
      team: 'NYK',
      opp: 'MIL',
      market: 'reb',
      side: 'UNDER',
      line: 12.5,
      odds: -110,
      prob: 0.59,
      edge: 6.0,
      hasOdds: true,
      hasMarket: true
    },
    {
      id: 'nba_p3',
      player: 'Jalen Brunson',
      team: 'NYK',
      opp: 'MIL',
      market: 'pra',
      side: 'OVER',
      line: 38.5,
      odds: -110,
      prob: 0.60,
      edge: 5.5,
      hasOdds: true,
      hasMarket: true
    }
  ];

  freezePickerSnapshot('nba', '2026-11-10', plays, 0.58, true);

  const boxLines = [
    {
      playerId: 201,
      name: 'Giannis Antetokounmpo',
      team: 'MIL',
      opp: 'NYK',
      date: '2026-11-10',
      minutes: 35,
      dnp: false,
      actual: { pts: 34, reb: 12, ast: 7, tpm: 1 }
    },
    {
      playerId: 202,
      name: 'Karl-Anthony Towns',
      team: 'NYK',
      opp: 'MIL',
      date: '2026-11-10',
      minutes: 32,
      dnp: false,
      actual: { pts: 21, reb: 10, ast: 3, tpm: 2 }
    },
    {
      playerId: 203,
      name: 'Jalen Brunson',
      team: 'NYK',
      opp: 'MIL',
      date: '2026-11-10',
      minutes: 34,
      dnp: false,
      actual: { pts: 30, reb: 4, ast: 8, tpm: 3 }
    }
  ];

  const gradedCount = gradeNbaPickerWithBoxLines(boxLines);
  assert.ok(gradedCount >= 3);

  const inspected = getPickerPlaysForInspection('nba', 'today', '2026-11-10');
  const giannis = inspected.find(p => p.player === 'Giannis Antetokounmpo');
  const kat = inspected.find(p => p.player === 'Karl-Anthony Towns');
  const brunson = inspected.find(p => p.player === 'Jalen Brunson');

  assert.strictEqual(giannis?.result, 'HIT');
  assert.strictEqual(giannis?.actual, 34);
  assert.strictEqual(kat?.result, 'HIT');
  assert.strictEqual(kat?.actual, 10);
  assert.strictEqual(brunson?.result, 'HIT');
  assert.strictEqual(brunson?.actual, 42);
});

test('picker_grading: Seeding CSVs loads NHL & NBA decided history idempotently, stamps POTD, and NEVER seeds NFL', () => {
  // Synthetic guard against NFL & pending rows & existing snapshot preservation
  clearDailyPickerSnapshot('nfl', '2026-11-12');
  const csvSample = [
    'Date,Sport,Matchup,Player,Team,Opponent,Market,Side,Line,Odds,Model_Win_Prob,Model_Mu,Edge_pp,Buckets,Result,Actual_Stat',
    '2026-11-12,NFL,KC vs BUF,Travis Kelce,KC,BUF,Receptions,OVER,4.5,-110,61.0%,5.2,8.5,EDGE,WON,6',
    '2026-11-12,NHL,EDM vs CGY,Pending Skater,EDM,CGY,Shots on Goal,OVER,3.5,-110,59.0%,3.9,5.0,EDGE,PENDING,'
  ].join('\n');
  seedPickerHistoryFromCsv(csvSample);
  assert.strictEqual(getDailyPickerSnapshot('nfl', '2026-11-12'), null, 'Must never seed NFL picker history');

  // Clear real seed dates so loadPickerSeedSync hydrates cleanly from public/data/gatekeep_picker_seed_*.csv
  for (const sp of ['nhl', 'nba']) {
    for (const d of ['2026-11-08', '2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13']) {
      clearDailyPickerSnapshot(sp, d);
    }
  }
  const firstSeed = loadPickerSeedSync();
  assert.ok(firstSeed.importedPlays >= 785, `Must import at least 785 plays, got ${firstSeed.importedPlays}`);
  assert.ok(firstSeed.importedDates >= 10);

  // Idempotent second call must NOT overwrite existing dates
  const secondSeed = loadPickerSeedSync();
  assert.strictEqual(secondSeed.importedDates, 0);
  assert.ok(secondSeed.skippedDates >= 10);

  const rollups = getSeededGameByGameRollups('all');
  assert.strictEqual(rollups.length, 130);
  assert.strictEqual(rollups.some(r => r.sport === 'NFL'), false);

  assert.equal(getPickerPlaysForInspection('nhl','all','2026-11-14').some(p=>String(p.id).startsWith('seed:')),false);
  const nhlPlays = getPickerPlaysForInspection('nhl', 'all', '2026-11-14','all','all','all',false,undefined,true);
  assert.ok(nhlPlays.length > 0);
  assert.ok(nhlPlays.some(p => p.isPotd), 'Seeded NHL history must carry POTD crown');
  assert.strictEqual(nhlPlays.some(p => p.isEdge && p.isSafe), false, 'Zero Edge+Safe overlap');

  const nbaPlays = getPickerPlaysForInspection('nba', 'all', '2026-11-14','all','all','all',false,undefined,true);
  if (nbaPlays.length > 0) {
    assert.ok(nbaPlays.some(p => p.isPotd), 'Seeded NBA history must carry POTD crown');
  }
});

test('picker_grading: gradeNhlPickerWithRawBoxes handles abbreviated names, final-game scratches -> VOID, and leaves live games PENDING', () => {
  const date = '2026-11-15';
  clearDailyPickerSnapshot('nhl', date);

  const plays: PlayItem[] = [
    {
      playerId:8474586,gameId:'2026020100',id: 'nhl_j_eberle',
      player: 'Jordan Eberle',
      team: 'SEA',
      opp: 'LA',
      market: 'shots',
      side: 'OVER',
      line: 2.5,
      odds: -110,
      prob: 0.61,
      edge: 6.5,
      hasOdds: true,
      hasMarket: true
    },
    {
      playerId:8888888,gameId:'2026020100',id: 'nhl_scratch',
      player: 'Healthy Scratch Skater',
      team: 'SEA',
      opp: 'LA',
      market: 'points',
      side: 'OVER',
      line: 0.5,
      odds: -120,
      prob: 0.60,
      edge: 4.5,
      hasOdds: true,
      hasMarket: true
    },
    {
      playerId:8479318,gameId:'2026020101',id: 'nhl_live_guy',
      player: 'Still Playing Skater',
      team: 'TOR',
      opp: 'MTL',
      market: 'shots',
      side: 'OVER',
      line: 2.5,
      odds: -115,
      prob: 0.59,
      edge: 4.0,
      hasOdds: true,
      hasMarket: true
    }
  ];

  freezePickerSnapshot('nhl', date, plays, 0.58, true);

  const graded = gradeNhlPickerWithRawBoxes({
    '2026020100': {
      gameDate:date,gameState: 'OFF',
      awayTeam: { abbrev: 'SEA' },
      homeTeam: { abbrev: 'LAK' },
      playerByGameStats: {
        awayTeam: {
          forwards: [
            { playerId: 8474586, name: { default: 'J. Eberle' }, sog: 4, goals: 1, assists: 0, toi: '18:22' }, {playerId:8888888, toi:'00:00', sog:0, points:0}
          ],
          defense: []
        },
        homeTeam: { forwards: [], defense: [] }
      }
    },
    '2026020101': {
      gameDate:date,gameState: 'LIVE',
      awayTeam: { abbrev: 'TOR' },
      homeTeam: { abbrev: 'MTL' },
      playerByGameStats: {
        awayTeam: {
          forwards: [
            { playerId: 8479318, name: { default: 'Still Playing Skater' }, sog: 3, toi: '10:00' }
          ],
          defense: []
        }
      }
    }
  }, date);

  assert.strictEqual(graded, 2);
  const inspected = getPickerPlaysForInspection('nhl', 'today', date);
  const eberle = inspected.find(p => p.player === 'Jordan Eberle');
  const scratch = inspected.find(p => p.player === 'Healthy Scratch Skater');
  const live = inspected.find(p => p.player === 'Still Playing Skater');

  assert.strictEqual(eberle?.result, 'HIT');
  assert.strictEqual(eberle?.actual, 4);
  assert.strictEqual(scratch?.result, 'VOID');
  assert.strictEqual(live?.result, null);
});

test('picker_grading: NBA scratches/DNPs void cleanly, live games stay pending, and VOID/PUSH excluded from hit rate', () => {
  const date = '2026-11-16';
  clearDailyPickerSnapshot('nba', date);

  const plays: PlayItem[] = [
    {
      id: 'nba_hit',
      player: 'Jayson Tatum',
      team: 'BOS',
      opp: 'MIA',
      market: 'pts',
      side: 'OVER',
      line: 25.5,
      odds: -110,
      prob: 0.62,
      edge: 7.0,
      hasOdds: true,
      hasMarket: true
    },
    {
      id: 'nba_push',
      player: 'Jaylen Brown',
      team: 'BOS',
      opp: 'MIA',
      market: 'pts',
      side: 'OVER',
      line: 22.0,
      odds: -110,
      prob: 0.61,
      edge: 5.5,
      hasOdds: true,
      hasMarket: true
    },
    {
      id: 'nba_dnp_explicit',
      player: 'Derrick White',
      team: 'BOS',
      opp: 'MIA',
      market: 'ast',
      side: 'OVER',
      line: 4.5,
      odds: -110,
      prob: 0.60,
      edge: 5.0,
      hasOdds: true,
      hasMarket: true
    },
    {
      id: 'nba_scratch_omitted',
      player: 'Kristaps Porzingis',
      team: 'BOS',
      opp: 'MIA',
      market: 'reb',
      side: 'OVER',
      line: 6.5,
      odds: -110,
      prob: 0.60,
      edge: 4.5,
      hasOdds: true,
      hasMarket: true
    },
    {
      id: 'nba_pending_team',
      player: 'LeBron James',
      team: 'LAL',
      opp: 'DEN',
      market: 'pts',
      side: 'OVER',
      line: 24.5,
      odds: -110,
      prob: 0.60,
      edge: 4.0,
      hasOdds: true,
      hasMarket: true
    }
  ];

  freezePickerSnapshot('nba', date, plays, 0.58, true);

  const count = gradeNbaPickerWithBoxLines([
    { date, playerId: 1, name: 'Jayson Tatum', team: 'BOS', minutes: 36, dnp: false, actual: { pts: 30, reb: 8, ast: 4, tpm: 4 } },
    { date, playerId: 2, name: 'Jaylen Brown', team: 'BOS', minutes: 34, dnp: false, actual: { pts: 22, reb: 5, ast: 3, tpm: 2 } },
    { date, playerId: 3, name: 'Derrick White', team: 'BOS', minutes: 0, dnp: true, actual: { pts: 0, reb: 0, ast: 0, tpm: 0 } }
  ]);

  assert.strictEqual(count, 4);

  const inspected = getPickerPlaysForInspection('nba', 'today', date);
  assert.strictEqual(inspected.find(p => p.player === 'Jayson Tatum')?.result, 'HIT');
  assert.strictEqual(inspected.find(p => p.player === 'Jaylen Brown')?.result, 'PUSH');
  assert.strictEqual(inspected.find(p => p.player === 'Derrick White')?.result, 'VOID');
  assert.strictEqual(inspected.find(p => p.player === 'Kristaps Porzingis')?.result, 'VOID');
  assert.strictEqual(inspected.find(p => p.player === 'LeBron James')?.result, null);

  // Hit rate denominator excludes VOID & PUSH -> only 1 decided (Tatum HIT) = 100%
  const perf = getPickerPerformance('nba', 'today', date);
  assert.strictEqual(perf.edge.hits, 1);
  assert.strictEqual(perf.edge.misses, 0);
  assert.strictEqual(perf.edge.voids, 3);
  assert.strictEqual(perf.edge.decided, 1);
  assert.strictEqual(perf.edge.hitRate, 100);
  assert.strictEqual(perf.edge.pending, 1);
});

test('picker_grading: gradeNflPickerWithGradesPayload grades receptions HIT/MISS/PUSH/VOID for finalTeams and keeps live PENDING', () => {
  const date = '2026-11-15';
  clearDailyPickerSnapshot('nfl', date);

  const plays: PlayItem[] = [
    {
      id: 'nfl_jsn',
      player: 'Jaxon Smith-Njigba',
      team: 'SEA',
      opp: 'LV',
      market: 'receptions',
      side: 'OVER',
      line: 5.5,
      odds: -110,
      prob: 0.62,
      edge: 7.0,
      hasOdds: true,
      hasMarket: true
    },
    {
      id: 'nfl_inactive',
      player: 'Inactive Receiver',
      team: 'LV',
      opp: 'SEA',
      market: 'receptions',
      side: 'OVER',
      line: 3.5,
      odds: -110,
      prob: 0.60,
      edge: 4.5,
      hasOdds: true,
      hasMarket: true
    },
    {
      id: 'nfl_live',
      player: 'Monday Receiver',
      team: 'KC',
      opp: 'BUF',
      market: 'receptions',
      side: 'OVER',
      line: 4.5,
      odds: -110,
      prob: 0.61,
      edge: 5.0,
      hasOdds: true,
      hasMarket: true
    }
  ];

  freezePickerSnapshot('nfl', date, plays, 0.58, true);

  const count = gradeNflPickerWithGradesPayload({
    season: 2026,
    week: 10,
    finalTeams: ['SEA', 'LV'],
    actuals: {
      'jaxon smithnjigba': { played: true, actual: 8, team: 'SEA' }
    }
  }, date);

  assert.strictEqual(count, 2);
  const inspected = getPickerPlaysForInspection('nfl', 'today', date);
  assert.strictEqual(inspected.find(p => p.player === 'Jaxon Smith-Njigba')?.result, 'HIT');
  assert.strictEqual(inspected.find(p => p.player === 'Inactive Receiver')?.result, 'VOID');
  assert.strictEqual(inspected.find(p => p.player === 'Monday Receiver')?.result, null);
});

test('picker_grading: NHL handles FINAL/OFFICIAL/7/OVER states, accented names, and matchup isolation', () => {
  const date = '2026-11-18';
  clearDailyPickerSnapshot('nhl', date);

  const plays: PlayItem[] = [
    {
      playerId:8482116,gameId:'2026020301',id: 'nhl_stutzle',
      player: 'Tim Stützle',
      team: 'OTT',
      opp: 'CAR',
      market: 'points',
      side: 'OVER',
      line: 0.5,
      odds: -125,
      prob: 0.63,
      edge: 6.2,
      hasOdds: true,
      hasMarket: true
    },
    {
      playerId:8483515,gameId:'2026020302',id: 'nhl_slaf',
      player: 'Juraj Slafkovsky',
      team: 'MTL',
      opp: 'BUF',
      market: 'shots',
      side: 'OVER',
      line: 2.5,
      odds: -110,
      prob: 0.60,
      edge: 4.5,
      hasOdds: true,
      hasMarket: true
    },
    {
      playerId:8481540,gameId:'2026020303',id: 'nhl_final_ot',
      player: 'Cole Caufield',
      team: 'MTL',
      opp: 'NYR',
      market: 'shots',
      side: 'OVER',
      line: 3.5,
      odds: -105,
      prob: 0.61,
      edge: 5.0,
      hasOdds: true,
      hasMarket: true
    }
  ];

  freezePickerSnapshot('nhl', date, plays, 0.58, true);

  const statsOut = { finalBoxes: 0, graded: 0, voided: 0, dateSkewGraded: 0 };
  const updated = gradeNhlPickerWithRawBoxes({
    '2026020301': {
      gameDate:date,gameState: 'OFFICIAL',
      awayTeam: { abbrev: 'OTT' },
      homeTeam: { abbrev: 'CAR' },
      playerByGameStats: {
        awayTeam: {
          forwards: [{ playerId: 8482116, name: { default: 'T. Stutzle' }, sog: 2, goals: 1, assists: 1, toi: '20:15' }],
          defense: []
        },
        homeTeam: { forwards: [], defense: [] }
      }
    },
    '2026020302': {
      gameDate:date,gameState: '7',
      awayTeam: { abbrev: 'MTL' },
      homeTeam: { abbrev: 'BUF' },
      playerByGameStats: {
        awayTeam: {
          forwards: [{ playerId: 8483515, name: { default: 'Juraj Slafkovský' }, sog: 4, goals: 0, assists: 0, toi: '17:40' }],
          defense: []
        },
        homeTeam: { forwards: [], defense: [] }
      }
    },
    // Back-to-back MTL game vs a DIFFERENT opponent (NYR) on FINAL_OT must match ONLY Cole Caufield
    '2026020303': {
      gameDate:date,gameState: 'FINAL_OT',
      awayTeam: { abbrev: 'MTL' },
      homeTeam: { abbrev: 'NYR' },
      playerByGameStats: {
        awayTeam: {
          forwards: [{ playerId: 8481540, name: { default: 'Cole Caufield' }, sog: 2, goals: 1, assists: 0, toi: '19:00' }],
          defense: []
        },
        homeTeam: { forwards: [], defense: [] }
      }
    }
  }, date, { statsOut });

  assert.strictEqual(updated, 3);
  assert.strictEqual(statsOut.finalBoxes, 3);
  const inspected = getPickerPlaysForInspection('nhl', 'today', date);
  assert.strictEqual(inspected.find(p => p.player === 'Tim Stützle')?.result, 'HIT');
  assert.strictEqual(inspected.find(p => p.player === 'Tim Stützle')?.actual, 2);
  assert.strictEqual(inspected.find(p => p.player === 'Juraj Slafkovsky')?.result, 'HIT');
  assert.strictEqual(inspected.find(p => p.player === 'Juraj Slafkovsky')?.actual, 4);
  assert.strictEqual(inspected.find(p => p.player === 'Cole Caufield')?.result, 'MISS');
  assert.strictEqual(inspected.find(p => p.player === 'Cole Caufield')?.actual, 2);
});

test('picker_grading: resolveNhlScheduleGamesForPendingPlays resolves 2026-11-13 date-skewed matchups from 2026-11-14 schedule', () => {
  const pendingPlays: PlayItem[] = [
    { id: '1', player: 'Sebastian Aho', team: 'CAR', opp: 'SEA', market: 'shots', side: 'OVER', line: 2.5, odds: -115, prob: 0.62, edge: 5.0, hasOdds: true },
    { id: '2', player: 'Jack Hughes', team: 'NJ', opp: 'WSH', market: 'points', side: 'OVER', line: 0.5, odds: -130, prob: 0.65, edge: 4.5, hasOdds: true },
    { id: '3', player: 'Connor McDavid', team: 'EDM', opp: 'TOR', market: 'shots', side: 'OVER', line: 3.5, odds: -110, prob: 0.61, edge: 5.2, hasOdds: true }
  ];

  const schedulesByDate = {
    '2026-11-12': [],
    '2026-11-13': [
      { gameId: 2026020271, awayTeam: 'NYR', homeTeam: 'VAN' },
      { gameId: 2026020272, awayTeam: 'NSH', homeTeam: 'VGK' }
    ],
    '2026-11-14': [
      { gameId: 2026020281, awayTeam: 'CAR', homeTeam: 'SEA' },
      { gameId: 2026020282, awayTeam: 'NJD', homeTeam: 'WSH' },
      { gameId: 2026020283, awayTeam: 'EDM', homeTeam: 'TOR' }
    ]
  };

  const resolved = resolveNhlScheduleGamesForPendingPlays(pendingPlays as any, schedulesByDate, '2026-11-13');
  assert.strictEqual(resolved.scheduleGamesOnDate, 2);
  assert.ok(resolved.resolvedGameIds.includes(2026020281));
  assert.ok(resolved.resolvedGameIds.includes(2026020282));
  assert.ok(resolved.resolvedGameIds.includes(2026020283));
  assert.strictEqual(resolved.gameDateById['2026020281'], '2026-11-14');
  assert.strictEqual(resolved.dateSkewMatches.length, 3);
});

test('picker_grading: NHL never borrows grades from another slate even with identical names and lines', () => {
  clearDailyPickerSnapshot('nhl', '2026-12-03');
  clearDailyPickerSnapshot('nhl', '2026-12-04');

  // Day D pending duplicates (representing skewed slate date like 2026-11-13)
  freezePickerSnapshot('nhl', '2026-12-03', [
    { id: 'dup1', player: 'Sebastian Aho', team: 'CAR', opp: 'SEA', market: 'shots', side: 'OVER', line: 2.5, odds: -115, prob: 0.62, edge: 5.5, hasOdds: true },
    { id: 'dup2', player: 'Auston Matthews', team: 'TOR', opp: 'EDM', market: 'points', side: 'OVER', line: 0.5, odds: -140, prob: 0.64, edge: 4.8, hasOdds: true },
    { id: 'diff_opp', player: 'Jordan Eberle', team: 'SEA', opp: 'VAN', market: 'shots', side: 'OVER', line: 2.5, odds: -110, prob: 0.59, edge: 4.0, hasOdds: true }
  ], 0.58, true);

  // Day D+1 graded snapshot (same players, markets, lines, matchups — except Jordan Eberle played CAR on D+1, NOT VAN!)
  freezePickerSnapshot('nhl', '2026-12-04', [
    { playerId:1,gameId:'2026020281',id: 'g1', player: 'Sebastian Aho', team: 'CAR', opp: 'SEA', market: 'sog', side: 'OVER', line: 2.5, odds: -115, prob: 0.62, edge: 5.5, hasOdds: true },
    { playerId:3,gameId:'2026020283',id: 'g2', player: 'Auston Matthews', team: 'TOR', opp: 'EDM', market: 'pts', side: 'OVER', line: 0.5, odds: -140, prob: 0.64, edge: 4.8, hasOdds: true },
    { playerId:2,gameId:'2026020281',id: 'g3', player: 'Jordan Eberle', team: 'SEA', opp: 'CAR', market: 'shots', side: 'OVER', line: 2.5, odds: -110, prob: 0.59, edge: 4.0, hasOdds: true }
  ], 0.58, true);

  // Grade Day D+1 directly via boxes
  gradeNhlPickerWithRawBoxes({
    '2026020281': {
      gameDate:'2026-12-04',gameState: 'OFF',
      awayTeam: { abbrev: 'CAR' },
      homeTeam: { abbrev: 'SEA' },
      playerByGameStats: {
        awayTeam: { forwards: [{ playerId: 1, name: { default: 'Sebastian Aho' }, sog: 4, goals: 1, assists: 0, toi: '19:10' }], defense: [] },
        homeTeam: { forwards: [{ playerId: 2, name: { default: 'Jordan Eberle' }, sog: 3, goals: 0, assists: 0, toi: '17:50' }], defense: [] }
      }
    },
    '2026020283': {
      gameDate:'2026-12-04',gameState: 'FINAL',
      awayTeam: { abbrev: 'EDM' },
      homeTeam: { abbrev: 'TOR' },
      playerByGameStats: {
        awayTeam: { forwards: [], defense: [] },
        homeTeam: { forwards: [{ playerId: 3, name: { default: 'Auston Matthews' }, sog: 2, goals: 0, assists: 0, toi: '21:00' }], defense: [] }
      }
    }
  }, '2026-12-04');

  const res = backfillDuplicatePendingPlays({ sports: ['nhl'], windowDays: 1 });
  assert.strictEqual(res.copied, 0);
  const exact=getPickerPlaysForInspection('nhl','today','2026-12-04');
  assert.deepEqual(exact.map(p=>p.result).sort(),['HIT','HIT','MISS']);

  const playsD = getPickerPlaysForInspection('nhl', 'all', '2026-12-05').filter(p => p.date === '2026-12-03');
  const ahoD = playsD.find(p => p.player === 'Sebastian Aho');
  const amD = playsD.find(p => p.player === 'Auston Matthews');
  const eberleD = playsD.find(p => p.player === 'Jordan Eberle');

  assert.strictEqual(ahoD?.result, null);
  assert.strictEqual(ahoD?.actual, null);
  assert.strictEqual(amD?.result, null);
  assert.strictEqual(amD?.actual, null);
  // Different opponent (SEA-VAN vs SEA-CAR) must NOT be copied!
  assert.strictEqual(eberleD?.result, null);
  clearDailyPickerSnapshot('nhl', '2026-12-03');
  clearDailyPickerSnapshot('nhl', '2026-12-04');
});

test('picker_grading: sweepPendingPickerGrades enforces 14-day window on auto, full history + refresh=1 on force, and reports honest stillPending', async () => {
  // Isolate dates under test
  assert.deepStrictEqual(
    getSweepTargetDates(['2026-10-01', '2026-11-05', '2026-11-15', '2026-11-20'], '2026-11-15', false),
    ['2026-11-05', '2026-11-15']
  );
  assert.deepStrictEqual(
    getSweepTargetDates(['2026-10-01', '2026-11-05', '2026-11-15', '2026-11-20'], '2026-11-15', true),
    ['2026-10-01', '2026-11-05', '2026-11-15']
  );

  // Clean up test pending from earlier tests so stillPending count is exact
  for (const sp of ['nhl', 'nba', 'nfl', 'mlb']) {
    for (const d of ['2026-11-08', '2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13', '2026-11-14', '2026-11-15', '2026-11-16', '2026-11-18']) {
      clearDailyPickerSnapshot(sp, d);
    }
  }

  freezePickerSnapshot('nhl', '2026-11-13', [
    { playerId:10,gameId:'2026020281',id: 'sw1', player: 'Sebastian Aho', team: 'CAR', opp: 'SEA', market: 'shots', side: 'OVER', line: 2.5, odds: -115, prob: 0.62, edge: 5.0, hasOdds: true },
    { id: 'sw2', player: 'Unfinished Game Player', team: 'VGK', opp: 'DAL', market: 'shots', side: 'OVER', line: 2.5, odds: -110, prob: 0.60, edge: 4.0, hasOdds: true }
  ], 0.58, true);

  const origFetch = globalThis.fetch;
  const requestedUrls: string[] = [];
  (globalThis as any).fetch = async (url: string) => {
    requestedUrls.push(String(url));
    if (String(url).includes('/api/nhl/schedule?date=2026-11-13')) {
      return { ok: true, json: async () => ({ games: [{ gameId: 2026020271, awayTeam: 'NYR', homeTeam: 'VAN' }, { gameId: 2026020281, awayTeam:'CAR',homeTeam:'SEA' }] }) };
    }
    if (String(url).includes('/api/nhl/schedule?date=2026-11-14')) {
      return { ok: true, json: async () => ({ games: [{ gameId: 2026020281, awayTeam: 'CAR', homeTeam: 'SEA' }] }) };
    }
    if (String(url).includes('/api/nhl/schedule')) {
      return { ok: true, json: async () => ({ games: [] }) };
    }
    if (String(url).includes('/api/nhl/boxscores')) {
      return {
        ok: true,
        json: async () => ({
          games: {
            '2026020281': {
              gameDate:'2026-11-13',gameState: 'OFF',
              awayTeam: { abbrev: 'CAR' },
              homeTeam: { abbrev: 'SEA' },
              playerByGameStats: {
                awayTeam: { forwards: [{ playerId: 10, name: { default: 'Sebastian Aho' }, sog: 5, goals: 1, assists: 1, toi: '19:40' }], defense: [] },
                homeTeam: { forwards: [], defense: [] }
              }
            }
          }
        })
      };
    }
    return { ok: false, json: async () => ({}) };
  };

  try {
    const res = await sweepPendingPickerGrades({ force: true, manual: true, todayIso: '2026-11-15' });
    assert.ok(requestedUrls.some(u => u.includes('refresh=1')), 'Force sweep must send refresh=1');
    assert.strictEqual(res.bySport.nhl, 1);
    assert.strictEqual(res.stillPending, 1, 'Honest stillPending must reflect 1 ungraded play');
    assert.strictEqual(countPendingPickerPlays('nhl', '2026-11-15'), 1);
    assert.ok(res.perDate.some(d => d.date === '2026-11-13' && d.graded === 1 && d.stillPending === 1 && d.finalBoxes === 1));
  } finally {
    (globalThis as any).fetch = origFetch;
  }
});

test('picker_grading: tightened Edge model>=60%, L5>=60%, soft-μ, and AT-LOCK snapshot preservation across grading', () => {
  clearDailyPickerSnapshot('nhl_tight_test', '2026-11-18');

  const hotForm = computePlayerCardForm([4, 3, 5, 3, 4, 3, 2, 4, 3, 4], 2.5, 'OVER'); // L5=100%, L10=90%
  const coldL5Form = computePlayerCardForm([1, 3, 2, 1, 3, 4, 4, 3, 5, 4], 2.5, 'OVER'); // L5=40%, L10=70%

  const plays: PlayItem[] = [
    // 1. Sub-60% model (58%) with positive edge and good form -> SAFE, NOT Edge
    {
      id: 't1', player: 'Sub60 Skater', team: 'EDM', opp: 'TOR', market: 'shots', side: 'OVER', line: 2.5,
      odds: -115, prob: 0.58, edge: 4.5, modelMu: 2.9, hasOdds: true, hasMarket: true, form: hotForm
    },
    // 2. High model (64%) + L10=70% + L5=40% (<60%) -> AVOID (L5 < 60%)
    {
      id: 't2', player: 'ColdL5 Skater', team: 'EDM', opp: 'TOR', market: 'shots', side: 'OVER', line: 2.5,
      odds: -115, prob: 0.64, edge: 10.5, modelMu: 3.1, hasOdds: true, hasMarket: true, form: coldL5Form
    },
    // 3. High model (63%) + good form + wrong-side μ (2.3 on O2.5) -> AVOID
    {
      id: 't3', player: 'SoftMu Skater', team: 'EDM', opp: 'TOR', market: 'shots', side: 'OVER', line: 2.5,
      odds: -115, prob: 0.63, edge: 9.5, modelMu: 2.3, hasOdds: true, hasMarket: true, form: hotForm
    },
    // 4. Missing form -> AVOID
    {
      id: 't4', player: 'NoForm Skater', team: 'EDM', opp: 'TOR', market: 'shots', side: 'OVER', line: 2.5,
      odds: -115, prob: 0.66, edge: 12.5, modelMu: 3.2, hasOdds: true, hasMarket: true
    },
    // 5. Passes everything (65% model, +11pp edge, μ=3.2, L5=100%/L10=90%) -> EDGE
    {
      id: 't5', player: 'Clean Edge Skater', team: 'EDM', opp: 'TOR', market: 'shots', side: 'OVER', line: 2.5,
      odds: -115, prob: 0.65, edge: 11.5, modelMu: 3.2, hasOdds: true, hasMarket: true, form: hotForm
    }
  ];

  const snap = freezePickerSnapshot('nhl_tight_test', '2026-11-18', plays, 0.58, true, null, { enforceForm: true });
  assert.ok(snap !== null);

  const sub60 = snap.plays.find(p => p.player === 'Sub60 Skater');
  assert.strictEqual(sub60?.isEdge, false, '58% < 60% cannot enter Edge');
  assert.strictEqual(sub60?.isSafe, true, '58% with valid form enters Safe');

  const cold = snap.plays.find(p => p.player === 'ColdL5 Skater');
  assert.strictEqual(cold?.isAvoid, true);
  assert.match(cold?.gateReason || '', /L5 40% < 60%/);

  const soft = snap.plays.find(p => p.player === 'SoftMu Skater');
  assert.strictEqual(soft?.isAvoid, true);
  assert.match(soft?.gateReason || '', /Soft μ/);

  const noForm = snap.plays.find(p => p.player === 'NoForm Skater');
  assert.strictEqual(noForm?.isAvoid, true);
  assert.strictEqual(noForm?.gateReason, 'No form logs');

  const clean = snap.plays.find(p => p.player === 'Clean Edge Skater');
  assert.strictEqual(clean?.isEdge, true);
  assert.strictEqual(clean?.formL5Pct, 100);
  assert.strictEqual(clean?.formL10Pct, 90);

  // Grade Clean Edge Skater as MISS -> AT-LOCK L5=100% / L10=90% must remain intact!
  gradePickerWithCardRows('nhl_tight_test', [
    {
      id: 'cg1', date: '2026-11-18', capturedAt: Date.now(), gameId: 'g1', market: 'shots',
      playerId: 99, name: 'Clean Edge Skater', team: 'EDM', opp: 'TOR',
      mu: 3.2, r: 8, line: 2.5, lean: 'OVER', pOver: 0.65, pm: 21, avg: 3.5,
      inputs: 'REAL', avail: 'ACTIVE', result: 'MISS', actual: 1, minutes: 21, err: -2.2
    }
  ]);

  const postGrade = getDailyPickerSnapshot('nhl_tight_test', '2026-11-18')?.plays.find(p => p.player === 'Clean Edge Skater');
  assert.strictEqual(postGrade?.result, 'MISS');
  assert.strictEqual(postGrade?.formL5Pct, 100, 'AT-LOCK L5% must never be overwritten after grading');
  assert.strictEqual(postGrade?.formL10Pct, 90, 'AT-LOCK L10% must never be overwritten after grading');
});

test('picker_grading: overrides stale Finnie POTD crown in today pending snapshot logs cleanly (and clears to null or new POTD)', () => {
  const today = getTodayIsoDate();
  const sport = 'nhl_potd_override_test';
  clearDailyPickerSnapshot(sport, today);

  const finnieForm = computePlayerCardForm([0, 0, 1, 0, 0, 1, 0, 1, 0, 1], 0.5, 'UNDER'); // L5=80%, L10=60%
  const strongForm = computePlayerCardForm([4, 3, 5, 3, 4, 3, 2, 4, 3, 4], 2.5, 'OVER'); // L5=100%, L10=90%

  const plays: PlayItem[] = [
    {
      id: 'finnie_u05', player: 'Emmitt Finnie', team: 'DET', opp: 'BUF', market: 'pts',
      side: 'UNDER', line: 0.5, odds: -145, prob: 0.66, edge: 6.8, modelMu: 0.35,
      hasOdds: true, hasMarket: true, form: finnieForm
    },
    {
      id: 'valid_sog', player: 'Connor McDavid', team: 'EDM', opp: 'TOR', market: 'sog',
      side: 'OVER', line: 2.5, odds: -115, prob: 0.65, edge: 10.5, modelMu: 3.4,
      hasOdds: true, hasMarket: true, form: strongForm
    }
  ];

  // Simulate pre-upgrade snapshot frozen earlier today with Finnie crowned as isPotd: true (no potdVersion)
  const preUpgradeFinniePotd: PickOfTheDay = {
    sport: 'nhl', sportLabel: 'NHL Shots+Points', player: 'Emmitt Finnie', team: 'DET', opp: 'BUF',
    market: 'pts', marketLabel: 'Points', side: 'under', line: 0.5, odds: -145,
    modelProb: 0.66, modelMu: 0.35, edge: 6.8, ev: 0.11
  };
  freezePickerSnapshot(sport, today, plays, 0.58, true, preUpgradeFinniePotd, { enforceForm: true });
  const beforeSnap = getDailyPickerSnapshot(sport, today);
  assert.strictEqual(beforeSnap?.plays.find(p => p.player === 'Emmitt Finnie')?.isPotd, true);

  // Strip potdVersion in storage to mimic an older snapshot from before this change
  if (typeof localStorage !== 'undefined' && beforeSnap) {
    const legacySnap = { ...beforeSnap };
    delete (legacySnap as any).potdVersion;
    localStorage.setItem(`gatekeep_picker_snap_v1_${sport}_${today}`, JSON.stringify(legacySnap));
  }

  // 1. Overriding with empty POTD (null) MUST clear Finnie's isPotd in today's logs!
  const clearedSnap = freezePickerSnapshot(sport, today, plays, 0.58, false, null, { enforceForm: true });
  assert.strictEqual(clearedSnap?.potdVersion, POTD_SNAPSHOT_VERSION);
  assert.strictEqual(clearedSnap?.plays.find(p => p.player === 'Emmitt Finnie')?.isPotd, false);
  assert.strictEqual(clearedSnap?.plays.some(p => p.isPotd), false);

  // 2. Overriding today's pending snapshot with a valid survivor POTD shifts crown to that survivor in the logs!
  const newPotd: PickOfTheDay = {
    sport: 'nhl', sportLabel: 'NHL Shots+Points', player: 'Connor McDavid', team: 'EDM', opp: 'TOR',
    market: 'sog', marketLabel: 'Shots on Goal', side: 'over', line: 2.5, odds: -115,
    modelProb: 0.65, modelMu: 3.4, edge: 10.5, ev: 0.12
  };
  const replacedSnap = freezePickerSnapshot(sport, today, plays, 0.58, false, newPotd, { enforceForm: true });
  assert.strictEqual(replacedSnap?.plays.find(p => p.player === 'Emmitt Finnie')?.isPotd, false);
  assert.strictEqual(replacedSnap?.plays.find(p => p.player === 'Connor McDavid')?.isPotd, true);

  clearDailyPickerSnapshot(sport, today);
});

test('picker_grading: EDGE list locking snapshots exact plays at view time, freezes membership against later refreshes, preserves official plays for grading on unlock/restore', () => {
  const sport = 'nhl';
  const testDate = '2026-12-05';
  clearDailyPickerSnapshot(sport, testDate);

  const strongForm = computePlayerCardForm([3, 2, 4, 3, 2, 3, 2, 3, 2, 3], 1.5, 'OVER'); // L5=100%, L10=100%
  const brobergForm = computePlayerCardForm([1, 1, 0, 1, 1, 0, 1, 0, 1, 1], 0.5, 'OVER'); // L5=80%, L10=70%

  // 1. Initial 08:34 plays: Holmstrom + Broberg
  const plays0834: PlayItem[] = [
    {
      playerId:10,gameId:'g1',id: 'holmstrom_sog',
      player: 'Simon Holmstrom',
      team: 'NYI',
      opp: 'CAR',
      market: 'sog',
      side: 'OVER',
      line: 1.5,
      odds: -120,
      prob: 0.63,
      edge: 8.2,
      modelMu: 2.1,
      hasOdds: true,
      hasMarket: true,
      form: strongForm
    },
    {
      playerId:11,gameId:'g2',id: 'broberg_pts',
      player: 'Philip Broberg',
      team: 'STL',
      opp: 'CHI',
      market: 'pts',
      side: 'OVER',
      line: 0.5,
      odds: +110,
      prob: 0.61,
      edge: 6.5,
      modelMu: 0.8,
      hasOdds: true,
      hasMarket: true,
      form: brobergForm
    }
  ];

  for (const p of plays0834) Object.assign(p, {slateDate:testDate,sportsbook:'BET99',quoteTime:new Date().toISOString(), startTimeUtc:new Date(Date.now()+3600000).toISOString(),inputsSource:'REAL',availability:'ACTIVE',isEngineQualified:true,engineTag:'STAB',isEdge:true,ev:(p.prob ?? 0)*(p.odds === -120 ? 1+100/120 : 2.1)-1});
  // User first views or copies EDGE card at 08:34
  const snap0834 = freezePickerSnapshot(sport, testDate, plays0834, 0.58, false, null, { enforceForm: true });
  assert.ok(snap0834);
  assert.strictEqual(snap0834.isLocked, true);
  assert.ok(snap0834.lockedAt && snap0834.lockedAt > 0);
  assert.ok(snap0834.lockedAtFormatted && /^\d{2}:\d{2}$/.test(snap0834.lockedAtFormatted));
  assert.strictEqual(snap0834.plays.length, 2);
  assert.strictEqual(snap0834.originalPlays?.length, 2);
  assert.ok(snap0834.plays.some(p => p.player === 'Simon Holmstrom'));
  assert.ok(snap0834.plays.some(p => p.player === 'Philip Broberg'));

  const initialLockTime = snap0834.lockedAtFormatted;

  // 2. Later at 10:44, the model re-runs or filters change, producing 3 different plays
  const mcdavidForm = computePlayerCardForm([4, 3, 5, 4, 3, 4, 3, 4, 3, 4], 2.5, 'OVER');
  const plays1044: PlayItem[] = [
    {
      id: 'mcdavid_sog',
      player: 'Connor McDavid',
      team: 'EDM',
      opp: 'TOR',
      market: 'sog',
      side: 'OVER',
      line: 2.5,
      odds: -115,
      prob: 0.65,
      edge: 9.0,
      modelMu: 3.5,
      hasOdds: true,
      hasMarket: true,
      form: mcdavidForm
    },
    {
      id: 'draisaitl_sog',
      player: 'Leon Draisaitl',
      team: 'EDM',
      opp: 'TOR',
      market: 'sog',
      side: 'OVER',
      line: 2.5,
      odds: -110,
      prob: 0.62,
      edge: 7.5,
      modelMu: 3.2,
      hasOdds: true,
      hasMarket: true,
      form: mcdavidForm
    },
    {
      id: 'matthews_sog',
      player: 'Auston Matthews',
      team: 'TOR',
      opp: 'EDM',
      market: 'sog',
      side: 'OVER',
      line: 3.5,
      odds: -105,
      prob: 0.60,
      edge: 6.8,
      modelMu: 4.1,
      hasOdds: true,
      hasMarket: true,
      form: mcdavidForm
    }
  ];

  // Routine live refresh calls freezePickerSnapshot without forceOverwrite:
  // Must NOT add new plays or drop Holmstrom + Broberg!
  const snapAfterRefresh = freezePickerSnapshot(sport, testDate, plays1044, 0.58, false, null, { enforceForm: true });
  assert.ok(snapAfterRefresh);
  assert.strictEqual(snapAfterRefresh.isLocked, true);
  assert.strictEqual(snapAfterRefresh.plays.length, 2);
  assert.strictEqual(snapAfterRefresh.lockedAtFormatted, initialLockTime);
  assert.ok(snapAfterRefresh.plays.some(p => p.player === 'Simon Holmstrom'));
  assert.ok(snapAfterRefresh.plays.some(p => p.player === 'Philip Broberg'));
  assert.ok(!snapAfterRefresh.plays.some(p => p.player === 'Connor McDavid'));

  // 3. User clicks "Unlock / refresh EDGE" to inspect live lines
  const unlockedSnap = unlockPickerSnapshot(sport, testDate);
  assert.ok(unlockedSnap);
  assert.strictEqual(unlockedSnap.isLocked, false);
  assert.strictEqual(unlockedSnap.originalPlays?.length, 2);
  assert.strictEqual(unlockedSnap.originalLockedAtFormatted, initialLockTime);

  // While unlocked, user locks the refreshed card (forceOverwrite)
  const lockedRefreshed = freezePickerSnapshot(sport, testDate, plays1044, 0.58, true, null, { enforceForm: true });
  assert.ok(lockedRefreshed);
  assert.strictEqual(lockedRefreshed.plays.length, 3);
  // Crucially, originalPlays from 08:34 is retained forever for honest grading!
  assert.strictEqual(lockedRefreshed.originalPlays?.length, 2);
  assert.ok(lockedRefreshed.originalPlays?.some(p => p.player === 'Simon Holmstrom'));
  assert.ok(lockedRefreshed.originalPlays?.some(p => p.player === 'Philip Broberg'));

  // 4. Grade the card against game results:
  // Simon Holmstrom had 3 shots (OVER 1.5 -> HIT)
  // Philip Broberg had 0 points (OVER 0.5 -> MISS)
  // Connor McDavid had 4 shots (OVER 2.5 -> HIT)
  const cardRows: CardRow[] = [
    {
      id: 'h1',
      date: testDate,
      capturedAt: Date.now(),
      gameId: 'g1',
      market: 'shots',
      playerId: 10,
      name: 'Simon Holmstrom',
      team: 'NYI',
      opp: 'CAR',
      mu: 2.1,
      r: 8,
      line: 1.5,
      lean: 'OVER',
      pOver: 0.63,
      pm: 20,
      avg: 2.0,
      inputs: 'REAL',
      avail: 'ACTIVE',
      result: 'HIT',
      actual: 3,
      minutes: 18,
      err: 0.9
    },
    {
      id: 'b1',
      date: testDate,
      capturedAt: Date.now(),
      gameId: 'g2',
      market: 'points',
      playerId: 11,
      name: 'Philip Broberg',
      team: 'STL',
      opp: 'CHI',
      mu: 0.8,
      r: 8,
      line: 0.5,
      lean: 'OVER',
      pOver: 0.61,
      pm: 20,
      avg: 0.7,
      inputs: 'REAL',
      avail: 'ACTIVE',
      result: 'MISS',
      actual: 0,
      minutes: 21,
      err: -0.8
    },
    {
      id: 'm1',
      date: testDate,
      capturedAt: Date.now(),
      gameId: 'g3',
      market: 'shots',
      playerId: 12,
      name: 'Connor McDavid',
      team: 'EDM',
      opp: 'TOR',
      mu: 3.5,
      r: 8,
      line: 2.5,
      lean: 'OVER',
      pOver: 0.65,
      pm: 22,
      avg: 3.8,
      inputs: 'REAL',
      avail: 'ACTIVE',
      result: 'HIT',
      actual: 4,
      minutes: 22,
      err: 0.5
    }
  ];

  gradePickerWithCardRows(sport, cardRows);

  // 5. Historical inspection and grading evaluate the official locked snapshot (Holmstrom & Broberg)
  const inspected = getPickerPlaysForInspection(sport, 'today', testDate);
  assert.strictEqual(inspected.length, 2);
  const holmstromGraded = inspected.find(p => p.player === 'Simon Holmstrom');
  const brobergGraded = inspected.find(p => p.player === 'Philip Broberg');
  assert.strictEqual(holmstromGraded?.result, 'HIT');
  assert.strictEqual(holmstromGraded?.actual, 3);
  assert.strictEqual(brobergGraded?.result, 'MISS');
  assert.strictEqual(brobergGraded?.actual, 0);

  const perf = getPickerPerformance(sport, 'today', testDate);
  assert.strictEqual(perf.edge.hits, 1);
  assert.strictEqual(perf.edge.misses, 1);
  assert.strictEqual(perf.edge.decided, 2);
  assert.strictEqual(perf.edge.hitRate, 50);

  // 6. User clicks "Restore Locked Card" -> restores Holmstrom and Broberg as the active plays
  const restoredSnap = restoreOriginalPickerSnapshot(sport, testDate);
  assert.ok(restoredSnap);
  assert.strictEqual(restoredSnap.isLocked, true);
  assert.strictEqual(restoredSnap.plays.length, 2);
  assert.ok(restoredSnap.plays.some(p => p.player === 'Simon Holmstrom'));
  assert.ok(restoredSnap.plays.some(p => p.player === 'Philip Broberg'));

  clearDailyPickerSnapshot(sport, testDate);
});




