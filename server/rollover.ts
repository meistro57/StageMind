import type { ContextMode } from './context-contract.ts';

export type RolloverState = 'off' | 'armed' | 'transitioning' | 'exhausted' | 'failed';

export interface RolloverContext {
  now: number;
  stopped: boolean;
  muted: boolean;
  mode: string;
  productionId: string;
  contextMode: ContextMode;
}

export interface RolloverStatus {
  state: RolloverState;
  armed: boolean;
  consent: boolean;
  defaultOff: true;
  consentRequired: true;
  autoReconnectAllowed: boolean;
  handoffDue: boolean;
  productionId: string;
  contextMode: ContextMode;
  sessionCount: number;
  maxSessions: number;
  handoffCount: number;
  failureCount: number;
  activeSessionId: string | null;
  remainingSeconds: number | null;
  expiresInSeconds: number | null;
  dueAt: number | null;
  startedAt: number | null;
  lastSessionStartedAt: number | null;
  lastTurnCompletedAt: number | null;
  lastHandoffAt: number | null;
  handoffReason: string;
  lastError: string;
  sessionDeadlineSeconds: number;
  leadSeconds: number;
}

export interface RolloverOptions {
  now?: () => number;
  sessionDeadlineMs: number;
  leadMs?: number;
  maxSessions?: number;
  maxDurationMs?: number;
  maxFailures?: number;
  turnGraceMs?: number;
  productionId: string;
  contextMode: ContextMode;
}

export interface ArmInput {
  consent: boolean;
  maxSessions?: number;
  maxDurationMs?: number;
  now?: number;
}

export interface SessionStartedInput {
  sessionId: string;
  at?: number;
}

export interface HandoffInput {
  sessionId: string;
  context: Omit<RolloverContext, 'now'> & { now?: number };
}

export interface RolloverPolicy {
  arm(input: ArmInput): { ok: true; status: RolloverStatus } | { ok: false; error: string; status: RolloverStatus };
  disarm(reason?: string): RolloverStatus;
  sessionStarted(input: SessionStartedInput): { ok: boolean; error?: string; status: RolloverStatus };
  turnCompleted(at?: number): RolloverStatus;
  status(context: Omit<RolloverContext, 'now'> & { now?: number }): RolloverStatus;
  handoffDue(context: Omit<RolloverContext, 'now'> & { now?: number }): boolean;
  beginHandoff(input: HandoffInput): { ok: true; status: RolloverStatus } | { ok: false; error: string; status: RolloverStatus };
  sessionCreated(input: SessionStartedInput): { ok: true; status: RolloverStatus } | { ok: false; error: string; status: RolloverStatus };
  markFailure(reason: string, now?: number): RolloverStatus;
}

const DEFAULT_MAX_SESSIONS = 12;
const DEFAULT_MAX_DURATION_MS = 4 * 60 * 60 * 1000;
const DEFAULT_MAX_FAILURES = 2;
const DEFAULT_TURN_GRACE_MS = 2000;

export function createRolloverPolicy(options: RolloverOptions): RolloverPolicy {
  const now = options.now ?? Date.now;
  const leadMs = Math.max(1000, Math.min(options.leadMs ?? 20_000, Math.floor(options.sessionDeadlineMs / 2)));
  const maxDurationMs = Math.max(options.sessionDeadlineMs, options.maxDurationMs ?? DEFAULT_MAX_DURATION_MS);
  const maxFailures = Math.max(1, options.maxFailures ?? DEFAULT_MAX_FAILURES);
  const turnGraceMs = Math.max(0, options.turnGraceMs ?? DEFAULT_TURN_GRACE_MS);

  let state: RolloverState = 'off';
  let consent = false;
  let maxSessions = Math.max(1, options.maxSessions ?? DEFAULT_MAX_SESSIONS);
  let startedAt: number | null = null;
  let expiresAt: number | null = null;
  let activeSessionId: string | null = null;
  let sessionCount = 0;
  let handoffCount = 0;
  let failureCount = 0;
  let lastSessionStartedAt: number | null = null;
  let lastTurnCompletedAt: number | null = null;
  let lastHandoffAt: number | null = null;
  let dueAt: number | null = null;
  let handoffReason = '';
  let lastError = '';

  const current = (): number => now();

  const build = (context: Omit<RolloverContext, 'now'> & { now?: number }, handoffDue = false): RolloverStatus => {
    const at = context.now ?? current();
    const remainingSeconds =
      dueAt === null ? null : Math.max(0, Math.ceil((dueAt - at) / 1000));
    const expiresInSeconds =
      expiresAt === null ? null : Math.max(0, Math.ceil((expiresAt - at) / 1000));
    return {
      state,
      armed: state === 'armed' || state === 'transitioning',
      consent,
      defaultOff: true,
      consentRequired: true,
      autoReconnectAllowed:
        state === 'armed' && consent && activeSessionId !== null && at < (expiresAt ?? 0) && sessionCount < maxSessions,
      handoffDue,
      productionId: options.productionId,
      contextMode: options.contextMode,
      sessionCount,
      maxSessions,
      handoffCount,
      failureCount,
      activeSessionId,
      remainingSeconds,
      expiresInSeconds,
      dueAt,
      startedAt,
      lastSessionStartedAt,
      lastTurnCompletedAt,
      lastHandoffAt,
      handoffReason,
      lastError,
      sessionDeadlineSeconds: Math.round(options.sessionDeadlineMs / 1000),
      leadSeconds: Math.round(leadMs / 1000),
    };
  };

  const disarmState = (reason: string, nextState: RolloverState = 'off'): RolloverStatus => {
    state = nextState;
    activeSessionId = null;
    dueAt = null;
    handoffReason = reason;
    return build({
      now: current(),
      stopped: false,
      muted: false,
      mode: 'slides',
      productionId: options.productionId,
      contextMode: options.contextMode,
    });
  };

  const evaluate = (context: Omit<RolloverContext, 'now'> & { now?: number }): RolloverStatus => {
    const at = context.now ?? current();
    if (state === 'off' || state === 'failed' || state === 'exhausted') return build(context);
    if (expiresAt !== null && at >= expiresAt) return disarmState('duration limit reached', 'exhausted');
    if (sessionCount >= maxSessions) return disarmState('session limit reached', 'exhausted');
    if (context.stopped) return disarmState('emergency stop');
    if (context.muted) return disarmState('stage muted');
    if (context.mode !== 'slides') return disarmState(`stage mode ${context.mode}`);
    if (context.productionId !== options.productionId) return disarmState('production changed');
    if (context.contextMode !== options.contextMode) return disarmState('private/public mode changed');
    return build(context);
  };

  const arm = (input: ArmInput) => {
    const at = input.now ?? current();
    if (!input.consent) {
      const status = build({
        now: at,
        stopped: false,
        muted: false,
        mode: 'slides',
        productionId: options.productionId,
        contextMode: options.contextMode,
      });
      return { ok: false as const, error: 'Explicit consent is required to arm continuous voice.', status };
    }
    consent = true;
    maxSessions = Math.max(1, Math.min(999, Math.trunc(input.maxSessions ?? maxSessions)));
    state = 'armed';
    startedAt = at;
    expiresAt = at + maxDurationMs;
    activeSessionId = null;
    sessionCount = 0;
    handoffCount = 0;
    failureCount = 0;
    lastSessionStartedAt = null;
    lastTurnCompletedAt = null;
    lastHandoffAt = null;
    dueAt = at + options.sessionDeadlineMs - leadMs;
    handoffReason = '';
    lastError = '';
    return {
      ok: true as const,
      status: build({
        now: at,
        stopped: false,
        muted: false,
        mode: 'slides',
        productionId: options.productionId,
        contextMode: options.contextMode,
      }),
    };
  };

  const sessionStarted = (input: SessionStartedInput) => {
    const at = input.at ?? current();
    if (state !== 'armed' && state !== 'transitioning') {
      const status = build({
        now: at,
        stopped: false,
        muted: false,
        mode: 'slides',
        productionId: options.productionId,
        contextMode: options.contextMode,
      });
      return { ok: false, error: 'Continuous voice is not armed.', status };
    }
    if (activeSessionId === input.sessionId) {
      return {
        ok: true,
        status: build({
          now: at,
          stopped: false,
          muted: false,
          mode: 'slides',
          productionId: options.productionId,
          contextMode: options.contextMode,
        }),
      };
    }
    if (activeSessionId !== null) {
      const status = build({
        now: at,
        stopped: false,
        muted: false,
        mode: 'slides',
        productionId: options.productionId,
        contextMode: options.contextMode,
      });
      return { ok: false, error: 'Another provider session is still active.', status };
    }
    activeSessionId = input.sessionId;
    sessionCount += 1;
    lastSessionStartedAt = at;
    dueAt = at + options.sessionDeadlineMs - leadMs;
    state = 'armed';
    lastError = '';
    return {
      ok: true,
      status: build({
        now: at,
        stopped: false,
        muted: false,
        mode: 'slides',
        productionId: options.productionId,
        contextMode: options.contextMode,
      }),
    };
  };

  const sessionCreated = (input: SessionStartedInput) => {
    const at = input.at ?? current();
    if (state !== 'transitioning' && state !== 'armed') {
      return {
        ok: false as const,
        error: 'Continuous voice is not transitioning.',
        status: build({
          now: at,
          stopped: false,
          muted: false,
          mode: 'slides',
          productionId: options.productionId,
          contextMode: options.contextMode,
        }),
      };
    }
    activeSessionId = input.sessionId;
    sessionCount += 1;
    lastSessionStartedAt = at;
    dueAt = at + options.sessionDeadlineMs - leadMs;
    state = 'armed';
    lastError = '';
    return {
      ok: true as const,
      status: build({
        now: at,
        stopped: false,
        muted: false,
        mode: 'slides',
        productionId: options.productionId,
        contextMode: options.contextMode,
      }),
    };
  };

  const status = (context: Omit<RolloverContext, 'now'> & { now?: number }) => {
    const evaluated = evaluate(context);
    if (!evaluated.armed) return evaluated;
    const at = context.now ?? current();
    const due = handoffDueInternal(context);
    return build(context, due);
  };

  const handoffDueInternal = (context: Omit<RolloverContext, 'now'> & { now?: number }): boolean => {
    const at = context.now ?? current();
    if (state !== 'armed') return false;
    if (activeSessionId === null || dueAt === null) return false;
    if (at < dueAt) return false;
    if (at < dueAt + turnGraceMs && (lastTurnCompletedAt ?? 0) < dueAt) return false;
    return true;
  };

  const handoffDue = (context: Omit<RolloverContext, 'now'> & { now?: number }): boolean => {
    const evaluated = evaluate(context);
    if (!evaluated.armed) return false;
    return handoffDueInternal(context);
  };

  const beginHandoff = (input: HandoffInput) => {
    const evaluated = evaluate(input.context);
    if (!evaluated.armed) return { ok: false as const, error: evaluated.handoffReason || 'Continuous voice is not armed.', status: evaluated };
    if (state === 'transitioning') return { ok: false as const, error: 'A handoff is already in progress.', status: evaluated };
    if (activeSessionId === null || input.sessionId !== activeSessionId)
      return { ok: false as const, error: 'That session is stale or not active.', status: evaluated };
    const at = input.context.now ?? current();
    if (!handoffDueInternal(input.context))
      return { ok: false as const, error: 'The planned handoff is not due yet.', status: evaluated };
    state = 'transitioning';
    handoffCount += 1;
    lastHandoffAt = at;
    handoffReason = 'planned provider deadline rollover';
    return { ok: true as const, status: build(input.context, true) };
  };

  const markFailure = (reason: string, at = current()): RolloverStatus => {
    failureCount += 1;
    lastError = reason;
    handoffReason = 'rollover failed';
    state = failureCount >= maxFailures ? 'failed' : 'off';
    activeSessionId = null;
    dueAt = null;
    return build({
      now: at,
      stopped: false,
      muted: false,
      mode: 'slides',
      productionId: options.productionId,
      contextMode: options.contextMode,
    });
  };

  return {
    arm,
    disarm: (reason = 'disarmed by operator') => disarmState(reason),
    sessionStarted,
    sessionCreated,
    turnCompleted: (at = current()) => {
      lastTurnCompletedAt = at;
      return build({
        now: at,
        stopped: false,
        muted: false,
        mode: 'slides',
        productionId: options.productionId,
        contextMode: options.contextMode,
      });
    },
    status,
    handoffDue,
    beginHandoff,
    markFailure,
  };
}
