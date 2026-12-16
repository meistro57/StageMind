import {
  MAX_OPEN_QUESTIONS,
  MAX_DECISIONS,
  byteSize,
  composeFollowUpDraft,
  createId,
  emptyCheckpoint,
  enforceCheckpointBounds,
  mergeStatements,
  mergeTurns,
  normaliseProductionId,
  sanitiseText,
  type Checkpoint,
  type ContextMode,
  type IdOptions,
  type IncomingStatement,
  type IncomingTurn,
  type SceneReference,
} from './context-contract.ts';
import { buildRehydrationBriefing, estimateTokens, type RecallRecord } from './context-builder.ts';
import type { CheckpointStore } from './checkpoint-store.ts';
import type { PlanBriefing } from './presentation-plan.ts';

export interface ContinuityCheckpointInput {
  turns?: IncomingTurn[];
  decisions?: IncomingStatement[];
  openQuestions?: IncomingStatement[];
  summary?: string;
  providerGenerationId?: string;
  generationId?: string;
  reason?: string;
  scene?: SceneReference | null;
}

export interface ContinuityDeps {
  store: CheckpointStore;
  mode: ContextMode;
  production: { id: string; title?: string };
  now?: () => number;
  idOptions?: IdOptions;
  plan?: () => PlanBriefing | null;
  scene?: () => SceneReference | null;
  budgetChars?: number;
  recall?: (checkpoint: Checkpoint) => Promise<RecallRecord[]>;
  liveCanvas?: () => { revision: number; summary: string; intent: string } | null;
  webStage?: () => { revision: number; activePageId: string; activePageTitle: string; pageCount: number; summary: string } | null;
  retentionDefault?: boolean;
}

export type ContinuityState = 'idle' | 'retained' | 'handed_off' | 'resume_armed' | 'resumed';

export interface ContinuityStatus {
  enabled: true;
  handoffState: ContinuityState;
  store: CheckpointStore['kind'];
  mode: ContextMode;
  productionId: string;
  productionTitle?: string;
  retentionEnabled: boolean;
  checkpoint: {
    exists: boolean;
    revision: number;
    ageSeconds: number | null;
    generationId: string | null;
    turnCount: number;
    decisionCount: number;
    openQuestionCount: number;
    estimatedContextChars: number;
    estimatedTokens: number;
    estimateLabel: 'estimated';
    scene: SceneReference | null;
  };
  resumeReady: boolean;
  handoffReason?: string;
  pendingGenerationId?: string;
  lastError?: string;
  autoReconnect: false;
  requiresOperatorConsent: true;
  notes: { available: boolean; consentRequired: true };
}

export interface PendingResume {
  generationId: string;
  injectionId: string;
  briefing: string;
  usedChars: number;
  budgetChars: number;
  estimatedTokens: number;
  estimateLabel: 'estimated';
  degraded: boolean;
  omitted: string[];
  delivered?: boolean;
}

export interface Continuity {
  status(): Promise<ContinuityStatus>;
  setRetention(enabled: boolean): Promise<ContinuityStatus>;
  checkpoint(input: ContinuityCheckpointInput): Promise<{ stored: boolean; reason?: string; status: ContinuityStatus }>;
  handoff(reason: string): Promise<ContinuityStatus>;
  resume(): Promise<
    | (PendingResume & { ok: true; status: ContinuityStatus })
    | { ok: false; reason: string; status: ContinuityStatus }
  >;
  takeOpening(): Promise<PendingResume | null>;
  ack(injectionId: string): Promise<{ ok: boolean; reason?: string }>;
  clear(): Promise<ContinuityStatus>;
  saveNotes(input: { text: string; consent: boolean; followUp?: boolean }): Promise<
    | { ok: true; followUpDraft?: string; status: ContinuityStatus }
    | { ok: false; reason: string; status: ContinuityStatus }
  >;
  view(): Promise<{
    meetingNotes: string;
    followUpDraft: string;
    decisions: string[];
    openQuestions: string[];
  }>;
  setProduction(input: { id: string; title?: string }): Promise<ContinuityStatus>;
}

export interface GenerationEvent {
  generationId: string;
  sequence?: number;
  eventId?: string;
}

export function createGenerationFence() {
  let current: string | null = null;
  let sequence = 0;
  const seen = new Set<string>();
  return {
    begin(generationId: string) {
      current = generationId;
      sequence = 0;
      seen.clear();
    },
    current() {
      return current;
    },
    accept(event: GenerationEvent): { accepted: boolean; reason?: 'stale_generation' | 'duplicate' | 'out_of_order'; gap?: boolean } {
      if (!current || event.generationId !== current) return { accepted: false, reason: 'stale_generation' };
      if (event.eventId) {
        if (seen.has(event.eventId)) return { accepted: false, reason: 'duplicate' };
        seen.add(event.eventId);
      }
      if (event.sequence !== undefined) {
        if (event.sequence <= sequence)
          return { accepted: false, reason: event.sequence === sequence ? 'duplicate' : 'out_of_order' };
        const gap = event.sequence > sequence + 1;
        sequence = event.sequence;
        return { accepted: true, gap };
      }
      return { accepted: true };
    },
  };
}

function statusFrom(
  deps: ContinuityDeps,
  checkpoint: Checkpoint | null,
  retentionEnabled: boolean,
  pending: PendingResume | null,
  handoffReason: string | undefined,
  lastError: string | undefined,
  handoffState: ContinuityState,
): ContinuityStatus {
  const now = (deps.now ?? Date.now)();
  const estimatedChars = checkpoint ? byteSize(checkpoint) : 0;
  const hasContent = Boolean(
    checkpoint &&
      (checkpoint.turns.length > 0 ||
        checkpoint.decisions.length > 0 ||
        checkpoint.openQuestions.length > 0 ||
        checkpoint.summary),
  );
  return {
    enabled: true,
    handoffState,
    store: deps.store.kind,
    mode: deps.mode,
    productionId: deps.production.id,
    ...(deps.production.title ? { productionTitle: deps.production.title } : {}),
    retentionEnabled,
    checkpoint: {
      exists: checkpoint !== null,
      revision: checkpoint?.revision ?? 0,
      ageSeconds: checkpoint ? Math.max(0, Math.round((now - checkpoint.updatedAt) / 1000)) : null,
      generationId: checkpoint?.generationId ?? null,
      turnCount: checkpoint?.turns.length ?? 0,
      decisionCount: checkpoint?.decisions.length ?? 0,
      openQuestionCount: checkpoint?.openQuestions.length ?? 0,
      estimatedContextChars: estimatedChars,
      estimatedTokens: estimateTokens(estimatedChars),
      estimateLabel: 'estimated',
      scene: checkpoint?.scene ?? null,
    },
    resumeReady: Boolean(checkpoint && retentionEnabled && hasContent),
    ...(checkpoint?.handoff?.reason ?? handoffReason
      ? { handoffReason: checkpoint?.handoff?.reason ?? handoffReason }
      : {}),
    ...(pending ? { pendingGenerationId: pending.generationId } : {}),
    ...(lastError ? { lastError } : {}),
    autoReconnect: false,
    requiresOperatorConsent: true,
    notes: { available: true, consentRequired: true },
  };
}

export function createContinuity(deps: ContinuityDeps): Continuity {
  const now = deps.now ?? Date.now;
  let retentionOverride: boolean | null = null;
  let pending: PendingResume | null = null;
  let lastHandoffReason: string | undefined;
  let lastError: string | undefined;
  let handoffState: ContinuityState = 'idle';
  const currentGeneration = () => createId('gen', deps.idOptions);

  const read = async (): Promise<{ checkpoint: Checkpoint | null; problem?: string }> => {
    const result = await deps.store.read(deps.mode, deps.production.id);
    if (result.problem) {
      lastError = result.problem.message;
      return { checkpoint: null, problem: result.problem.message };
    }
    return { checkpoint: result.checkpoint };
  };

  const retentionFor = (checkpoint: Checkpoint | null): boolean =>
    retentionOverride ?? checkpoint?.retention.enabled ?? deps.retentionDefault ?? false;

  const status = async (): Promise<ContinuityStatus> => {
    const { checkpoint } = await read();
    return statusFrom(deps, checkpoint, retentionFor(checkpoint), pending, lastHandoffReason, lastError, handoffState);
  };

  const saveWithRetry = async (
    build: (current: Checkpoint | null) => Checkpoint,
  ): Promise<{ ok: boolean; checkpoint?: Checkpoint; reason?: string }> => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const { checkpoint: current } = await read();
      const next = enforceCheckpointBounds(build(current));
      const result = await deps.store.write(next, current?.revision ?? 0);
      if (result.ok) {
        lastError = undefined;
        return { ok: true, checkpoint: result.checkpoint };
      }
      if (result.reason !== 'conflict') {
        lastError = result.message;
        return { ok: false, reason: result.reason };
      }
    }
    lastError = 'Checkpoint could not be saved after concurrent updates.';
    return { ok: false, reason: 'conflict' };
  };

  const setRetention = async (enabled: boolean): Promise<ContinuityStatus> => {
    retentionOverride = enabled;
    const { checkpoint } = await read();
    if (checkpoint || enabled) {
      await saveWithRetry((current) => {
        const base =
          current ??
          emptyCheckpoint({
            mode: deps.mode,
            productionId: deps.production.id,
            ...(deps.production.title ? { productionTitle: deps.production.title } : {}),
            generationId: currentGeneration(),
            now: now(),
          });
        return {
          ...base,
          retention: {
            enabled,
            ...(enabled ? { consentedAt: now() } : base.retention.consentedAt ? { consentedAt: base.retention.consentedAt } : {}),
          },
          updatedAt: now(),
        };
      });
    }
    return status();
  };

  const checkpoint = async (input: ContinuityCheckpointInput) => {
    const { checkpoint: current } = await read();
    if (!retentionFor(current)) {
      return {
        stored: false,
        reason: 'retention_off',
        status: statusFrom(deps, current, false, pending, lastHandoffReason, lastError, handoffState),
      };
    }
    const generationId = input.generationId ?? input.providerGenerationId ?? current?.generationId ?? currentGeneration();
    const outcome = await saveWithRetry((base) => {
      const existing =
        base ??
        emptyCheckpoint({
          mode: deps.mode,
          productionId: deps.production.id,
          ...(deps.production.title ? { productionTitle: deps.production.title } : {}),
          generationId,
          now: now(),
          retention: { enabled: true, consentedAt: now() },
        });
      const mergedTurns = mergeTurns(existing, input.turns ?? [], {
        now: now(),
        generationId,
        idOptions: deps.idOptions,
      });
      const mergedDecisions = mergeStatements(existing.decisions, input.decisions ?? [], 'decision', {
        now: now(),
        limit: MAX_DECISIONS,
        idOptions: deps.idOptions,
      });
      const mergedQuestions = mergeStatements(existing.openQuestions, input.openQuestions ?? [], 'question', {
        now: now(),
        limit: MAX_OPEN_QUESTIONS,
        idOptions: deps.idOptions,
      });
      const scene = input.scene === undefined ? deps.scene?.() ?? existing.scene : input.scene;
      return {
        ...existing,
        generationId,
        sequence: mergedTurns.sequence,
        turns: mergedTurns.turns,
        decisions: mergedDecisions.records,
        openQuestions: mergedQuestions.records,
        ...(input.summary !== undefined ? { summary: sanitiseText(input.summary, 4000) } : {}),
        ...(scene ? { scene: { ...scene, capturedAt: scene.capturedAt || now() } } : { scene: null }),
        retention: { enabled: true, consentedAt: existing.retention.consentedAt ?? now() },
        updatedAt: now(),
      };
    });
    if (outcome.ok && handoffState === 'idle') handoffState = 'retained';
    const latest = await status();
    return outcome.ok
      ? { stored: true, status: latest }
      : { stored: false, reason: outcome.reason ?? 'io', status: { ...latest, lastError: lastError ?? latest.lastError } };
  };

  const handoff = async (reason: string): Promise<ContinuityStatus> => {
    lastHandoffReason = sanitiseText(reason, 200) || 'unspecified';
    handoffState = 'handed_off';
    const { checkpoint: current } = await read();
    if (current) {
      await saveWithRetry((base) => {
        const existing = base ?? current;
        return {
          ...existing,
          handoff: { reason: lastHandoffReason!, at: now(), fromGenerationId: existing.generationId },
          updatedAt: now(),
        };
      });
    }
    return status();
  };

  const resume = async () => {
    const { checkpoint: current, problem } = await read();
    if (!current) {
      return {
        ok: false as const,
        reason: problem ?? 'no_checkpoint',
        status: statusFrom(deps, null, retentionFor(null), pending, lastHandoffReason, lastError, handoffState),
      };
    }
    if (!retentionFor(current)) {
      return {
        ok: false as const,
        reason: 'retention_off',
        status: statusFrom(deps, current, false, pending, lastHandoffReason, lastError, handoffState),
      };
    }
    const hasContent =
      current.turns.length > 0 ||
      current.decisions.length > 0 ||
      current.openQuestions.length > 0 ||
      Boolean(current.summary);
    if (!hasContent) {
      return {
        ok: false as const,
        reason: 'no_retained_content',
        status: statusFrom(deps, current, true, pending, lastHandoffReason, lastError, handoffState),
      };
    }
    let recall: RecallRecord[] | undefined;
    if (deps.recall) {
      try {
        recall = await deps.recall(current);
      } catch {
        recall = undefined;
      }
    }
    const plan = deps.plan?.() ?? null;
    const briefing = buildRehydrationBriefing({
      mode: deps.mode,
      checkpoint: current,
      plan,
      ...(recall ? { recall } : {}),
      ...(deps.liveCanvas?.() ? { liveCanvas: deps.liveCanvas() } : {}),
      ...(deps.webStage?.() ? { webStage: deps.webStage() } : {}),
      ...(deps.budgetChars ? { budgetChars: deps.budgetChars } : {}),
    });
    const generationId = currentGeneration();
    const injectionId = createId('inject', deps.idOptions);
    handoffState = 'resume_armed';
    pending = {
      generationId,
      injectionId,
      briefing: briefing.text,
      usedChars: briefing.usedChars,
      budgetChars: briefing.budgetChars,
      estimatedTokens: briefing.estimatedTokens,
      estimateLabel: briefing.estimateLabel,
      degraded: briefing.degraded,
      omitted: briefing.omitted,
    };
    const outcome = await saveWithRetry((base) => {
      const existing = base ?? current;
      return {
        ...existing,
        generationId,
        handoff: {
          reason: lastHandoffReason ?? 'operator resume',
          at: now(),
          fromGenerationId: current.generationId,
          toGenerationId: generationId,
        },
        updatedAt: now(),
      };
    });
    const latest = await status();
    if (!outcome.ok) {
      pending = null;
      return { ok: false as const, reason: outcome.reason ?? 'io', status: { ...latest, lastError: lastError ?? latest.lastError } };
    }
    return { ok: true as const, ...pending, status: latest };
  };

  const takeOpening = async (): Promise<PendingResume | null> => {
    if (!pending || pending.delivered) return null;
    const opening = pending;
    pending = { ...pending, delivered: true };
    handoffState = 'resumed';
    return opening;
  };

  const ack = async (injectionId: string) => {
    if (!pending || pending.injectionId !== injectionId) return { ok: false, reason: 'unknown_injection' };
    pending = { ...pending, delivered: true };
    return { ok: true };
  };

  const clear = async (): Promise<ContinuityStatus> => {
    const result = await deps.store.delete(deps.mode, deps.production.id);
    pending = null;
    lastHandoffReason = undefined;
    handoffState = 'idle';
    if (result.error) lastError = result.error;
    else lastError = undefined;
    return statusFrom(deps, null, retentionOverride ?? deps.retentionDefault ?? false, null, undefined, lastError, handoffState);
  };

  const saveNotes = async (input: { text: string; consent: boolean; followUp?: boolean }) => {
    if (!input.consent)
      return { ok: false as const, reason: 'consent_required', status: await status() };
    const { checkpoint: current } = await read();
    if (!retentionFor(current))
      return { ok: false as const, reason: 'retention_off', status: await status() };
    const text = sanitiseText(input.text, 8000);
    let followUpDraft: string | undefined;
    const outcome = await saveWithRetry((base) => {
      const existing =
        base ??
        emptyCheckpoint({
          mode: deps.mode,
          productionId: deps.production.id,
          ...(deps.production.title ? { productionTitle: deps.production.title } : {}),
          generationId: currentGeneration(),
          now: now(),
          retention: { enabled: true, consentedAt: now() },
        });
      const next: Checkpoint = {
        ...existing,
        ...(text ? { meetingNotes: { text, consent: true as const, updatedAt: now() } } : { meetingNotes: undefined }),
        retention: { enabled: true, consentedAt: existing.retention.consentedAt ?? now() },
        updatedAt: now(),
      };
      if (input.followUp) {
        followUpDraft = composeFollowUpDraft(next);
        next.followUpDraft = followUpDraft;
      }
      return next;
    });
    const latest = await status();
    return outcome.ok
      ? { ok: true as const, ...(followUpDraft ? { followUpDraft } : {}), status: latest }
      : { ok: false as const, reason: outcome.reason ?? 'io', status: latest };
  };

  const setProduction = async (input: { id: string; title?: string }): Promise<ContinuityStatus> => {
    deps.production = { id: input.id, ...(input.title ? { title: input.title } : {}) };
    pending = null;
    lastHandoffReason = undefined;
    lastError = undefined;
    retentionOverride = null;
    handoffState = 'idle';
    return status();
  };

  const view = async () => {
    const { checkpoint: current } = await read();
    return {
      meetingNotes: current?.meetingNotes?.text ?? '',
      followUpDraft: current?.followUpDraft ?? '',
      decisions: current?.decisions.map((record) => record.text) ?? [],
      openQuestions: current?.openQuestions.map((record) => record.text) ?? [],
    };
  };

  return { status, setRetention, checkpoint, handoff, resume, takeOpening, ack, clear, saveNotes, view, setProduction };
}

export function productionFrom(deckId: string, title?: string): { id: string; title?: string } {
  return { id: normaliseProductionId(deckId), ...(title ? { title } : {}) };
}
