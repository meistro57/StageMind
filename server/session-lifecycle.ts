// Session lifecycle <-> checkpoint integration.
//
// This module is the seam between a *provider session* (a GPT-Live style voice
// session that comes and goes) and the *durable local checkpoint* built in
// slice 1. It owns exactly one responsibility: keep a per-production run of
// completed and interrupted turns folded into a checkpoint, and answer "what
// briefing does a freshly started session get?" — once, bounded, and from
// authoritative live state.
//
// Design rules it enforces (issue #21):
//   - The resume briefing is injected ONCE per session start, and only after the
//     session is live. Calling resume() twice for one session id returns the
//     briefing the first time and null afterwards.
//   - The live scene is authoritative. On resume we never restore a stale cue;
//     we hand the builder the live scene and let it state any disagreement.
//   - Turns are folded as they complete. A turn interrupted mid-flight is
//     recorded as interrupted (honestly), never as a completed fact.
//   - Late / duplicate / out-of-order turn events are deduped by sequence (the
//     checkpoint contract already guarantees this; this layer just routes).
//   - Retention is opt-in. Until the operator enables it, no checkpoint is
//     written and no resume briefing is produced from a stored one.
//   - No provider identity is claimed. We do not assume the provider keeps a
//     conversation; we never spend tokens or call the network here.
//
// Everything is injected: a clock, a store, a scene reader. That makes the
// fake-provider acceptance test deterministic and offline.

import {
  foldEvents,
  supersedes,
  emptyCheckpoint,
  type Checkpoint,
  type CheckpointNote,
  type CheckpointProvenance,
  type CheckpointScope,
  type CheckpointTurn,
  type SceneReference,
  type TurnStatus,
} from './checkpoint.ts';
import { buildContext, type BuiltContext, type LiveScene } from './context-builder.ts';
import { CheckpointStore } from './checkpoint-store.ts';

/** What a running session reports to the lifecycle manager as turns finish. */
export interface SessionTurnEvent {
  seq: number;
  role: 'operator' | 'assistant';
  text: string;
  status: TurnStatus;
  at: number;
}

/** What a running session reports for a decision/question it wants recorded. */
export interface SessionNoteEvent {
  seq: number;
  kind: 'decision' | 'question';
  text: string;
  at: number;
}

/** How a session is scoped. Private and public never share a checkpoint. */
export interface SessionScope {
  scope: CheckpointScope;
  productionId: string;
  productionRevision: number;
}

/** The resume decision returned when a session starts. */
export interface ResumeResult {
  /** The one bounded briefing to inject, or null when there is nothing to resume. */
  briefing: string | null;
  /** Whether the briefing was withheld because retention is off. */
  withheldForRetention: boolean;
  /** Honest note about limits (age, degradation, why nothing). */
  reason: string;
  /** The built context, for tests/telemetry. Null when no briefing. */
  context: BuiltContext | null;
}

export interface LifecycleOptions {
  store: CheckpointStore;
  /** Reads the *current* authoritative scene. Called at resume time, not cached. */
  readLiveScene: () => LiveScene;
  /** Monotonic-ish clock in ms. Injected so tests are deterministic. */
  now?: () => number;
  /** Initial scene reference for a brand-new checkpoint. */
  initialScene: SceneReference;
  /** Optional bounded summariser. Never called unless provided. */
  summarise?: (cp: Checkpoint) => { text: string; producedBy: string } | null;
}

const MS_PER_MINUTE = 60_000;

/**
 * Manages one production's session lifecycle. A single instance may be reused
 * across many provider sessions; it holds only the durable checkpoint (via the
 * store) plus a small per-session guard so a briefing is injected once.
 */
export class SessionLifecycle {
  private readonly store: CheckpointStore;
  private readonly readLiveScene: () => LiveScene;
  private readonly now: () => number;
  private readonly initialScene: SceneReference;
  private readonly summarise?: (cp: Checkpoint) => { text: string; producedBy: string } | null;

  /** Session ids that have already been handed their resume briefing. */
  private readonly resumed = new Set<string>();

  /** In-memory working checkpoint, mirrored to the store when retention allows. */
  private working: Checkpoint | null = null;

  constructor(opts: LifecycleOptions) {
    this.store = opts.store;
    this.readLiveScene = opts.readLiveScene;
    this.now = opts.now ?? (() => Date.now());
    this.initialScene = opts.initialScene;
    this.summarise = opts.summarise;
  }

  /** Whether the operator has consented to durable checkpoint retention. */
  retentionEnabled(): boolean {
    return this.store.isRetentionEnabled();
  }

  /** Operator consent toggle. Off (default) means nothing is persisted or resumed. */
  setRetention(enabled: boolean): void {
    this.store.setRetention(enabled);
  }

  private loadOrEmpty(scope: SessionScope): Checkpoint {
    if (this.working) return this.working;
    const loaded = this.store.load(scope.scope, scope.productionId);
    if (loaded.checkpoint && loaded.checkpoint.productionRevision === scope.productionRevision) {
      this.working = loaded.checkpoint;
    } else {
      this.working = emptyCheckpoint(
        scope.scope,
        scope.productionId,
        scope.productionRevision,
        this.initialScene,
        { source: 'session-lifecycle' },
        this.now(),
      );
    }
    return this.working;
  }

  /**
   * Fold a batch of finished turns (and/or notes) into the working checkpoint.
   * Idempotent per sequence number. When retention is on, the result is
   * persisted; when off, only the in-memory working copy advances (so a live
   * session still behaves, but nothing survives a restart).
   */
  recordTurns(
    scope: SessionScope,
    turns: readonly SessionTurnEvent[],
    notes: readonly SessionNoteEvent[] = [],
  ): Checkpoint {
    const base = this.loadOrEmpty(scope);
    const next = foldEvents(
      base,
      turns.map((t): CheckpointTurn => ({
        seq: t.seq,
        role: t.role,
        text: t.text,
        status: t.status,
        at: t.at,
      })),
      notes.map((n): CheckpointNote => ({ seq: n.seq, kind: n.kind, text: n.text, at: n.at })),
    );
    // A fold that changed nothing should not bump the generation.
    if (next.lastSeq === base.lastSeq && next.turns.length === base.turns.length) {
      return base;
    }
    const advanced: Checkpoint = {
      ...next,
      generation: base.generation + 1,
      capturedAt: this.now(),
    };
    // Old generation is `base`; only advance if the store agrees it is newer.
    if (this.store.isRetentionEnabled()) {
      if (!supersedes(advanced, base)) return base;
      this.store.save(advanced);
    }
    this.working = advanced;
    return advanced;
  }

  /**
   * Called when a provider session starts. Returns the ONE bounded briefing a
   * fresh session should receive, or a null briefing with a reason.
   *
   * - Retention off: withheld; the session runs unprimed (no surprise retention).
   * - No prior checkpoint: nothing to resume; reason says so.
   * - Prior checkpoint present: build a bounded briefing from the LIVE scene plus
   *   the checkpoint's turns/notes; inject once per session id.
   */
  resume(sessionId: string, scope: SessionScope): ResumeResult {
    if (this.resumed.has(sessionId)) {
      return {
        briefing: null,
        withheldForRetention: false,
        reason: 'already briefed this session; briefing is injected once',
        context: null,
      };
    }

    if (!this.store.isRetentionEnabled()) {
      this.resumed.add(sessionId);
      return {
        briefing: null,
        withheldForRetention: true,
        reason: 'retention is off (default); no stored context is used or created',
        context: null,
      };
    }

    const loaded = this.store.load(scope.scope, scope.productionId);
    if (!loaded.checkpoint) {
      // Nothing durable yet this production. Seed working from empty; brief nothing.
      this.working = emptyCheckpoint(
        scope.scope,
        scope.productionId,
        scope.productionRevision,
        this.initialScene,
        { source: 'session-lifecycle' },
        this.now(),
      );
      this.resumed.add(sessionId);
      return {
        briefing: null,
        withheldForRetention: false,
        reason: `no checkpoint to resume (${loaded.reason ?? 'absent'})`,
        context: null,
      };
    }

    const cp = loaded.checkpoint;
    if (cp.productionRevision !== scope.productionRevision) {
      // A production switch: the old checkpoint is for a different revision.
      // Do not resume across a revision; start clean and say so.
      this.working = null;
      this.resumed.add(sessionId);
      return {
        briefing: null,
        withheldForRetention: false,
        reason: `checkpoint is for revision ${cp.productionRevision}, session wants ${scope.productionRevision}; not resumed across a production switch`,
        context: null,
      };
    }

    this.working = cp;
    const live = this.readLiveScene();
    const summary = this.summarise ? this.summarise(cp) ?? undefined : undefined;
    const built = buildContext(cp, live, summary ? { summary } : {});

    const ageMin = Math.max(0, Math.round((this.now() - cp.capturedAt) / MS_PER_MINUTE));
    const degraded = built.degraded ? ' (context degraded to fit budget)' : '';
    this.resumed.add(sessionId);
    return {
      briefing: built.text,
      withheldForRetention: false,
      reason: `resumed from checkpoint captured ${ageMin} min ago; ${built.sections.join(', ')}${degraded}`,
      context: built,
    };
  }

  /** The current working checkpoint (for operator status / tests). */
  current(scope: SessionScope): Checkpoint {
    return this.loadOrEmpty(scope);
  }

  /** Operator "forget this production": clears disk and working copy. */
  forget(scope: SessionScope): boolean {
    this.working = null;
    return this.store.clear(scope.scope, scope.productionId);
  }

  /** Operator "forget this whole scope" (all productions in private, say). */
  forgetScope(scope: CheckpointScope): number {
    this.working = null;
    return this.store.clearScope(scope);
  }
}

/** A provenance block for a session that knows nothing about a provider. */
export function localProvenance(source = 'local-session'): CheckpointProvenance {
  return { source };
}
