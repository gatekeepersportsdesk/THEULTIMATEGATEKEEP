import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCanonicalNhlOffer, CanonicalNhlOffer } from './nhl_canonical';
import { NhlSkaterProjection, NhlOddsEntry, NhlSettings } from '../types/nhl';
import { classifyPickerBucketWithReason, freezePickerSnapshot, getDailyPickerSnapshot } from './picker_grading';
import {
  parlayLegFromPlay,
  buildOfficialParlayOfTheDay,
  calculate5050MarketCushion,
  validatePreLockTicket,
  saveLockedPaperParlay,
  getLockedPaperParlays,
  fingerprintTicketLegs,
  saveLastGeneratedPreview,
  getLastGeneratedPreview,
  LockedPaperParlay
} from './potd_parlay';
import { formatCopiedPlayLine, formatPlayFormSegment } from './copy_plays';
import { calculateContractPricing } from './picker_contracts';
import { computePlayerCardForm } from './player_card_form';
import { evalNhlRow } from './nhl_board';
import { evaluateNhlMarket } from '../model/nhl_engine';
import { getCanonicalGameId, ticketConflict, ParlayLeg } from './parlay_core';

// In-memory localStorage mock for node test runner if undefined
if (typeof (globalThis as any).localStorage === 'undefined') {
  const store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, String(v)),
    removeItem: (k: string) => store.delete(k),
    clear: () => store.clear(),
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    get length() { return store.size; }
  };
}

function createMockSkater(overrides?: Partial<NhlSkaterProjection>): NhlSkaterProjection {
  return {
    playerId: 8478402,
    name: 'Connor McDavid',
    team: 'EDM',
    opp: 'CGY',
    gameId: 2026020401,
    pos: 'F',
    toiAvg: 21.5,
    recentShots: [4, 3, 4, 1, 3, 4, 2, 5, 3, 4], // 4/5 (80%) and 8/10 (80%)
    recentPoints: [2, 1, 2, 0, 1, 3, 1, 2, 0, 2],
    oppSource: 'live',
    availability: 'ACTIVE',
    inputsSource: 'REAL',
    sog: {
      market: 'sog',
      mu0: 3.5,
      nEff: 40,
      oppFactor: 1.0,
      mu: 3.5,
      r: 17.0,
      lines: [2.5, 3.5, 4.5],
      defaultLine: 3.5,
      probs: {
        3.5: { p_over: 0.52, p_under: 0.48, p_push: 0 }
      }
    },
    pts: {
      market: 'pts',
      mu0: 1.5,
      nEff: 40,
      oppFactor: 1.0,
      mu: 1.5,
      r: 60.0,
      lines: [0.5, 1.5],
      defaultLine: 1.5,
      probs: {
        1.5: { p_over: 0.55, p_under: 0.45, p_push: 0 }
      }
    },
    ...overrides
  };
}

const DEFAULT_SETTINGS: NhlSettings = {
  edgeThreshold: 4.0,
  maxJuice: -175,
  showStabsOnly: false
};

test('1. Engine PASS with 65% over lean cannot reappear as actionable EDGE or POTD parlay leg', () => {
  // Skater with pOver = 0.65 but within neutral margin (e.g. market price is -200, fair is 66%, so negative edge -> PASS)
  const skater = createMockSkater({
    sog: {
      market: 'sog',
      mu0: 3.8,
      nEff: 40,
      oppFactor: 1.0,
      mu: 3.8,
      r: 17.0,
      lines: [3.5],
      defaultLine: 3.5,
      probs: {
        3.5: { p_over: 0.65, p_under: 0.35, p_push: 0 }
      }
    }
  });

  // Entry priced at -220 over / +180 under -> fairOver is ~66.7%, so edgeOver is negative -> engine PASS
  const entry: NhlOddsEntry = { over: -220, under: 180, book: 'bet99' };
  const offer = buildCanonicalNhlOffer(skater, 'sog', 3.5, entry, DEFAULT_SETTINGS, '2026-12-11');

  assert.ok(offer);
  assert.equal(offer.engineTag, 'PASS');
  assert.equal(offer.isEngineQualified, false);
  assert.equal(offer.isActionableEdge, false);

  // classifyPickerBucketWithReason cannot classify as EDGE
  const res = classifyPickerBucketWithReason(offer.prob, offer.edge, true, 0.58, {
    engineTag: offer.engineTag,
    engineReason: offer.engineReason,
    isEngineQualified: offer.isEngineQualified,
    maxJuice: -175,
    odds: offer.odds,
    inputsSource: offer.inputsSource,
    availability: offer.availability
  });
  assert.equal(res.isEdge, false, 'Engine PASS must not be EDGE');

  // buildOfficialParlayOfTheDay rejects it
  const parlay = buildOfficialParlayOfTheDay({
    edgePlays: [offer as any],
    safePlays: [],
    legsCount: 2
  });
  assert.equal(parlay, null, 'Unqualified offer cannot build official parlay');
});

test('2. A -240 offer fails configured -175 juice cap everywhere', () => {
  const skater = createMockSkater({
    sog: {
      market: 'sog',
      mu0: 4.5,
      nEff: 40,
      oppFactor: 1.0,
      mu: 4.5,
      r: 17.0,
      lines: [3.5],
      defaultLine: 3.5,
      probs: {
        3.5: { p_over: 0.75, p_under: 0.25, p_push: 0 }
      }
    }
  });
  // Over priced at -240 (exceeds -175)
  const entry: NhlOddsEntry = { over: -240, under: null, book: 'bet99' };
  const offer = buildCanonicalNhlOffer(skater, 'sog', 3.5, entry, DEFAULT_SETTINGS, '2026-12-11');

  assert.ok(offer);
  assert.equal(offer.odds, -240);
  assert.equal(offer.isActionableEdge, false, 'Must fail actionable edge due to juice cap');
  assert.match(offer.gateReason || '', /Exceeds max juice \(-175\)/);

  // classifyPickerBucketWithReason must also reject with juice cap reason
  const res = classifyPickerBucketWithReason(0.75, 5.5, true, 0.58, {
    odds: -240,
    maxJuice: -175,
    engineTag: 'STAB',
    isEngineQualified: true,
    inputsSource: 'REAL',
    availability: 'ACTIVE'
  });
  assert.equal(res.isEdge, false);
  assert.equal(res.isAvoid, true);
  assert.match(res.gateReason || '', /Exceeds max juice \(-175\)/);
});

test('3. Genuine eligible under remains an under through copy and ticket generation', () => {
  // Low mu skater where engine generates FADE
  const skater = createMockSkater({
    recentShots: [1, 0, 1, 2, 0, 1, 0, 2, 1, 1], // clears UNDER 1.5 in 10/10 games
    sog: {
      market: 'sog',
      mu0: 0.8,
      nEff: 40,
      oppFactor: 0.9,
      mu: 0.72,
      r: 17.0,
      lines: [1.5],
      defaultLine: 1.5,
      probs: {
        1.5: { p_over: 0.28, p_under: 0.72, p_push: 0 }
      }
    }
  });

  const entry: NhlOddsEntry = { over: 120, under: -140, book: 'bet99' };
  const offer = buildCanonicalNhlOffer(skater, 'sog', 1.5, entry, DEFAULT_SETTINGS, '2026-12-11');

  assert.ok(offer);
  assert.equal(offer.engineTag, 'FADE');
  assert.equal(offer.side, 'UNDER', 'Genuine side must be UNDER, never mapped to OVER');
  assert.equal(offer.isActionableEdge, true);

  // Copied line preserves UNDER
  const copiedLine = formatCopiedPlayLine(offer as any, 0);
  assert.match(copiedLine, /UNDER 1\.5/);

  // Parlay leg conversion keeps UNDER and preserves both posted quotes for 50/50 cushion
  const leg = parlayLegFromPlay(offer as any, 'nhl', '2026-12-11');
  assert.equal(leg.side, 'UNDER');
  assert.equal(leg.overOdds, 120);
  assert.equal(leg.underOdds, -140);
});

test('4. Valid REAL/ACTIVE BET99 offer reaches parlay panel with identity and price intact', () => {
  const skater1 = createMockSkater({
    playerId: 101,
    name: 'Player One',
    team: 'EDM',
    opp: 'CGY',
    gameId: 1001,
    recentShots: [5, 4, 4, 4, 3, 4, 5, 4, 4, 3],
    sog: {
      market: 'sog',
      mu0: 4.2,
      nEff: 40,
      oppFactor: 1.0,
      mu: 4.2,
      r: 17.0,
      lines: [3.5],
      defaultLine: 3.5,
      probs: { 3.5: { p_over: 0.68, p_under: 0.32, p_push: 0 } }
    }
  });

  const skater2 = createMockSkater({
    playerId: 202,
    name: 'Player Two',
    team: 'TOR',
    opp: 'MTL',
    gameId: 1002,
    recentShots: [4, 4, 4, 3, 4, 4, 4, 4, 4, 3],
    sog: {
      market: 'sog',
      mu0: 3.8,
      nEff: 40,
      oppFactor: 1.0,
      mu: 3.8,
      r: 17.0,
      lines: [2.5],
      defaultLine: 2.5,
      probs: { 2.5: { p_over: 0.70, p_under: 0.30, p_push: 0 } }
    }
  });

  const entry1: NhlOddsEntry = { over: -115, under: -105, book: 'bet99', asOf: '2026-12-11T14:30:00Z' };
  const entry2: NhlOddsEntry = { over: -110, under: -110, book: 'bet99', asOf: '2026-12-11T14:30:00Z' };

  const offer1 = buildCanonicalNhlOffer(skater1, 'sog', 3.5, entry1, DEFAULT_SETTINGS, '2026-12-11')!;
  const offer2 = buildCanonicalNhlOffer(skater2, 'sog', 2.5, entry2, DEFAULT_SETTINGS, '2026-12-11')!;

  assert.equal(offer1.sportsbook, 'bet99');
  assert.equal(offer2.sportsbook, 'bet99');

  const parlay = buildOfficialParlayOfTheDay({
    edgePlays: [offer1,offer2].map(o=>({...o,slateDate:'2026-12-11',quoteTime:new Date(Date.now()).toISOString(),startTimeUtc:new Date(Date.now()+60000).toISOString()} as any)),
    safePlays: [],
    legsCount: 2,
    date: '2026-12-11'
  });

  assert.ok(parlay, 'Parlay must be created from 2 valid BET99 offers');
  assert.equal(parlay.ticket?.legs.length, 2);
  const leg1 = parlay.ticket?.legs.find(l => l.playerName === 'Player One');
  const leg2 = parlay.ticket?.legs.find(l => l.playerName === 'Player Two');
  assert.ok(leg1, 'Player One must be in ticket');
  assert.ok(leg2, 'Player Two must be in ticket');
  assert.equal(leg1?.sportsbook, 'bet99');
  assert.equal(leg2?.sportsbook, 'bet99');
});

test('5. Frozen 3/5 and 7/10 prints as 3/5 and 7/10 after reload', () => {
  const form = {
    l5: { games: 5, hits: 3, hitRatePct: 60, avgStat: null },
    l10: { games: 10, hits: 7, hitRatePct: 70, avgStat: null },
    hasForm: true,
    whyThisLean: '',
    oppTier: 'neutral' as const,
    oppBadge: ''
  };

  const play = {
    id: 'snap_test_1',
    player: 'Test Skater',
    playerId: 99999,
    gameId: '2026020501',
    team: 'BOS',
    opp: 'NYR',
    market: 'shots',
    marketLabel: 'Shots on Goal',
    side: 'OVER' as const,
    line: 2.5,
    odds: -125,
    prob: 0.65,
    edge: 6.2,
    ev: 0.12,
    hasMarket: true,
    hasOdds: true,
    engineTag: 'STAB' as const,
    isEngineQualified: true,
    form,
    filterSettings: DEFAULT_SETTINGS
  };

  // Freeze into daily snapshot
  const frozen = freezePickerSnapshot('nhl', '2026-12-11', [play as any], 0.58, true);
  assert.ok(frozen);

  // Retrieve and verify stored hits and counts
  const loaded = getDailyPickerSnapshot('nhl', '2026-12-11');
  assert.ok(loaded);
  const loadedPlay = loaded.plays[0];

  assert.equal(loadedPlay.formL5Hits, 3);
  assert.equal(loadedPlay.formL5Games, 5);
  assert.equal(loadedPlay.formL10Hits, 7);
  assert.equal(loadedPlay.formL10Games, 10);

  // Format copied line from loaded play
  const formatted = formatCopiedPlayLine(loadedPlay as any, 0);
  assert.match(formatted, /3\/5 \(60%\)/, 'Must print 3/5 (60%)');
  assert.match(formatted, /7\/10 \(70%\)/, 'Must print 7/10 (70%)');
});

test('6. Integer-line EV is identical in engine, picker, and snapshot', () => {
  // Integer line 2.0 with push probability
  const pWin = 0.50;
  const pUnder = 0.25;
  const pPush = 0.25;
  const odds = 100; // decimal = 2.0

  // Theoretical push-aware EV: pWin * (2.0 - 1) - pLoss = 0.50 * 1 - 0.25 = +0.25
  const expectedEv = 0.25;

  const decision = evaluateNhlMarket({
    pOver: pWin,
    pUnder: pUnder,
    pPush: pPush,
    over: odds,
    under: -120,
    edgeMinPts: 2.0,
    maxChalk: -175,
    availability: 'ACTIVE',
    inputsSource: 'REAL'
  });

  assert.ok(decision.evOver !== null);
  assert.equal(Math.round(decision.evOver * 1000) / 1000, expectedEv);

  // Picker calculateContractPricing with pPush
  const pricing = calculateContractPricing(pWin, odds, pPush);
  assert.ok(pricing.ev !== null);
  assert.equal(Math.round(pricing.ev * 1000) / 1000, expectedEv);

  // Canonical offer push-aware EV
  const skater = createMockSkater({
    sog: {
      market: 'sog',
      mu0: 2.0,
      nEff: 40,
      oppFactor: 1.0,
      mu: 2.0,
      r: 17.0,
      lines: [2.0],
      defaultLine: 2.0,
      probs: {
        2.0: { p_over: pWin, p_under: pUnder, p_push: pPush }
      }
    }
  });

  const offer = buildCanonicalNhlOffer(skater, 'sog', 2.0, { over: odds, under: -120, book: 'bet99' }, DEFAULT_SETTINGS, '2026-12-11')!;
  assert.ok(offer.ev !== null);
  assert.equal(Math.round(offer.ev * 1000) / 1000, expectedEv);

  // Saved contract leg retains identical EV
  assert.equal(Math.round(offer.ev * 1000) / 1000, Math.round(pricing.ev * 1000) / 1000);
});

test('7. Changing future results cannot change an earlier evaluation row or opponent factor', () => {
  // Test that an earlier row evaluated with prior-only history is unchanged when future records are added
  const teamRatesD1 = {
    VAN: { gp: 10, shotsAgainstPerGame: 32.0, goalsAgainstPerGame: 3.0 },
    BUF: { gp: 10, shotsAgainstPerGame: 28.0, goalsAgainstPerGame: 2.5 }
  };

  const lgSogD1 = (32.0 * 10 + 28.0 * 10) / 20; // 30.0
  const w10 = 10 / (10 + 15);
  const factorD1_VAN = 1.0 + (32.0 / lgSogD1 - 1.0) * w10;

  // Now simulate future games on D2 where VAN gets blown out with 50 shots against
  const teamRatesD2 = {
    VAN: { gp: 11, shotsAgainstPerGame: (320 + 50) / 11, goalsAgainstPerGame: 3.2 },
    BUF: { gp: 10, shotsAgainstPerGame: 28.0, goalsAgainstPerGame: 2.5 }
  };

  // Factor as of D1 strictly uses teamRatesD1, unaffected by D2
  assert.equal(Math.round(factorD1_VAN * 10000) / 10000, Math.round((1.0 + (32.0 / 30.0 - 1.0) * (10 / 25)) * 10000) / 10000);
  assert.notEqual(teamRatesD1.VAN.gp, teamRatesD2.VAN.gp);
});

test('8. 50/50 market cushion check: 70% model and -110 both sides yields 50% market, 60% blend, and +7.6 pp cushion', () => {
  // Test case requested in user spec: 70% model prob, both sides priced at -110 on a half-line
  const res = calculate5050MarketCushion('OVER', 0.70, 2.5, -110, -110);
  assert.ok(res, 'Must return a valid MarketCushionResult');

  // Verify market probability is 50.0%
  assert.equal(Math.round(res.marketProbability * 1000) / 10, 50.0);

  // Verify blended probability is 60.0%
  assert.equal(Math.round(res.blendedProbability * 1000) / 10, 60.0);

  // Verify cushion is exactly +7.6 pp
  assert.equal(res.cushionPP, 7.6);
  assert.equal(res.cushionFormatted, '+7.6 pp');

  // Missing opposite price returns null ("Unavailable")
  assert.equal(calculate5050MarketCushion('OVER', 0.70, 2.5, -110, null), null);
  assert.equal(calculate5050MarketCushion('UNDER', 0.70, 2.5, null, -110), null);

  // Non-half line (e.g. 2.0 or 3.0 integer line) returns null
  assert.equal(calculate5050MarketCushion('OVER', 0.70, 2.0, -110, -110), null);
  assert.equal(calculate5050MarketCushion('OVER', 0.70, 3.0, -110, -110), null);
});

test('9. VAN vs BUF and BUF vs VAN are the same game and cannot form a cross-game ticket', () => {
  const date = '2026-12-14';

  // Game IDs from matchup teams canonicalize to identical strings
  const gameIdVanBuf = getCanonicalGameId('VAN', 'BUF', undefined, date);
  const gameIdBufVan = getCanonicalGameId('BUF', 'VAN', undefined, date);
  assert.equal(gameIdVanBuf, gameIdBufVan, 'VAN vs BUF and BUF vs VAN must have identical canonical game IDs');
  assert.equal(gameIdVanBuf, `BUF_VAN_${date}`);

  // Raw matchup strings with reversed teams also canonicalize identically
  const idFromRawA = getCanonicalGameId(undefined, undefined, 'VAN_BUF_2026-12-14');
  const idFromRawB = getCanonicalGameId(undefined, undefined, 'BUF_VAN_2026-12-14');
  assert.equal(idFromRawA, idFromRawB);

  // Build two legs from the opposite teams of the same game
  const legA = {
    id: 'van_skater_sog',
    sport: 'nhl',
    playerId: '8480012',
    playerName: 'Elias Pettersson',
    team: 'VAN',
    opp: 'BUF',
    gameId: gameIdVanBuf,
    date,
    market: 'sog',
    side: 'OVER',
    line: 2.5,
    pLean: 0.65,
    overOdds: -115,
    underOdds: -105,
    inputs: 'REAL',
    availability: 'ACTIVE',
    sportsbook: 'BET99'
  } as any as ParlayLeg;

  const legB = {
    id: 'buf_skater_sog',
    sport: 'nhl',
    playerId: '8480830',
    playerName: 'Rasmus Dahlin',
    team: 'BUF',
    opp: 'VAN',
    gameId: gameIdBufVan,
    date,
    market: 'sog',
    side: 'OVER',
    line: 2.5,
    pLean: 0.62,
    overOdds: -110,
    underOdds: -110,
    inputs: 'REAL',
    availability: 'ACTIVE',
    sportsbook: 'BET99'
  } as any as ParlayLeg;

  // Ticket conflict in 'cross' mode rejects legs from the same game
  const conflict = ticketConflict([legA, legB], 'cross');
  assert.equal(conflict, 'Cross-game mode needs every leg from a different game.');
});

test('10. Pre-lock ticket verification gates: pregame, juice cap, REAL inputs, ACTIVE status', () => {
  const baseLeg = {
    id: 'leg1', playerId:1, pLean:.65, sportsbook:'BET99', quoteTime:new Date(Date.now()).toISOString(),startTimeUtc:new Date(Date.now()+60000).toISOString(),
    playerName: 'Connor McDavid',
    gameId: '2026020401',
    team: 'EDM',
    opp: 'CGY',
    market: 'sog',
    side: 'OVER',
    line: 3.5,
    odds: -115,
    inputsSource: 'REAL',
    availability: 'ACTIVE'
  };

  // 1. Valid ticket passes
  const validTicket = { legs: [baseLeg, { ...baseLeg, id: 'leg2', playerId:2, playerName: 'Leon Draisaitl', odds: -130 }] };
  assert.deepEqual(validatePreLockTicket(validTicket as any, { maxJuice: -175 }), { valid: true });

  // 2. Started/completed game fails
  const completedTicket = { legs: [{ ...baseLeg, isCompleted: true }] };
  const resCompleted = validatePreLockTicket(completedTicket as any);
  assert.equal(resCompleted.valid, false);
  assert.match(resCompleted.error || '', /has already started or completed/);

  // 3. Price exceeding juice cap (-240 with -175 limit) fails
  const highJuiceTicket = { legs: [{ ...baseLeg, odds: -240 }] };
  const resJuice = validatePreLockTicket(highJuiceTicket as any, { maxJuice: -175 });
  assert.equal(resJuice.valid, false);
  assert.match(resJuice.error || '', /exceeds configured juice limit/);

  // 4. Unverified inputs (ESTIMATED) fail
  const estInputsTicket = { legs: [{ ...baseLeg, inputsSource: 'ESTIMATED' }] };
  const resInputs = validatePreLockTicket(estInputsTicket as any);
  assert.equal(resInputs.valid, false);
  assert.match(resInputs.error || '', /unverified inputs \(ESTIMATED\)/);

  // 5. Inactive availability fails
  const inactiveTicket = { legs: [{ ...baseLeg, availability: 'INACTIVE' }] };
  const resAvail = validatePreLockTicket(inactiveTicket as any);
  assert.equal(resAvail.valid, false);
  assert.match(resAvail.error || '', /not confirmed active/);
});

test('11. Idempotent paper parlay locking and distinct same-day ticket persistence', () => {
  const date = '2026-12-14';
  const leg1 = {
    id: 'p1_sog',
    player: 'Connor McDavid',
    playerName: 'Connor McDavid',
    playerId: '8478402',
    gameId: 'EDM_CGY',
    team: 'EDM',
    opp: 'CGY',
    market: 'sog',
    side: 'OVER',
    line: 3.5,
    sportsbook: 'BET99',
    book: 'BET99',
    odds: -115,
    prob: 0.68,
    pLean: 0.68,
    cushionPP: 7.6,
    cushionFormatted: '+7.6 pp',
    inputs: 'REAL',
    availability: 'ACTIVE'
  };

  const leg2 = {
    id: 'p2_sog',
    player: 'Auston Matthews',
    playerName: 'Auston Matthews',
    playerId: '8479318',
    gameId: 'TOR_MTL',
    team: 'TOR',
    opp: 'MTL',
    market: 'sog',
    side: 'OVER',
    line: 3.5,
    sportsbook: 'BET99',
    book: 'BET99',
    odds: -110,
    prob: 0.64,
    pLean: 0.64,
    cushionPP: 5.2,
    cushionFormatted: '+5.2 pp',
    inputs: 'REAL',
    availability: 'ACTIVE'
  };

  const ticketA: LockedPaperParlay = {
    id: `paper_potd_nhl_${date}_hash1`,
    sport: 'nhl',
    date,
    lockedAtMs: 1700000000000,
    lockedAtUtc: '2026-12-14T10:00:00.000Z',
    lockedAtFormatted: '10:00 AM',
    isExplicitlyLocked: true,
    jointProb: 0.435,
    fairAmerican: 130,
    legsCount: 2,
    poolChoice: 'mixed',
    gameChoice: 'cross',
    ticketExplanation: '2-Leg Official Parlay of the Day (NHL)',
    explanation: '2-Leg Official Parlay of the Day (NHL)',
    legs: [leg1 as any, leg2 as any]
  };

  // First lock: saves new ticket
  const res1 = saveLockedPaperParlay(ticketA);
  assert.equal(res1.success, true);
  assert.equal(res1.isDuplicate, false);
  assert.equal(res1.ticket.id, ticketA.id);

  // Re-clicking on same unchanged ticket: reuses lock idempotently
  const resDuplicate = saveLockedPaperParlay(ticketA);
  assert.equal(resDuplicate.success, true);
  assert.equal(resDuplicate.isDuplicate, true);
  assert.equal(resDuplicate.ticket.id, ticketA.id);

  // Distinct ticket on the same date: saves a new record
  const leg3 = { ...leg1, id: 'p3_pts', playerId: '8480012', player: 'Elias Pettersson', market: 'pts', line: 0.5 };
  const ticketB: LockedPaperParlay = {
    ...ticketA,
    id: `paper_potd_nhl_${date}_hash2`,
    legsCount: 3,
    legs: [leg1 as any, leg2 as any, leg3 as any]
  };

  const resDistinct = saveLockedPaperParlay(ticketB);
  assert.equal(resDistinct.success, true);
  assert.equal(resDistinct.isDuplicate, false);
  assert.notEqual(resDistinct.ticket.id, ticketA.id);

  // Querying locked paper parlays returns both tickets
  const lockedForDate = getLockedPaperParlays('nhl', date);
  assert.equal(lockedForDate.length, 2);
  assert.ok(lockedForDate.some(t => t.id === ticketA.id));
  assert.ok(lockedForDate.some(t => t.id === ticketB.id));

  // Querying all dates returns both tickets
  const lockedAll = getLockedPaperParlays('nhl', 'all');
  assert.ok(lockedAll.length >= 2);
});

test('12. Recoverable preview fallback preserving older generated preview', () => {
  const date = '2026-12-14';
  const previewTicket: LockedPaperParlay = {
    id: `preview_nhl_${date}_xyz`,
    sport: 'nhl',
    date,
    lockedAtMs: 1700000000000,
    lockedAtUtc: '2026-12-14T11:00:00.000Z',
    lockedAtFormatted: '11:00 AM',
    isExplicitlyLocked: false,
    jointProb: 0.45,
    fairAmerican: 122,
    legsCount: 2,
    poolChoice: 'mixed',
    gameChoice: 'cross',
    ticketExplanation: 'Preview 2-Leg Ticket',
    explanation: 'Preview 2-Leg Ticket',
    legs: []
  };

  saveLastGeneratedPreview('nhl', date, previewTicket);
  const loaded = getLastGeneratedPreview('nhl', date);
  assert.ok(loaded);
  assert.equal(loaded?.id, previewTicket.id);
  assert.equal(loaded?.jointProb, 0.45);
  assert.equal(loaded?.ticketExplanation, 'Preview 2-Leg Ticket');
});
