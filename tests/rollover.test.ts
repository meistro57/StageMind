import test from 'node:test';
import assert from 'node:assert/strict';
import { createRolloverPolicy } from '../server/rollover.ts';

function makePolicy(overrides: Partial<Parameters<typeof createRolloverPolicy>[0]> = {}) {
  let clock = 1_800_000_000_000;
  const policy = createRolloverPolicy({
    now: () => clock,
    sessionDeadlineMs: 120_000,
    leadMs: 20_000,
    maxSessions: 4,
    maxDurationMs: 60 * 60 * 1000,
    productionId: 'prod-a',
    contextMode: 'private',
    turnGraceMs: 1000,
    ...overrides,
  });
  const context = (overrides: Record<string, unknown> = {}): Omit<import('../server/rollover.ts').RolloverContext, 'now'> => ({
    stopped: false,
    muted: false,
    mode: 'slides',
    productionId: 'prod-a',
    contextMode: 'private' as const,
    ...overrides,
  });
  return {
    policy,
    context,
    advance(ms: number) {
      clock += ms;
    },
    now: () => clock,
  };
}

test('continuous voice is off unless the operator gives explicit consent', () => {
  const { policy, context } = makePolicy();
  const off = policy.status(context());
  assert.equal(off.state, 'off');
  assert.equal(off.armed, false);
  assert.equal(off.consent, false);
  assert.equal(off.defaultOff, true);
  assert.equal(off.autoReconnectAllowed, false);
  const refused = policy.arm({ consent: false });
  assert.equal(refused.ok, false);
  assert.equal(refused.status.armed, false);
});

test('arming schedules a deadline-based handoff and the first session resets it', () => {
  const { policy, context, advance } = makePolicy();
  const armed = policy.arm({ consent: true, maxSessions: 4 });
  assert.equal(armed.ok, true);
  assert.equal(armed.status.state, 'armed');
  assert.equal(armed.status.consent, true);
  advance(5000);
  const started = policy.sessionStarted({ sessionId: 'sess-a' });
  assert.equal(started.ok, true);
  assert.equal(started.status.sessionCount, 1);
  assert.equal(started.status.activeSessionId, 'sess-a');
  assert.equal(started.status.dueAt, 1_800_000_000_000 + 5000 + 120_000 - 20_000);
  assert.equal(started.status.autoReconnectAllowed, true);
});

test('a due handoff needs one active generation and the matching session', () => {
  const { policy, context, advance } = makePolicy();
  policy.arm({ consent: true });
  policy.sessionStarted({ sessionId: 'sess-a' });
  advance(101_000);
  assert.equal(policy.handoffDue(context()), true);
  const stale = policy.beginHandoff({ sessionId: 'sess-old', context: context() });
  assert.equal(stale.ok, false);
  const due = policy.beginHandoff({ sessionId: 'sess-a', context: context() });
  assert.equal(due.ok, true);
  assert.equal(due.status.state, 'transitioning');
  const duplicate = policy.beginHandoff({ sessionId: 'sess-a', context: context() });
  assert.equal(duplicate.ok, false);
  const next = policy.sessionCreated({ sessionId: 'sess-b' });
  assert.equal(next.ok, true);
  assert.equal(next.status.sessionCount, 2);
  assert.equal(next.status.activeSessionId, 'sess-b');
  assert.equal(next.status.state, 'armed');
});

test('a duplicate session notification does not double-count', () => {
  const { policy } = makePolicy();
  policy.arm({ consent: true });
  policy.sessionStarted({ sessionId: 'sess-a' });
  const again = policy.sessionStarted({ sessionId: 'sess-a' });
  assert.equal(again.ok, true);
  assert.equal(again.status.sessionCount, 1);
  const other = policy.sessionStarted({ sessionId: 'sess-b' });
  assert.equal(other.ok, false);
  assert.match(other.error ?? '', /still active/);
});

test('STOP, mute, mode changes and production changes disarm without reconnecting', () => {
  const cases: Array<[string, Record<string, unknown>, RegExp]> = [
    ['stop', { stopped: true }, /emergency stop/],
    ['mute', { muted: true }, /muted/],
    ['mode', { mode: 'discuss' }, /mode discuss/],
    ['production', { productionId: 'prod-b' }, /production changed/],
    ['scope', { contextMode: 'public' }, /private\/public/],
  ];
  for (const [label, override, reason] of cases) {
    const { policy, context } = makePolicy();
    policy.arm({ consent: true });
    policy.sessionStarted({ sessionId: 'sess-a' });
    const status = policy.status(context(override));
    assert.equal(status.armed, false, label);
    assert.equal(status.autoReconnectAllowed, false, label);
    assert.match(status.handoffReason, reason, label);
    assert.equal(policy.handoffDue(context(override)), false, label);
  }
});

test('session and duration budgets stop the policy rather than spending without bound', () => {
  const { policy, context, advance } = makePolicy({ maxSessions: 2, maxDurationMs: 200_000 });
  policy.arm({ consent: true, maxSessions: 2 });
  policy.sessionStarted({ sessionId: 'sess-a' });
  advance(101_000);
  assert.equal(policy.beginHandoff({ sessionId: 'sess-a', context: context() }).ok, true);
  policy.sessionCreated({ sessionId: 'sess-b' });
  const exhausted = policy.status(context());
  assert.equal(exhausted.state, 'exhausted');
  assert.equal(exhausted.armed, false);
  assert.equal(exhausted.handoffReason, 'session limit reached');
  const { policy: timed, context: timedContext, advance: tick } = makePolicy({ maxDurationMs: 130_000 });
  timed.arm({ consent: true });
  tick(131_000);
  const expired = timed.status(timedContext());
  assert.equal(expired.state, 'exhausted');
  assert.match(expired.handoffReason, /duration limit/);
});

test('a failed rollover returns to explicit operator control', () => {
  const { policy, context } = makePolicy();
  policy.arm({ consent: true });
  policy.sessionStarted({ sessionId: 'sess-a' });
  const first = policy.markFailure('provider refused');
  assert.equal(first.state, 'off');
  assert.equal(first.armed, false);
  assert.match(first.lastError, /provider refused/);
  const second = policy.markFailure('uncertain creation response');
  assert.equal(second.state, 'failed');
  assert.equal(second.armed, false);
  assert.equal(policy.handoffDue(context()), false);
});
