// Should this update proceed? Seven checks, seven named refusals.
//
// This module is pure: it takes facts and returns a decision. Gathering the
// facts (is the stage presenting? is the tree dirty?) belongs to the caller, so
// that the decision logic can be tested exhaustively without a git repo, a
// server, or a presentation.

export type GateRefusal =
  | 'stage_busy'
  | 'dirty_tree'
  | 'untrusted_source'
  | 'locked'
  | 'candidate_failed'
  | 'no_version_change';

export type GateDecision =
  | { ok: true }
  | { ok: false; reason: GateRefusal; detail?: string[] };

export interface GateInput {
  /**
   * True while the stage is actually presenting: the audience screen is on a
   * slide and the operator is driving it.
   */
  presenting: boolean;
  /** Paths from `git status --porcelain`, verbatim. Empty means clean. */
  dirtyPaths: string[];
  /** True when the lock file exists. */
  lockHeld: boolean;
  /** True when the configured remote is the trusted one. */
  sourceOk: boolean;
  /** Seconds since the stage last accepted a command. */
  stageIdleSeconds: number;
  /**
   * How quiet the stage must be before an update may start. Not zero: a slide
   * advanced two seconds ago means the room is watching, and a restart would
   * blank it mid-sentence.
   */
  minIdleSeconds: number;
}

/**
 * Evaluate the gates.
 *
 * Ordering is deliberate and is about the message, not the maths. When several
 * things are wrong at once the operator most needs to hear the one that
 * explains why the room would notice:
 *
 *   stage_busy > locked > dirty_tree > untrusted_source
 */
export function evaluateGate(input: GateInput): GateDecision {
  if (input.presenting || input.stageIdleSeconds < input.minIdleSeconds) {
    return { ok: false, reason: 'stage_busy' };
  }
  if (input.lockHeld) return { ok: false, reason: 'locked' };
  if (input.dirtyPaths.length > 0) return { ok: false, reason: 'dirty_tree', detail: [...input.dirtyPaths] };
  if (!input.sourceOk) return { ok: false, reason: 'untrusted_source' };
  return { ok: true };
}

/** What to tell the operator. Plain language, no jargon, no secrets. */
export function gateMessage(decision: GateDecision): string {
  if (decision.ok) return 'Ready to update.';
  switch (decision.reason) {
    case 'stage_busy':
      return 'The stage is presenting. Stop the presentation and run the update when the room is not watching.';
    case 'locked':
      return 'Another update is already running.';
    case 'dirty_tree':
      return `There are local edits (${decision.detail?.slice(0, 3).join(', ')}${(decision.detail?.length ?? 0) > 3 ? ', …' : ''}). Commit or stash them first: an update would overwrite them.`;
    case 'untrusted_source':
      return 'The configured git remote is not the trusted StageMind repository.';
    case 'candidate_failed':
      return 'The new version failed its tests. Nothing was changed.';
    case 'no_version_change':
      return 'The running version already matches the requested release.';
  }
}
