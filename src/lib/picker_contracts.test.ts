import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateContractPricing,
  auditGradeConflict,
  gradeContractLeg,
  rankFocusedEdgePlays,
  saveUserPickerSnapshot,
  getUserPickerSnapshot,
  listUserPickerSnapshots,
  migrateLegacyDailySnapshot,
  formatLockTimeWithZone,
  type SavedPickerSnapshot,
  type SavedPickerLeg,
  type OfficialPlayerOutcome
} from './picker_contracts';
import { formatCopiedSnapshotBlock } from './copy_plays';
import {
  legFromSnapshot,
  verifySnapshotLegAvailability,
  suggestTickets,
  priceTicket,
  DEFAULT_RULES
} from './parlay_core';
import type { CardRow } from './card_core';

describe('Picker Contracts & Exact Ordered Snapshots (P0 & P1)', () => {

  it('1. Filtered SOG-only copy retains exact subset, order, prices and lock timestamp across reloads', () => {
    const legs: SavedPickerLeg[] = [
      {
        position: 1,
        id: 'sog_1',
        legId: 'nhl_sog_leg_1',
        player: 'Nathan MacKinnon',
        team: 'COL',
        opp: 'DAL',
        market: 'shots',
        marketLabel: 'Shots',
        side: 'OVER',
        line: 4.5,
        sportsbook: 'DraftKings',
        odds: -130,
        decimalPrice: 1.769,
        modelProb: 0.68,
        breakEvenProb: 0.565,
        edgeBreakEven: 11.5,
        edge: 11.5,
        ev: 0.203,
        inputs: 'REAL',
        availability: 'ACTIVE',
        result: null,
        actual: null,
        unitProfit: null
      },
      {
        position: 2,
        id: 'sog_2',
        legId: 'nhl_sog_leg_2',
        player: 'Cale Makar',
        team: 'COL',
        opp: 'DAL',
        market: 'shots',
        marketLabel: 'Shots',
        side: 'OVER',
        line: 2.5,
        sportsbook: 'FanDuel',
        odds: -115,
        decimalPrice: 1.87,
        modelProb: 0.64,
        breakEvenProb: 0.535,
        edgeBreakEven: 10.5,
        edge: 10.5,
        ev: 0.197,
        inputs: 'REAL',
        availability: 'ACTIVE',
        result: null,
        actual: null,
        unitProfit: null
      }
    ];

    const snapshot: SavedPickerSnapshot = {
      snapshotId: 'snap_nhl_2026-12-05_0834',
      sport: 'nhl',
      sourceSlateId: 'slate_nhl_2026-12-05',
      slateDate: '2026-12-05',
      capturedAtUtc: '2026-12-05T16:34:00.000Z',
      capturedAtMs: 1764952440000,
      lockTimezone: 'America/Los_Angeles',
      lockTimeFormatted: '08:34 PT',
      bucket: 'edge',
      marketFilter: 'shots',
      view: 'full',
      activeFilters: { maxJuice: 175, safeThreshold: 0.58, enforceForm: true },
      rankingVersion: 'v2',
      modelProvenance: { modelVersion: 'nhl_v1.4', dataVersion: 'official_moneypuck' },
      isUserSelection: true,
      legs
    };

    saveUserPickerSnapshot(snapshot);

    const reloaded = getUserPickerSnapshot('snap_nhl_2026-12-05_0834');
    assert.ok(reloaded, 'Snapshot should be retrieved from persistence');
    assert.equal(reloaded.snapshotId, 'snap_nhl_2026-12-05_0834');
    assert.equal(reloaded.lockTimeFormatted, '08:34 PT');
    assert.equal(reloaded.marketFilter, 'shots');
    assert.equal(reloaded.legs.length, 2);
    assert.equal(reloaded.legs[0].player, 'Nathan MacKinnon');
    assert.equal(reloaded.legs[0].odds, -130);
    assert.equal(reloaded.legs[1].player, 'Cale Makar');
    assert.equal(reloaded.legs[1].odds, -115);

    // Formatted clipboard text reflects exact stored data
    const formatted = formatCopiedSnapshotBlock(reloaded);
    assert.ok(formatted.text.includes('08:34 PT'), 'Formatted text contains lock time');
    assert.ok(formatted.text.includes('Nathan MacKinnon'), 'Formatted text contains leg 1');
    assert.ok(formatted.text.includes('Cale Makar'), 'Formatted text contains leg 2');
    assert.ok(formatted.text.includes('snap_nhl_2026-12-05_0834'), 'Formatted text contains snapshot ID');
  });

  it('2. Morning vs afternoon snapshots have distinct IDs and open independently', () => {
    const morningSnap: SavedPickerSnapshot = {
      snapshotId: 'snap_nhl_2026-12-05_morning',
      sport: 'nhl',
      sourceSlateId: 'slate_nhl_2026-12-05',
      slateDate: '2026-12-05',
      capturedAtUtc: '2026-12-05T16:34:00.000Z',
      capturedAtMs: 1764952440000,
      lockTimezone: 'America/Los_Angeles',
      lockTimeFormatted: '08:34 PT',
      bucket: 'edge',
      marketFilter: 'all',
      view: 'full',
      activeFilters: { maxJuice: 175, safeThreshold: 0.58 },
      rankingVersion: 'v2',
      modelProvenance: { modelVersion: 'nhl_v1.4', dataVersion: 'official_moneypuck' },
      isUserSelection: true,
      legs: [
        {
          position: 1,
          id: 'p1',
          legId: 'leg_holmstrom',
          player: 'Simon Holmstrom',
          team: 'NYI',
          opp: 'TBL',
          market: 'shots',
          side: 'OVER',
          line: 1.5,
          sportsbook: 'DraftKings',
          odds: -110,
          decimalPrice: 1.909,
          modelProb: 0.65,
          breakEvenProb: 0.524,
          edgeBreakEven: 12.6,
          edge: 12.6,
          ev: 0.24,
          inputs: 'REAL',
          availability: 'ACTIVE',
          result: null,
          actual: null,
          unitProfit: null
        }
      ]
    };

    const afternoonSnap: SavedPickerSnapshot = {
      snapshotId: 'snap_nhl_2026-12-05_afternoon',
      sport: 'nhl',
      sourceSlateId: 'slate_nhl_2026-12-05',
      slateDate: '2026-12-05',
      capturedAtUtc: '2026-12-05T18:44:00.000Z',
      capturedAtMs: 1764960240000,
      lockTimezone: 'America/Los_Angeles',
      lockTimeFormatted: '10:44 PT',
      bucket: 'edge',
      marketFilter: 'all',
      view: 'full',
      activeFilters: { maxJuice: 175, safeThreshold: 0.58 },
      rankingVersion: 'v2',
      modelProvenance: { modelVersion: 'nhl_v1.4', dataVersion: 'official_moneypuck' },
      isUserSelection: true,
      legs: [
        {
          position: 1,
          id: 'p2',
          legId: 'leg_broberg',
          player: 'Philip Broberg',
          team: 'STL',
          opp: 'CHI',
          market: 'shots',
          side: 'OVER',
          line: 1.5,
          sportsbook: 'FanDuel',
          odds: +105,
          decimalPrice: 2.05,
          modelProb: 0.62,
          breakEvenProb: 0.488,
          edgeBreakEven: 13.2,
          edge: 13.2,
          ev: 0.271,
          inputs: 'REAL',
          availability: 'ACTIVE',
          result: null,
          actual: null,
          unitProfit: null
        }
      ]
    };

    saveUserPickerSnapshot(morningSnap);
    saveUserPickerSnapshot(afternoonSnap);

    const morning = getUserPickerSnapshot('snap_nhl_2026-12-05_morning');
    const afternoon = getUserPickerSnapshot('snap_nhl_2026-12-05_afternoon');
    assert.ok(morning && afternoon);
    assert.notEqual(morning.snapshotId, afternoon.snapshotId);
    assert.equal(morning.legs[0].player, 'Simon Holmstrom');
    assert.equal(afternoon.legs[0].player, 'Philip Broberg');

    const snapList = listUserPickerSnapshots('nhl', '2026-12-05');
    assert.ok(snapList.some(s => s.snapshotId === 'snap_nhl_2026-12-05_morning'));
    assert.ok(snapList.some(s => s.snapshotId === 'snap_nhl_2026-12-05_afternoon'));
  });

  it('3. Same winning line with different prices receives same sporting outcome and separate unit payouts; different lines grade independently', () => {
    // User A locked at -110 (decimal 1.909) -> +0.909u profit
    const legA: SavedPickerLeg = {
      position: 1,
      id: 'leg_a',
      legId: 'leg_a',
      player: 'Connor McDavid',
      team: 'EDM',
      opp: 'CGY',
      market: 'points',
      side: 'OVER',
      line: 1.5,
      sportsbook: 'BookA',
      odds: -110,
      decimalPrice: 1.909,
      modelProb: 0.62,
      breakEvenProb: 0.524,
      edgeBreakEven: 9.6,
      edge: 9.6,
      ev: 0.18,
      inputs: 'REAL',
      availability: 'ACTIVE',
      result: null,
      actual: null,
      unitProfit: null
    };

    // User B locked at +110 (decimal 2.100) -> +1.100u profit
    const legB: SavedPickerLeg = {
      position: 1,
      id: 'leg_b',
      legId: 'leg_b',
      player: 'Connor McDavid',
      team: 'EDM',
      opp: 'CGY',
      market: 'points',
      side: 'OVER',
      line: 1.5,
      sportsbook: 'BookB',
      odds: +110,
      decimalPrice: 2.100,
      modelProb: 0.62,
      breakEvenProb: 0.476,
      edgeBreakEven: 14.4,
      edge: 14.4,
      ev: 0.302,
      inputs: 'REAL',
      availability: 'ACTIVE',
      result: null,
      actual: null,
      unitProfit: null
    };

    // User C bet line 2.5 OVER at +210 (decimal 3.100) -> LOST with actual 2
    const legC: SavedPickerLeg = {
      position: 1,
      id: 'leg_c',
      legId: 'leg_c',
      player: 'Connor McDavid',
      team: 'EDM',
      opp: 'CGY',
      market: 'points',
      side: 'OVER',
      line: 2.5,
      sportsbook: 'BookC',
      odds: +210,
      decimalPrice: 3.100,
      modelProb: 0.42,
      breakEvenProb: 0.323,
      edgeBreakEven: 9.7,
      edge: 9.7,
      ev: 0.302,
      inputs: 'REAL',
      availability: 'ACTIVE',
      result: null,
      actual: null,
      unitProfit: null
    };

    const outcome: OfficialPlayerOutcome = {
      actual: 2,
      dnp: false,
      minutes: 22,
      isFinal: true
    };

    const gradeA = gradeContractLeg(legA, outcome);
    const gradeB = gradeContractLeg(legB, outcome);
    const gradeC = gradeContractLeg(legC, outcome);

    assert.equal(gradeA.result, 'HIT');
    assert.equal(gradeB.result, 'HIT');
    assert.equal(gradeA.actual, 2);
    assert.equal(gradeB.actual, 2);

    // Distinct unit profits calculated from locked prices
    assert.equal(gradeA.unitProfit, 0.909);
    assert.equal(gradeB.unitProfit, 1.1);

    // Leg C on alternate line 2.5 correctly graded independently as MISS
    assert.equal(gradeC.result, 'MISS');
    assert.equal(gradeC.unitProfit, -1.0);
  });

  it('4. Confirmed zero (UNDER 0.5 with actual 0 is HIT), DNP void, missing stat pending, push cases, conflict audit', () => {
    // 4a. Bourque contract regression test: UNDER 0.5 with actual 0 is HIT
    const bourqueLeg: SavedPickerLeg = {
      position: 1,
      id: 'bourque_pts',
      legId: 'bourque_pts_under',
      player: 'Mavrik Bourque',
      team: 'DAL',
      opp: 'COL',
      market: 'points',
      side: 'UNDER',
      line: 0.5,
      sportsbook: 'DraftKings',
      odds: -140,
      decimalPrice: 1.714,
      modelProb: 0.65,
      breakEvenProb: 0.583,
      edgeBreakEven: 6.7,
      edge: 6.7,
      ev: 0.114,
      inputs: 'REAL',
      availability: 'ACTIVE',
      result: null,
      actual: null,
      unitProfit: null
    };

    const bourqueOutcome: OfficialPlayerOutcome = {
      actual: 0,
      dnp: false,
      minutes: 11,
      isFinal: true
    };

    const bourqueGrade = gradeContractLeg(bourqueLeg, bourqueOutcome);
    assert.equal(bourqueGrade.result, 'HIT', 'UNDER 0.5 with confirmed 0 actual must be a HIT');
    assert.equal(bourqueGrade.actual, 0);
    assert.equal(bourqueGrade.unitProfit, 0.714);

    // Test auditGradeConflict flags discrepancy if result was mistakenly recorded as LOST
    const conflict = auditGradeConflict({
      player: 'Mavrik Bourque',
      market: 'points',
      side: 'UNDER',
      line: 0.5,
      actual: 0,
      result: 'LOST'
    });
    assert.equal(conflict.hasConflict, true);
    assert.equal(conflict.expectedResult, 'HIT');
    assert.ok(conflict.reason?.includes('contract math indicates WIN'));

    // 4b. Confirmed DNP is VOID (unit profit 0.0)
    const dnpOutcome: OfficialPlayerOutcome = {
      dnp: true,
      minutes: 0,
      isFinal: true
    };
    const dnpGrade = gradeContractLeg(bourqueLeg, dnpOutcome);
    assert.equal(dnpGrade.result, 'VOID');
    assert.equal(dnpGrade.unitProfit, 0.0);

    // 4c. Missing stat stays PENDING
    const missingOutcome: OfficialPlayerOutcome = {
      actual: null,
      dnp: false,
      isFinal: true
    };
    const pendingGrade = gradeContractLeg(bourqueLeg, missingOutcome);
    assert.equal(pendingGrade.result, 'PENDING');
    assert.equal(pendingGrade.unitProfit, null);

    // 4d. Push case (integer line, actual == line)
    const pushLeg = { ...bourqueLeg, line: 1.0, side: 'OVER' as const };
    const pushOutcome: OfficialPlayerOutcome = {
      actual: 1.0,
      dnp: false,
      minutes: 15,
      isFinal: true
    };
    const pushGrade = gradeContractLeg(pushLeg, pushOutcome);
    assert.equal(pushGrade.result, 'PUSH');
    assert.equal(pushGrade.unitProfit, 0.0);
  });

  it('5. Focused EDGE returns <= 10 plays, deterministic ranking by EV then model %, deduplicates alternate lines/books', () => {
    // Generate 15 candidate plays
    const candidatePlays: any[] = [];
    for (let i = 1; i <= 15; i++) {
      candidatePlays.push({
        inputsSource:'REAL', availability:'ACTIVE',
        id: `p_${i}`,
        player: `Player ${i}`,
        team: `TM${i % 8}`,
        opp: `OP${i % 8}`,
        market: 'shots',
        side: 'OVER',
        line: 2.5,
        odds: -110 - i * 2, // odds -112 to -140
        pLean: 0.65 - i * 0.005, // 0.645 to 0.575
        edge: 10 - i * 0.3,
        hasOdds: true,
        hasMarket: true,
        modelMu: 3.2,
        form: {
          l5: { games: 5, hits: 4, hitRatePct: 80, avgStat: 3.4 },
          l10: { games: 10, hits: 8, hitRatePct: 80, avgStat: 3.3 },
          hasForm: true
        }
      });
    }

    // Add alternate line/book for Player 1 with lower EV
    candidatePlays.push({
      inputsSource:'REAL', availability:'ACTIVE',
      id: `p_1_alt`,
      player: `Player 1`,
      team: `TM1`,
      opp: `OP1`,
      market: 'shots',
      side: 'OVER',
      line: 3.5,
      odds: +150,
      pLean: 0.50, // lower prob
      edge: 8,
      hasOdds: true,
      hasMarket: true,
      modelMu: 3.2,
      form: {
        l5: { games: 5, hits: 4, hitRatePct: 80, avgStat: 3.4 },
        l10: { games: 10, hits: 8, hitRatePct: 80, avgStat: 3.3 },
        hasForm: true
      }
    });

    const focused = rankFocusedEdgePlays(candidatePlays, { maxJuice: 175, cap: 10, sport: 'nhl' });
    assert.ok(focused.length <= 10, 'Focused list must be capped at 10');
    assert.ok(focused.length > 0, 'Should find eligible focused plays');

    // Verify deduplication: Player 1 appears at most once
    const player1Matches = focused.filter(p => p.player === 'Player 1');
    assert.equal(player1Matches.length, 1, 'Alternate lines/books for same player/market must be deduplicated');

    // Verify deterministic ordering: EV descending
    for (let k = 0; k < focused.length - 1; k++) {
      const pricingCurr = calculateContractPricing(focused[k].pLean, focused[k].odds);
      const pricingNext = calculateContractPricing(focused[k + 1].pLean, focused[k + 1].odds);
      assert.ok(
        (pricingCurr.ev ?? 0) >= (pricingNext.ev ?? 0) - 1e-6,
        `Play at position ${k} must have EV >= play at position ${k + 1}`
      );
    }
  });

  it('6. Official parlay builds from morning snapshot; legs trace to morning copy; unavailable legs explain why', () => {
    const morningSnapLeg: SavedPickerLeg = {
      position: 1,
      id: 'leg_mcdavid',
      legId: 'leg_mcdavid_points',
      player: 'Connor McDavid',
      team: 'EDM',
      opp: 'VGK',
      market: 'points',
      side: 'OVER',
      line: 1.5,
      sportsbook: 'DraftKings',
      odds: -125,
      decimalPrice: 1.80,
      modelProb: 0.65,
      breakEvenProb: 0.556,
      edgeBreakEven: 9.4,
      edge: 9.4,
      ev: 0.17,
      inputs: 'REAL',
      availability: 'ACTIVE',
      result: null,
      actual: null,
      unitProfit: null
    };

    const morningDraisaitlLeg: SavedPickerLeg = {
      position: 2,
      id: 'leg_draisaitl',
      legId: 'leg_draisaitl_shots',
      player: 'Leon Draisaitl',
      team: 'EDM',
      opp: 'VGK',
      market: 'shots',
      side: 'OVER',
      line: 2.5,
      sportsbook: 'FanDuel',
      odds: -110,
      decimalPrice: 1.909,
      modelProb: 0.63,
      breakEvenProb: 0.524,
      edgeBreakEven: 10.6,
      edge: 10.6,
      ev: 0.203,
      inputs: 'REAL',
      availability: 'ACTIVE',
      result: null,
      actual: null,
      unitProfit: null
    };

    // Live afternoon board: McDavid line moved from 1.5 to 2.5!
    const liveCardRows: CardRow[] = [
      {
        id: 'live_mcdavid',
        date: '2026-12-05',
        capturedAt: Date.now(),
        gameId: 'EDM_VGK',
        market: 'points',
        playerId: 'mcdavid',
        name: 'Connor McDavid',
        team: 'EDM',
        opp: 'VGK',
        mu: 1.95,
        r: 3.5,
        line: 2.5, // Line moved!
        lean: 'OVER',
        pOver: 0.52,
        pm: 22,
        avg: 1.8,
        inputs: 'REAL',
        avail: 'ACTIVE',
        result: null,
        actual: null,
        minutes: null,
        err: null
      },
      {
        id: 'live_draisaitl',
        date: '2026-12-05',
        capturedAt: Date.now(),
        gameId: 'EDM_VGK',
        market: 'shots',
        playerId: 'draisaitl',
        name: 'Leon Draisaitl',
        team: 'EDM',
        opp: 'VGK',
        mu: 3.4,
        r: 4.0,
        line: 2.5, // Intact!
        lean: 'OVER',
        pOver: 0.63,
        pm: 21,
        avg: 3.2,
        inputs: 'REAL',
        avail: 'ACTIVE',
        result: null,
        actual: null,
        minutes: null,
        err: null
      }
    ];

    const availMcDavid = verifySnapshotLegAvailability(morningSnapLeg, liveCardRows);
    assert.equal(availMcDavid.available, false);
    assert.ok(availMcDavid.reason?.includes('Line moved from 1.5 to 2.5'), 'Must explain line move');

    const availDraisaitl = verifySnapshotLegAvailability(morningDraisaitlLeg, liveCardRows);
    assert.equal(availDraisaitl.available, true);

    const parlayLeg1 = legFromSnapshot(morningSnapLeg, 'snap_morning_1', 'nhl', '2026-12-05', availMcDavid);
    assert.equal(parlayLeg1.unavailableReason, availMcDavid.reason);
    assert.equal(parlayLeg1.snapshotId, 'snap_morning_1');

    // Real quotes: Ticket EV only calculated when real book price is entered
    const pricedNoQuote = priceTicket([parlayLeg1], 'edge', { bookAmerican: null });
    assert.equal(pricedNoQuote.ev, null, 'No EV without entered sportsbook quote');

    const pricedWithQuote = priceTicket([parlayLeg1], 'edge', { bookAmerican: 250 });
    assert.ok(pricedWithQuote.ev !== null, 'EV calculated when sportsbook quote is entered');
  });

  it('7. Unambiguous price and edge mathematics', () => {
    // Check standard -110 price
    const pricing110 = calculateContractPricing(0.60, -110);
    assert.ok(Math.abs((pricing110.decimalPrice ?? 0) - 1.909) < 0.001);
    assert.ok(Math.abs(pricing110.breakEvenProb - 0.5238) < 0.001);
    assert.ok(Math.abs(pricing110.edgeBreakEven - 7.62) < 0.05); // 60 - 52.38 = 7.62pp
    assert.ok(Math.abs((pricing110.ev ?? 0) - 0.145) < 0.005); // 0.60 * 1.909 - 1 = +0.145u

    // Check plus-money +120 price
    const pricingPlus = calculateContractPricing(0.55, 120);
    assert.ok(Math.abs((pricingPlus.decimalPrice ?? 0) - 2.20) < 0.001);
    assert.ok(Math.abs(pricingPlus.breakEvenProb - 0.4545) < 0.001);
    assert.ok(Math.abs(pricingPlus.edgeBreakEven - 9.55) < 0.05);
    assert.ok(Math.abs((pricingPlus.ev ?? 0) - 0.21) < 0.005); // 0.55 * 2.20 - 1 = +0.21u
  });

  it('8. Timezone formatting standardizes to PT, ET, CT, MT', () => {
    const fixedTs = new Date('2026-12-05T16:34:00.000Z').getTime();
    const formattedPT = formatLockTimeWithZone(fixedTs, 'America/Los_Angeles');
    assert.ok(formattedPT.includes('08:34'), `Should show 08:34 in PT: ${formattedPT}`);
    assert.ok(formattedPT.includes('PT'), `Should standardize zone to PT: ${formattedPT}`);

    const formattedET = formatLockTimeWithZone(fixedTs, 'America/New_York');
    assert.ok(formattedET.includes('11:34'), `Should show 11:34 in ET: ${formattedET}`);
    assert.ok(formattedET.includes('ET'), `Should standardize zone to ET: ${formattedET}`);
  });

});
