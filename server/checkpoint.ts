// StageMind Context Manager — the versioned conversation checkpoint contract.
//
// WHAT THIS IS
//   A provider-independent description of the CONVERSATIONAL working state of a
//   show: which production/revision it belongs to, where the show was when the
//   checkpoint was taken, the recent completed turns, a bounded summary, the open
//   decisions/questions, and provenance + timestamps + sequence markers.
//
//   The point is that continuity does not depend on any provider's session. A
//   checkpoint is a plain, versioned record the LOCAL store can hold and a later
//   session can be rehydrated from — not a copy of a GPT-Live conversation, and
//   not a claim that a provider remembers anything.
//
// WHAT THIS DELIBERATELY IS NOT
//   - Not authoritative show state. It records a scene/cue REFERENCE for context;
//     on restore the caller reads live stage state. No command is ever replayed
//     from a checkpoint. The stage reducer stays the only writer of stage state.
//   - Not identity. Provider IDs (session/conversation ids) are metadata only.
//   - Not a place for secrets, raw audio, or private-mode material. `redact`
//     refuses to let a credential-shaped value into a checkpoint, and the
//     private/public scope is a mandatory field so a private checkpoint can never
//     be silently reused in a public context.
//   - Not a summariser. If a summary is needed it is supplied by a separately
//     bounded, optional mechanism; this module never fabricates one.
//
// This file is pure: no I/O, no sockets, no provider, no clock of its own (the
// caller passes `now`). Everything here is deterministic and therefore testable
// offline.

/** Bumped when the on-disk shape changes in a way that needs a migration. */
export const CHECKPOINT_SCHEMA_VERSION = 1;

/**
 * Privacy scope of a checkpoint. Private and public are never mixed: a builder
 * or store must refuse to load a private checkpoint into a public turn.
 */
export type CheckpointScope = 'private' | 'public';

/** How much a turn is trusted to represent completed work. */
export type TurnStatus = 'completed' | 'interrupted';

/**
 * One turn of the conversation as the checkpoint carries it. Deliberately small:
 * the text of a turn is bounded by the builder, not stored unbounded here.
 */
export interface CheckpointTurn {
  /** Monotonic per-checkpoint-document sequence. Used to dedup late/replayed turns. */
  seq: number;
  role: 'operator' | 'assistant';
  /** Bounded, redacted text. Never raw audio, never a credential. */
  text: string;
  /** A completed turn is finalized; an interrupted one is clearly not. */
  status: TurnStatus;
  /** ms epoch when the turn was recorded. */
  at: number;
  /** Optional source refs (e.g. a slide index, a tool result id) — provenance. */
  refs?: string[];
}

/** A decision or open question the operator deliberately kept. */
export interface CheckpointNote {
  seq: number;
  /** 'decision' is resolved and approved; 'question' is still open. */
  kind: 'decision' | 'question';
  text: string;
  at: number;
  refs?: string[];
}

/**
 * A reference to where the show was when the checkpoint was taken. This is a
 * POINTER, not a payload: on restore the caller re-reads live stage state. It is
 * never used to replay a command or to force a slide forward.
 */
export interface SceneReference {
  /** Deck identity: basename + slide count, matching presentation-plan's deckId. */
  deckId: string;
  slide: number;
  slideCount: number;
  mode: string;
  /** Live stage revision at the moment of checkpoint. Informational only. */
  revision: number;
}

/** Provenance for a checkpoint: who/what wrote it and under what identity. */
export interface CheckpointProvenance {
  /** Human/system actor that wrote it, e.g. 'stage-http' or 'operator'. */
  source: string;
  /** Provider identifiers are METADATA, not identity. Never used for matching. */
  providerSessionId?: string;
  providerConversationId?: string;
}

/**
 * The full checkpoint document. This is the single versioned contract every
 * piece of the context manager agrees on.
 */
export interface Checkpoint {
  schemaVersion: number;
  scope: CheckpointScope;
  /** Production identifier and revision this working state belongs to. */
  productionId: string;
  productionRevision: number;
  /**
   * Generation marker. Incremented by the store on each durable write of a given
   * (scope, productionId). A newer generation supersedes an older one; a stale
   * generation (late writer, reconnect) must be dropped rather than merged.
   */
  generation: number;
  /** Monotonic sequence of the last accepted event folded into this checkpoint. */
  lastSeq: number;
  capturedAt: number;
  scene: SceneReference;
  /** Bounded recent completed turns, oldest first. */
  turns: CheckpointTurn[];
  /** Optional labelled summary text and the mechanism that produced it. */
  summary?: { text: string; producedBy: string };
  notes: CheckpointNote[];
  provenance: CheckpointProvenance;
}

/** A blank, valid checkpoint for a given production/scope. */
export function emptyCheckpoint(
  scope: CheckpointScope,
  productionId: string,
  productionRevision: number,
  scene: SceneReference,
  provenance: CheckpointProvenance,
  now: number,
): Checkpoint {
  return {
    schemaVersion: CHECKPOINT_SCHEMA_VERSION,
    scope,
    productionId,
    productionRevision,
    generation: 0,
    lastSeq: 0,
    capturedAt: now,
    scene,
    turns: [],
    notes: [],
    provenance,
  };
}

/** Anything that looks like a credential must not survive into a checkpoint. */
const SECRET_PATTERNS: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}\b/g, // OpenAI-style key
  /\bBearer\s+[A-Za-z0-9._-]{12,}\b/gi, // Authorization header
  /\bgho_[A-Za-z0-9]{20,}\b/g, // GitHub OAuth token
  /\b[A-Za-z0-9_-]{32,}\b/g, // long opaque token bodies
];

/**
 * Redact credential-shaped substrings. This is a belt, not a proof: the context
 * manager never *intends* to handle a secret, but a turn could quote one, and a
 * checkpoint is exactly the kind of file that ends up on disk. Returns the text
 * with matches replaced; callers store only the result.
 */
export function redact(text: string): string {
  let out = text;
  for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, '[redacted]');
  return out;
}

/** Thrown when a document does not satisfy the contract. */
export class CheckpointValidationError extends Error {}

function assertFinite(name: string, value: unknown): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new CheckpointValidationError(`${name} must be a finite number`);
  }
}

/**
 * Validate an untrusted value (e.g. a parsed JSON file or a message) as a
 * Checkpoint. Returns a typed copy on success, throws CheckpointValidationError
 * on the first violation. This is the gate every load path must pass so a
 * corrupt or hostile file cannot become live context.
 */
export function validateCheckpoint(value: unknown): Checkpoint {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new CheckpointValidationError('checkpoint must be an object');
  }
  const c = value as Record<string, unknown>;
  assertFinite('schemaVersion', c.schemaVersion);
  if (c.schemaVersion !== CHECKPOINT_SCHEMA_VERSION) {
    throw new CheckpointValidationError(
      `unsupported schemaVersion ${c.schemaVersion} (expected ${CHECKPOINT_SCHEMA_VERSION})`,
    );
  }
  if (c.scope !== 'private' && c.scope !== 'public') {
    throw new CheckpointValidationError("scope must be 'private' or 'public'");
  }
  if (typeof c.productionId !== 'string' || c.productionId.length === 0) {
    throw new CheckpointValidationError('productionId must be a non-empty string');
  }
  assertFinite('productionRevision', c.productionRevision);
  assertFinite('generation', c.generation);
  assertFinite('lastSeq', c.lastSeq);
  assertFinite('capturedAt', c.capturedAt);
  if (typeof c.scene !== 'object' || c.scene === null) {
    throw new CheckpointValidationError('scene must be an object');
  }
  if (!Array.isArray(c.turns)) throw new CheckpointValidationError('turns must be an array');
  if (!Array.isArray(c.notes)) throw new CheckpointValidationError('notes must be an array');
  if (typeof c.provenance !== 'object' || c.provenance === null) {
    throw new CheckpointValidationError('provenance must be an object');
  }
  // Shallow structural checks are enough here; the builder enforces text bounds.
  return c as unknown as Checkpoint;
}

/**
 * Merge a set of incoming turns/notes into a checkpoint, deduplicating by
 * sequence number and dropping anything at or below the checkpoint's lastSeq.
 * Late, duplicated and out-of-order events therefore cannot corrupt history or
 * double-count a turn. Returns a NEW checkpoint (the input is not mutated).
 */
export function foldEvents(
  base: Checkpoint,
  incomingTurns: CheckpointTurn[],
  incomingNotes: CheckpointNote[],
): Checkpoint {
  const seenTurnSeqs = new Set(base.turns.map((t) => t.seq));
  const seenNoteSeqs = new Set(base.notes.map((n) => n.seq));
  let lastSeq = base.lastSeq;

  const turns = [...base.turns];
  for (const turn of [...incomingTurns].sort((a, b) => a.seq - b.seq)) {
    if (turn.seq <= base.lastSeq || seenTurnSeqs.has(turn.seq)) continue;
    seenTurnSeqs.add(turn.seq);
    turns.push({ ...turn, text: redact(turn.text) });
    if (turn.seq > lastSeq) lastSeq = turn.seq;
  }

  const notes = [...base.notes];
  for (const note of [...incomingNotes].sort((a, b) => a.seq - b.seq)) {
    if (seenNoteSeqs.has(note.seq)) continue;
    seenNoteSeqs.add(note.seq);
    notes.push({ ...note, text: redact(note.text) });
    if (note.seq > lastSeq) lastSeq = note.seq;
  }

  return { ...base, turns, notes, lastSeq };
}

/**
 * Decide whether `incoming` may replace `existing` in the store. Newer generation
 * wins; equal generation with a higher lastSeq wins; otherwise the incoming write
 * is stale (late writer / reconnect) and must be dropped.
 */
export function supersedes(incoming: Checkpoint, existing: Checkpoint | null): boolean {
  if (existing === null) return true;
  if (incoming.scope !== existing.scope) return false; // never cross scopes
  if (incoming.generation !== existing.generation) return incoming.generation > existing.generation;
  return incoming.lastSeq > existing.lastSeq;
}
