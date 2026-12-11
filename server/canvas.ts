// StageMind Phase 2 -- canvas state (issue #6, slice S7): wiring a validated
// visual document into stage state.
//
// S6 (PR #15) gave us a pure schema + validator (server/visual.ts) and a
// deterministic renderer (client/visual.js). Neither touched stage state: the
// audience canvas could not actually SHOW a document, because no command in
// the closed reducer union (server/stage.ts) could set one.
//
// This slice is the *state* half of that wiring, and only the state half:
//   - which document is active, and how many of its steps are revealed;
//   - four allowlisted reducer commands to move it;
//   - the audience-safe projection so stage.js can render it.
//
// What is deliberately NOT here:
//   - the renderer call itself (client/visual.js already exists; the stage
//     client calls it -- this module never builds markup);
//   - cue sync, the showcase production, and measurement (S8/S9).
//
// INVARIANTS this module is built to preserve, matching server/stage.ts:
//   - STOP outranks everything. A latched stop refuses every canvas move, and
//     the canvas is hidden (mode forces blackout) while stopped.
//   - PRIVATE is "blackout + mute", not a mode. A canvas must never be visible
//     over a blackout, so the projection reports `visible: false` in blackout.
//   - Determinism: the reducer is pure (state, command) -> state. No clocks,
//     no I/O, no randomness. Reveal steps are integers, clamped not wrapped.
//
// The canvas is *additive* state: a stage with no canvas is exactly today's
// behaviour, and every existing command keeps its meaning.

import type { VisualDocument } from './visual.ts';

/** How the canvas participates in stage state. Absent when no document is set. */
export interface CanvasState {
  /** The active document id (stable cue address). */
  documentId: string;
  /** How many steps of the document are revealed. 0 = nothing yet, but the
   *  document is loaded. Clamped to [0, steps]. */
  step: number;
  /** The document's total revealable steps, authored at set time. A canvas with
   *  no stepped component has steps = 1 (one static frame). */
  steps: number;
}

/** Canvas commands, kept separate from the stage Command union so the two can be
 *  composed without one pretending to be the other. */
export type CanvasCommand =
  | { type: 'set-document'; documentId: string; steps: number }
  | { type: 'reveal-step' }
  | { type: 'hide-step' }
  | { type: 'clear-canvas' };

export interface CanvasResult {
  /** New canvas value. `null` means "no canvas"; a stage without one is valid. */
  canvas: CanvasState | null;
  changed: boolean;
  refused?: string;
}

/** Total revealable steps for a document, derived from its components.
 *
 *  This is a deterministic count, not a preference: the progressive-text and
 *  timeline components are the only stepping ones, and a document with either
 *  steps through its longest sequence. Everything else is one static frame.
 *  Authored at set time so the reducer never holds a document reference. */
export function canvasStepsFor(document: VisualDocument): number {
  let steps = 1;
  for (const c of document.components) {
    if (c.kind === 'progressive-text') steps = Math.max(steps, c.steps.length);
    else if (c.kind === 'timeline') steps = Math.max(steps, c.events.length);
  }
  return Math.max(1, steps);
}

/** Apply one canvas command. Pure.
 *
 *  `stopped` is passed in from stage state so this function honours the same
 *  precedence rule as the stage reducer without duplicating the StageState type.
 */
export function transitionCanvas(
  canvas: CanvasState | null,
  command: CanvasCommand,
  stopped: boolean,
): CanvasResult {
  // Emergency stop outranks every canvas move, exactly as it does the deck.
  if (stopped && command.type !== 'clear-canvas') {
    return { canvas, changed: false, refused: 'emergency stop is latched' };
  }

  switch (command.type) {
    case 'set-document': {
      const steps = Math.max(1, Math.trunc(command.steps));
      if (typeof command.documentId !== 'string' || command.documentId.length === 0) {
        return { canvas, changed: false, refused: 'documentId must be a non-empty string' };
      }
      // A new document starts at step 0 (loaded but not revealed), which is
      // distinguishable from "no canvas". Re-setting the same document is a
      // no-op only if the step count is unchanged; otherwise it is a real move
      // (the caller re-validated and the step budget changed).
      if (canvas && canvas.documentId === command.documentId && canvas.steps === steps) {
        return { canvas, changed: false, refused: 'canvas already shows that document' };
      }
      return { canvas: { documentId: command.documentId, step: 0, steps }, changed: true };
    }
    case 'reveal-step': {
      if (!canvas) return { canvas, changed: false, refused: 'no canvas is set' };
      if (canvas.step >= canvas.steps) return { canvas, changed: false, refused: 'canvas is fully revealed' };
      return { canvas: { ...canvas, step: canvas.step + 1 }, changed: true };
    }
    case 'hide-step': {
      if (!canvas) return { canvas, changed: false, refused: 'no canvas is set' };
      if (canvas.step <= 0) return { canvas, changed: false, refused: 'canvas is fully hidden' };
      return { canvas: { ...canvas, step: canvas.step - 1 }, changed: true };
    }
    case 'clear-canvas': {
      if (!canvas) return { canvas, changed: false, refused: 'no canvas is set' };
      return { canvas: null, changed: true };
    }
    default: {
      const exhaustive: never = command;
      return { canvas, changed: false, refused: `unknown canvas command ${(exhaustive as CanvasCommand).type}` };
    }
  }
}

/** Parse an untrusted canvas command payload. Returns null when it is not one. */
export function parseCanvasCommand(payload: unknown): CanvasCommand | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const raw = payload as Record<string, unknown>;
  switch (raw.type) {
    case 'set-document': {
      const documentId = typeof raw.documentId === 'string' ? raw.documentId : '';
      const steps = typeof raw.steps === 'number' && Number.isFinite(raw.steps) ? raw.steps : 1;
      if (documentId.length === 0) return null;
      return { type: 'set-document', documentId, steps };
    }
    case 'reveal-step':
      return { type: 'reveal-step' };
    case 'hide-step':
      return { type: 'hide-step' };
    case 'clear-canvas':
      return { type: 'clear-canvas' };
    default:
      return null;
  }
}

/** Audience-safe projection of canvas state.
 *
 *  The `visible` flag encodes the safety rules the stage already enforces:
 *  nothing is visible while stopped or in blackout (private is blackout+mute).
 *  The document id and step are still reported so the client knows what it
 *  *would* show the instant the condition clears -- without re-querying. */
export function audienceCanvas(
  canvas: CanvasState | null,
  opts: { stopped: boolean; mode: string },
): { documentId: string; step: number; steps: number; visible: boolean } | null {
  if (!canvas) return null;
  const blackedOut = opts.mode === 'blackout';
  return {
    documentId: canvas.documentId,
    step: canvas.step,
    steps: canvas.steps,
    visible: !opts.stopped && !blackedOut,
  };
}
