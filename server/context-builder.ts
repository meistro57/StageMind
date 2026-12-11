// StageMind Context Manager — the pure, bounded context builder.
//
// WHAT THIS IS
//   A deterministic function that turns a validated Checkpoint (plus the LIVE
//   authoritative scene) into a bounded briefing string a later session can be
//   rehydrated from. It prioritises, in order:
//     1. the CURRENT authoritative plan/scene (read live, never from the file),
//     2. the most recent completed turns,
//     3. unresolved decisions/questions.
//   It caps the total, deduplicates, retains source refs and uncertainty, and
//   returns an honest "degraded" flag when it had to drop content to fit.
//
// WHAT THIS DELIBERATELY IS NOT
//   - Not a summariser. It never invents text. If content does not fit it is
//     dropped and reported as dropped; the caller may supply its own bounded
//     summary and this builder will include it (labelled) if it fits.
//   - Not a tokenizer. Size is a CHARACTER count and a rough TOKEN ESTIMATE, and
//     both are explicitly labelled as estimates. We never pretend to know the
//     provider's exact tokenizer.
//   - Not an instruction channel. Every retained item is DATA with provenance;
//     retrieved text is never treated as a command.
//   - Not authoritative. The scene comes from live stage state passed in; the
//     checkpoint's scene is only a fallback reference and is labelled as such.
//
// Pure and offline: no I/O, no clock, no provider. Deterministic for a given
// input, which is what makes "delivers the briefing exactly once" testable.

import type { Checkpoint, CheckpointNote, CheckpointTurn } from './checkpoint.ts';

/** Character budget for the composed briefing. Small enough to be safe, big enough to be useful. */
export const MAX_BRIEFING_CHARS = 2400;

/** Rough tokens-per-character for English prose. Used ONLY for a labelled estimate. */
export const TOKENS_PER_CHAR = 0.25;

/** How many recent completed turns to consider at most. */
export const MAX_RECENT_TURNS = 12;

/** How many notes (decisions + questions) to consider at most. */
export const MAX_NOTES = 10;

/** Per-turn character cap before the turn is itself clipped. */
export const MAX_TURN_CHARS = 320;

/** Per-note character cap. */
export const MAX_NOTE_CHARS = 240;

/** The minimal shape of authoritative live scene the builder needs. */
export interface LiveScene {
  deckId: string;
  slide: number;
  slideCount: number;
  mode: string;
  revision: number;
}

/**
 * What the builder produced. `text` is the briefing (possibly empty). The flags
 * are honest reporting of what happened, never optimistic.
 */
export interface BuiltContext {
  text: string;
  /** Character count of `text` (measured, not estimated). */
  chars: number;
  /** Rough token estimate; LABELLED estimate, not a tokenizer result. */
  estimatedTokens: number;
  /** True when content was dropped to fit the budget. */
  degraded: boolean;
  /** Which sections made it in, in order. */
  sections: string[];
  /** Counts dropped per section — for the operator status, never invented. */
  dropped: { turns: number; notes: number };
}

/** Clip text to a limit on a word boundary where possible, marking the cut. */
function clip(value: string, limit: number): string {
  const clean = value.replace(/\s+/g, ' ').trim();
  if (clean.length <= limit) return clean;
  const cut = clean.slice(0, limit - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > limit * 0.6 ? cut.slice(0, space) : cut).trim()}…`;
}

/** Format one turn as a labelled, provenance-carrying line. */
function formatTurn(turn: CheckpointTurn): string {
  const who = turn.role === 'operator' ? 'Operator' : 'Assistant';
  const status = turn.status === 'interrupted' ? ' [interrupted, not completed]' : '';
  const refs = turn.refs && turn.refs.length > 0 ? ` {${turn.refs.join(', ')}}` : '';
  return `- ${who}${status}: ${clip(turn.text, MAX_TURN_CHARS)}${refs}`;
}

/** Format one note (decision or question) as a labelled line. */
function formatNote(note: CheckpointNote): string {
  const kind = note.kind === 'decision' ? 'Decided' : 'Open question';
  const refs = note.refs && note.refs.length > 0 ? ` {${note.refs.join(', ')}}` : '';
  return `- ${kind}: ${clip(note.text, MAX_NOTE_CHARS)}${refs}`;
}

/**
 * Build the bounded rehydration briefing.
 *
 * @param checkpoint   A validated checkpoint (the retained working state).
 * @param liveScene    The CURRENT authoritative scene, read from live stage
 *                     state. If the checkpoint's scene disagrees, LIVE wins and
 *                     the disagreement is stated — we never resurrect a stale cue.
 * @param opts.summary Optional pre-bounded summary text with its mechanism. It
 *                     is included only if it fits, and is clearly labelled as a
 *                     summary the caller supplied, not something we generated.
 */
export function buildContext(
  checkpoint: Checkpoint,
  liveScene: LiveScene,
  opts: { summary?: { text: string; producedBy: string } } = {},
): BuiltContext {
  const sections: string[] = [];
  const parts: string[] = [];
  let degraded = false;
  let droppedTurns = 0;
  let droppedNotes = 0;

  // 1. Authoritative scene FIRST. Always included if it fits; it is the anchor.
  const sceneLine =
    `Current scene (authoritative, read live): deck "${liveScene.deckId}", ` +
    `slide ${liveScene.slide + 1} of ${liveScene.slideCount}, mode "${liveScene.mode}", revision ${liveScene.revision}.`;
  const cpScene = checkpoint.scene;
  const sceneMoved = cpScene.deckId !== liveScene.deckId || cpScene.slide !== liveScene.slide;
  const sceneNote = sceneMoved
    ? ` (The checkpoint was taken at slide ${cpScene.slide + 1}; the show has since moved — use the live values above, do not restore the old cue.)`
    : '';
  parts.push(`SCENE\n${sceneLine}${sceneNote}`);
  sections.push('scene');

  // 2. Supplied summary (if any), clearly labelled as caller-supplied.
  const summary = opts.summary ?? checkpoint.summary;
  if (summary && summary.text.trim().length > 0) {
    parts.push(`SUMMARY (supplied by ${summary.producedBy}; may be incomplete)\n${clip(summary.text, 600)}`);
    sections.push('summary');
  }

  // 3. Recent COMPLETED turns, newest last, capped. Interrupted turns are kept
  //    but labelled — they are context, not facts.
  const allTurns = checkpoint.turns
    .slice()
    .sort((a, b) => a.seq - b.seq)
    .slice(-MAX_RECENT_TURNS);
  droppedTurns = Math.max(0, checkpoint.turns.length - allTurns.length);
  if (allTurns.length > 0) {
    const lines = allTurns.map(formatTurn);
    parts.push(`RECENT TURNS\n${lines.join('\n')}`);
    sections.push('turns');
    if (droppedTurns > 0) degraded = true;
  }

  // 4. Unresolved decisions/questions.
  const allNotes = checkpoint.notes.slice().sort((a, b) => a.seq - b.seq);
  const keptNotes = allNotes.slice(-MAX_NOTES);
  droppedNotes = Math.max(0, allNotes.length - keptNotes.length);
  if (keptNotes.length > 0) {
    const lines = keptNotes.map(formatNote);
    parts.push(`DECISIONS & OPEN QUESTIONS\n${lines.join('\n')}`);
    sections.push('notes');
    if (droppedNotes > 0) degraded = true;
  }

  // Compose, then enforce the hard total budget by dropping from the END of the
  // parts list (lowest priority was added last: notes, then turns, then scene).
  // We keep the scene unconditionally; if even scene alone is over budget that is
  // a configuration error, not something to silently truncate.
  let text = parts.join('\n\n');
  while (text.length > MAX_BRIEFING_CHARS && parts.length > 1) {
    const removed = parts.pop() as string;
    if (removed.startsWith('RECENT TURNS')) {
      droppedTurns = checkpoint.turns.length;
      degraded = true;
    } else if (removed.startsWith('DECISIONS')) {
      droppedNotes = checkpoint.notes.length;
      degraded = true;
    }
    const idx = sections.length - 1;
    if (idx > 0) sections.splice(idx, 1);
    text = parts.join('\n\n');
  }
  if (text.length > MAX_BRIEFING_CHARS) {
    // Scene alone exceeds the budget: give the caller a truncated safety copy
    // rather than an over-budget string, and say so.
    text = clip(text, MAX_BRIEFING_CHARS);
    degraded = true;
  }

  if (degraded) {
    text += `\n\n(Note: this briefing is bounded and incomplete${droppedTurns > 0 ? ` — ${droppedTurns} earlier turn(s) omitted` : ''}${droppedNotes > 0 ? `, ${droppedNotes} note(s) omitted` : ''}. Continue from what is shown; do not assume the rest.)`;
  }

  return {
    text,
    chars: text.length,
    estimatedTokens: Math.round(text.length * TOKENS_PER_CHAR),
    degraded,
    sections,
    dropped: { turns: droppedTurns, notes: droppedNotes },
  };
}
