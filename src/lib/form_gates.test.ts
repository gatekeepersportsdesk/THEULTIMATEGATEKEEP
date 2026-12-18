import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateMuClearance,
  evaluatePlayFormGate,
  extractFormLock,
  formLockToCardForm
} from './form_gates';
import { computePlayerCardForm } from './player_card_form';

test('form_gates: missing form logs are strictly rejected when enforceForm is active', () => {
  const emptyForm = computePlayerCardForm([], 2.5, 'OVER');
  const res = evaluatePlayFormGate({
    form: emptyForm,
    mu: 3.1,
    line: 2.5,
    side: 'OVER',
    enforceForm: true
  });
  assert.equal(res.passed, false);
  assert.equal(res.reason, 'No form logs');
});

test('form_gates: hard L5 < 60% floor rejects EVEN IF L10 >= 70% and μ is clear', () => {
  // Newest 5: only 2/5 hit (40% < 60%), older 5: 5/5 hit -> L10 = 70% >= 70%, L5 = 40% < 60%
  const logsNewestFirst = [1, 3, 2, 1, 3, 4, 4, 3, 5, 4];
  const form = computePlayerCardForm(logsNewestFirst, 2.5, 'OVER');
  assert.equal(form.l5.hitRatePct, 40);
  assert.equal(form.l10.hitRatePct, 70);

  const res = evaluatePlayFormGate({
    form,
    mu: 3.2,
    line: 2.5,
    side: 'OVER',
    enforceForm: true,
    strictMu: false
  });
  assert.equal(res.passed, false);
  assert.match(res.reason || '', /L5 40% < 60%/);
});

test('form_gates: soft μ check rejects Will-Smith-style O2.5 (μ=2.3) and U1.5 (μ=1.6)', () => {
  const clearMarginCheck1 = evaluateMuClearance(2.3, 2.5, 'OVER');
  assert.equal(clearMarginCheck1.isWrongSide, true);
  assert.equal(clearMarginCheck1.isThin, true);

  const clearMarginCheck2 = evaluateMuClearance(1.6, 1.5, 'UNDER');
  assert.equal(clearMarginCheck2.isWrongSide, true);
  assert.equal(clearMarginCheck2.isThin, true);

  // Even when L5=80% and L10=70%, μ on wrong side fails both bucket & strict modes
  const hotForm = computePlayerCardForm([3, 4, 3, 2, 3, 3, 1, 4, 2, 3], 2.5, 'OVER');
  assert.equal(hotForm.l5.hitRatePct, 80);
  assert.equal(hotForm.l10.hitRatePct, 70);

  const bucketFail = evaluatePlayFormGate({
    form: hotForm,
    mu: 2.3,
    line: 2.5,
    side: 'OVER',
    enforceForm: true,
    strictMu: false
  });
  assert.equal(bucketFail.passed, false);
  assert.match(bucketFail.reason || '', /wrong side/i);

  // Thin margin (μ = 2.65 on O2.5, diff = +0.15 < 0.22): rejected in strictMu mode (POTD/Parlay)
  const strictFail = evaluatePlayFormGate({
    form: hotForm,
    mu: 2.65,
    line: 2.5,
    side: 'OVER',
    enforceForm: true,
    strictMu: true
  });
  assert.equal(strictFail.passed, false);
  assert.match(strictFail.reason || '', /Soft μ/);
});

test('form_gates: strong L5 >=70% + L10 >=70% + clear μ passes and round-trips through FrozenFormLock', () => {
  const logsNewestFirst = [4, 3, 5, 3, 4, 2, 3, 4, 3, 5]; // L5=100%, L10=90% over 2.5
  const lock = extractFormLock(logsNewestFirst, 2.5, 'OVER');
  assert.ok(lock !== undefined);
  assert.equal(lock.l5Pct, 100);
  assert.equal(lock.l10Pct, 90);

  const restored = formLockToCardForm(lock);
  assert.ok(restored !== null);
  const res = evaluatePlayFormGate({
    form: restored,
    mu: 3.1,
    line: 2.5,
    side: 'OVER',
    enforceForm: true,
    strictMu: true
  });
  assert.equal(res.passed, true);
  assert.equal(res.bothStrong, true);
  assert.equal(res.reason, null);
});

test('form_gates: requireBothWindows rejects 60% L10 anchor (POTD only) while single-window allows it for Edge/Safe', () => {
  // Finnie-style UNDER 0.5 pts: newest 5 = 4/5 = 80% under 0.5, older 5 = 2/5 -> L10 = 6/10 = 60% (<70%)
  const logsNewestFirst = [0, 0, 1, 0, 0, 1, 0, 1, 0, 1];
  const form = computePlayerCardForm(logsNewestFirst, 0.5, 'UNDER');
  assert.equal(form.l5.hitRatePct, 80);
  assert.equal(form.l10.hitRatePct, 60);

  // Edge / Safe (requireBothWindows = false): clears L5 >= 70% & L5 >= 60%
  const edgeRes = evaluatePlayFormGate({
    form,
    mu: 0.32,
    line: 0.5,
    side: 'UNDER',
    requireBothWindows: false,
    enforceForm: true
  });
  assert.equal(edgeRes.passed, true);

  // POTD (requireBothWindows = true): fails because L10 = 60% < 70%
  const potdRes = evaluatePlayFormGate({
    form,
    mu: 0.32,
    line: 0.5,
    side: 'UNDER',
    requireBothWindows: true,
    enforceForm: true,
    strictMu: true
  });
  assert.equal(potdRes.passed, false);
  assert.match(potdRes.reason || '', /Requires L5 ≥70% & L10 ≥70%/);
});

