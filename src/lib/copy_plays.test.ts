import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatCopiedPlaysBlock,
  formatPlayFormSegment,
  CopyablePlayItem
} from './copy_plays';
import { computePlayerCardForm } from './player_card_form';

test('copy_plays: Edge block includes full offline context + L5/L10 form and averages', () => {
  const form = computePlayerCardForm(
    [1, 0, 2, 1, 2, 3, 1, 2, 2, 2],
    2.5,
    'UNDER',
    { edge: 25.5, marketLabel: 'SOG' }
  );

  const plays: CopyablePlayItem[] = [
    {
      id: 'p1',
      player: 'Darren Raddysh',
      team: 'TOR',
      opp: 'COL',
      market: 'shots',
      marketLabel: 'Shots on Goal',
      side: 'UNDER',
      line: 2.5,
      odds: 110,
      prob: 0.731,
      edge: 25.5,
      ev: 0.5351,
      hasOdds: true,
      modelMu: 1.9,
      form,
      processScore: 10.78
    }
  ];

  const res = formatCopiedPlaysBlock({
    sportLabel: 'NHL',
    bucket: 'edge',
    plays,
    date: '2026-11-16',
    copiedAt: '07:45 AM'
  });

  assert.equal(res.count, 1);
  assert.equal(res.toast, 'Copied 1 edge play');
  assert.match(res.text, /^GATEKEEP — NHL EDGE PLAYS \| Date: 2026-11-16 \| Copied: 07:45 AM/m);
  assert.match(res.text, /Filters: High edge \+ model≥60% \+ form≥70% \(L5≥60%\)/);
  assert.match(
    res.text,
    /1\. Darren Raddysh \| TOR vs COL \| Shots on Goal UNDER 2\.5 \| \+110 \| Model 73\.1% \| Edge \+25\.5pp \| EV \+53\.5% \| μ 1\.90 \| L5: 100% \(avg 1\.2\) \| L10: 90% \(avg 1\.6\) \| Process 0\.78/
  );
  assert.match(res.text, /Count: 1 play$/);
});

test('copy_plays: Safe block uses SAFE PLAYS header, Safe threshold, negative edge sign, and preserves UI order', () => {
  const plays: CopyablePlayItem[] = [
    {
      id: 's1',
      player: 'Nikola Jokic',
      team: 'DEN',
      opp: 'LAL',
      market: 'pra',
      marketLabel: 'PRA',
      side: 'OVER',
      line: 47.5,
      odds: -150,
      prob: 0.642,
      edge: -1.2,
      ev: 0.069,
      hasOdds: true,
      modelMu: 50.4,
      form: computePlayerCardForm([55, 49, 51, 46, 52, 48, 50, 44, 53, 49], 47.5, 'OVER')
    },
    {
      id: 's2',
      player: 'CeeDee Lamb',
      team: 'DAL',
      opp: 'PHI',
      market: 'receptions',
      marketLabel: 'Receptions',
      side: 'OVER',
      line: 6.5,
      odds: -135,
      prob: 0.61,
      edge: 0.4,
      ev: 0.061,
      hasOdds: true,
      modelMu: 7.1,
      form: computePlayerCardForm([8, 7, 9, 6, 7, 8, 5, 7, 8, 6], 6.5, 'OVER')
    }
  ];

  const res = formatCopiedPlaysBlock({
    sportLabel: 'NBA',
    bucket: 'safe',
    plays,
    date: '2026-11-16',
    safeThreshold: 0.60,
    copiedAt: '08:00 AM'
  });

  assert.equal(res.count, 2);
  assert.equal(res.toast, 'Copied 2 safe plays');
  assert.match(res.text, /^GATEKEEP — NBA SAFE PLAYS \| Date: 2026-11-16 \| Copied: 08:00 AM/m);
  assert.match(res.text, /Filters: Model≥60% \+ form≥70% \(L5≥60%\), non-Edge/);
  assert.match(res.text, /1\. Nikola Jokic \| DEN vs LAL \| PRA OVER 47\.5 \| -150 \| Model 64\.2% \| Edge -1\.2pp \| EV \+6\.9% \| μ 50\.4 \| L5: 80% \(avg 50\.6\) \| L10: 80% \(avg 49\.7\)/);
  assert.match(res.text, /2\. CeeDee Lamb \| DAL vs PHI \| Receptions OVER 6\.5 \| -135/);
  assert.match(res.text, /Count: 2 plays$/);
});

test('copy_plays: missing form prints L5: — | L10: — without fabricating 0%', () => {
  assert.equal(formatPlayFormSegment(undefined), 'L5: — | L10: —');
  assert.equal(formatPlayFormSegment(computePlayerCardForm([], 1.5, 'OVER')), 'L5: — | L10: —');

  const res = formatCopiedPlaysBlock({
    sportLabel: 'MLB',
    bucket: 'edge',
    plays: [
      {
        player: 'Steven Kwan',
        team: 'CLE',
        opp: 'MIN',
        market: 'hits',
        marketLabel: '0.5 Hits',
        side: 'OVER',
        line: 0.5,
        odds: -180,
        prob: 0.72,
        edge: 7.7,
        ev: 0.12,
        hasOdds: true,
        modelMu: 1.05
      }
    ],
    date: '2026-11-16',
    copiedAt: '08:10 AM'
  });

  assert.match(res.text, /L5: — \| L10: —/);
  assert.doesNotMatch(res.text, /L5: 0%|L10: 0%/);
});

test('copy_plays: excludes unpriced / model-only rows and handles empty buckets cleanly', () => {
  const unpriced: CopyablePlayItem = {
    player: 'Model Only Skater',
    team: 'EDM',
    opp: 'CGY',
    market: 'shots',
    side: 'OVER',
    line: 2.5,
    odds: null,
    prob: 0.65,
    edge: 10.0,
    hasOdds: false
  };

  const edgeEmpty = formatCopiedPlaysBlock({
    sportLabel: 'NHL',
    bucket: 'edge',
    plays: [unpriced],
    date: '2026-11-16'
  });
  assert.equal(edgeEmpty.count, 0);
  assert.equal(edgeEmpty.text, 'No edge plays for 2026-11-16');
  assert.equal(edgeEmpty.toast, 'No edge plays for 2026-11-16');

  const safeEmpty = formatCopiedPlaysBlock({
    sportLabel: 'NFL',
    bucket: 'safe',
    plays: [],
    date: '2026-11-16'
  });
  assert.equal(safeEmpty.count, 0);
  assert.equal(safeEmpty.text, 'No safe plays for 2026-11-16');
  assert.equal(safeEmpty.toast, 'No safe plays for 2026-11-16');
});
