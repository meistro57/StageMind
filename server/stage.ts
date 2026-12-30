// StageMind Phase 2 -- presentation state.
//
// One source of truth, held by the server. The audience display and the director
// console are both pure renderers of this state; neither can change it except by
// sending a command the server validates and applies. That is what makes the
// stage deterministic: the transition table below is the whole set of legal
// moves, and every move is a pure function of (state, command) -> state.
//
// Nothing here touches the network, the deck, or the voice model. It is pure
// state so it can be tested offline, completely, without a key or a browser.

import type { CanvasState, CanvasCommand } from './canvas.ts';
import { transitionCanvas, parseCanvasCommand } from './canvas.ts';

export type Mode = 'slides' | 'blank' | 'blackout' | 'discuss' | 'explore' | 'break' | 'paused' | 'demo' | 'eli';

/** Everything the audience screen is allowed to know. Never includes notes. */
export interface StageState {
  /** Monotonic revision. Increments on every accepted command; clients ignore stale renders. */
  revision: number;
  /** Index into the deck. 0-based, always in range. */
  slide: number;
  /** How many slides exist. 1 minimum -- a deck is never empty. */
  total: number;
  mode: Mode;
  /** Voice/mic output is cut. Audio stops; the picture is unaffected. */
  muted: boolean;
  /** Emergency stop latched. Outranks every other flag until explicitly cleared. */
  stopped: boolean;
  /** Active visual document, or null when the audience canvas is empty. Additive:
   *  a stage with no canvas behaves exactly as it did before S7. */
  canvas: CanvasState | null;
  /** Stable production scene id, when this deck came from a production. */
  sceneId?: string;
  /** Visual document the current scene names, if any. */
  visualId?: string;
  /** Title of the current slide, as shown on stage. No speaker notes, ever. */
  title: string;
  /**
   * Audience-facing body text for the current slide. Deliberately separate from
   * notes, so a reader of the audience state cannot reach speaker notes by any
   * field name.
   */
  body: string;
}

export interface Slide {
  title: string;
  body: string;
  /** Director-only. Never leaves the server unless a director asks for it. */
  notes?: string;
  /** Stable scene id from a production cartridge. */
  sceneId?: string;
  /** Visual document id for this scene, from the active production. */
  visual?: string;
  /** Total reveal steps for the scene's visual document, when known. */
  visualSteps?: number;
}

export interface Deck {
  slides: Slide[];
}

export type Command =
  | { type: 'welcome' }
  | { type: 'present' }
  | { type: 'continue' }
  | { type: 'next' }
  | { type: 'previous' }
  | { type: 'goto'; slide: number }
  | { type: 'goto-scene'; sceneId: string }
  | { type: 'mode'; mode: Mode }
  | { type: 'mute'; muted: boolean }
  | { type: 'toggle-mute' }
  | { type: 'private' }
  | { type: 'emergency-stop' }
  | { type: 'clear-emergency' }
  | { type: 'canvas'; command: CanvasCommand };

export interface TransitionResult {
  /** The new state. Equal to the input state when the command was refused. */
  state: StageState;
  /** True when the state actually changed. */
  changed: boolean;
  /** Why it was refused, when it was. Empty when applied. */
  refused?: string;
}

export const MODES: readonly Mode[] = ['slides', 'blank', 'blackout', 'discuss', 'explore', 'break', 'paused', 'demo', 'eli'];

export function initialStage(deck: Deck): StageState {
  if (!Array.isArray(deck.slides) || deck.slides.length === 0)
    throw new Error('A deck needs at least one slide.');
  const first = deck.slides[0];
  return {
    revision: 0,
    slide: 0,
    total: deck.slides.length,
    mode: 'slides',
    muted: false,
    stopped: false,
    canvas: null,
    ...(typeof first.sceneId === 'string' ? { sceneId: first.sceneId } : {}),
    ...(typeof first.visual === 'string' ? { visualId: first.visual } : {}),
    title: typeof first.title === 'string' ? first.title : '',
    body: typeof first.body === 'string' ? first.body : '',
  };
}

/** Audience-safe projection: no notes field exists on this type, by design. */
export function audienceView(state: StageState): {
  revision: number;
  slide: number;
  total: number;
  mode: Mode;
  muted: boolean;
  stopped: boolean;
  title: string;
  body: string;
  canvas: CanvasState | null;
  sceneId?: string;
  visualId?: string;
} {
  return {
    revision: state.revision,
    slide: state.slide,
    total: state.total,
    mode: state.mode,
    muted: state.muted,
    stopped: state.stopped,
    title: state.title,
    body: state.body,
    canvas: state.canvas,
    ...(state.sceneId ? { sceneId: state.sceneId } : {}),
    ...(state.visualId ? { visualId: state.visualId } : {}),
  };
}

function materialise(base: StageState, deck: Deck, slideIndex: number): StageState {
  const slide = deck.slides[slideIndex];
  const preserveLiveSketch = base.canvas?.documentId === 'live-sketch';
  const nextCanvas: CanvasState | null = preserveLiveSketch
    ? base.canvas
    : typeof slide.visual === 'string'
      ? {
          documentId: slide.visual,
          step: typeof slide.visualSteps === 'number' && slide.visualSteps >= 1 ? slide.visualSteps : 1,
          steps: typeof slide.visualSteps === 'number' && slide.visualSteps >= 1 ? slide.visualSteps : 1,
        }
      : null;
  return {
    ...base,
    slide: slideIndex,
    canvas: nextCanvas,
    ...(typeof slide.sceneId === 'string' ? { sceneId: slide.sceneId } : { sceneId: undefined }),
    ...(typeof slide.visual === 'string' ? { visualId: slide.visual } : { visualId: undefined }),
    title: slide.title ?? '',
    body: slide.body ?? '',
  };
}

function sameCanvas(a: CanvasState | null, b: CanvasState | null): boolean {
  if (a === null || b === null) return a === b;
  return a.documentId === b.documentId && a.step === b.step && a.steps === b.steps;
}

function same(a: StageState, b: StageState): boolean {
  return (
    a.slide === b.slide &&
    a.mode === b.mode &&
    a.muted === b.muted &&
    a.stopped === b.stopped &&
    a.title === b.title &&
    a.body === b.body &&
    a.total === b.total &&
    a.sceneId === b.sceneId &&
    a.visualId === b.visualId &&
    sameCanvas(a.canvas, b.canvas)
  );
}

/**
 * The transition table. Pure: same inputs, same output, no I/O, no clock.
 *
 * Rules, in the order they are applied:
 *  1. Emergency stop outranks everything. While latched, slide/mode/mute moves
 *     are refused with a reason -- refusing loudly beats silently ignoring.
 *  2. Only 'clear-emergency' unlatches it.
 *  3. Slide bounds are clamped, not wrapped: a refused move returns unchanged.
 *  4. next/previous are no-ops at the ends rather than wrapping round, because a
 *     wrap during a talk is a surprise the presenter did not ask for.
 */
export function transition(state: StageState, deck: Deck, command: Command): TransitionResult {
  const isStoppedCanvasClear = command.type === 'canvas' && command.command.type === 'clear-canvas';
  if (state.stopped && command.type !== 'clear-emergency' && !isStoppedCanvasClear) {
    return { state, changed: false, refused: 'emergency stop is latched' };
  }

  switch (command.type) {
    case 'welcome': {
      if (state.slide === 0 && state.mode === 'slides')
        return { state, changed: false, refused: 'already at the welcome slide' };
      const next = materialise({ ...state, mode: 'slides', revision: state.revision + 1 }, deck, 0);
      return { state: next, changed: !same(state, next) };
    }
    case 'present': {
      if (state.mode === 'slides' && !state.muted)
        return { state, changed: false, refused: 'already presenting' };
      return {
        state: { ...state, mode: 'slides', muted: false, revision: state.revision + 1 },
        changed: true,
      };
    }
    case 'continue': {
      if (state.mode === 'slides') return { state, changed: false, refused: 'already presenting' };
      return { state: { ...state, mode: 'slides', revision: state.revision + 1 }, changed: true };
    }
    case 'next': {
      if (state.slide >= state.total - 1) return { state, changed: false, refused: 'already on the last slide' };
      const next = materialise({ ...state, revision: state.revision + 1 }, deck, state.slide + 1);
      return { state: next, changed: !same(state, next) };
    }
    case 'previous': {
      if (state.slide <= 0) return { state, changed: false, refused: 'already on the first slide' };
      const next = materialise({ ...state, revision: state.revision + 1 }, deck, state.slide - 1);
      return { state: next, changed: !same(state, next) };
    }
    case 'goto': {
      if (!Number.isInteger(command.slide) || command.slide < 0 || command.slide >= state.total)
        return { state, changed: false, refused: 'slide out of range' };
      if (command.slide === state.slide) return { state, changed: false, refused: 'already on that slide' };
      const next = materialise({ ...state, revision: state.revision + 1 }, deck, command.slide);
      return { state: next, changed: !same(state, next) };
    }
    case 'goto-scene': {
      if (typeof command.sceneId !== 'string' || command.sceneId.length === 0)
        return { state, changed: false, refused: 'scene id is required' };
      const index = deck.slides.findIndex((slide) => slide.sceneId === command.sceneId);
      if (index === -1) return { state, changed: false, refused: 'unknown scene' };
      if (index === state.slide) return { state, changed: false, refused: 'already on that scene' };
      const next = materialise({ ...state, revision: state.revision + 1 }, deck, index);
      return { state: next, changed: !same(state, next) };
    }
    case 'mode': {
      if (!MODES.includes(command.mode)) return { state, changed: false, refused: 'unknown mode' };
      if (command.mode === state.mode) return { state, changed: false, refused: 'already in that mode' };
      return { state: { ...state, mode: command.mode, revision: state.revision + 1 }, changed: true };
    }
    case 'mute': {
      if (command.muted === state.muted) return { state, changed: false, refused: 'already muted that way' };
      return { state: { ...state, muted: command.muted, revision: state.revision + 1 }, changed: true };
    }
    case 'toggle-mute': {
      return { state: { ...state, muted: !state.muted, revision: state.revision + 1 }, changed: true };
    }
    case 'private': {
      // Private is the operator's guarantee that nothing is shown or heard. It
      // is the same physical effect as an emergency stop's output -- blackout
      // and mute in one atomic move -- WITHOUT latching the stopped flag, so
      // the presenter can return to the deck with a single mode change rather
      // than a clear-emergency. It is not a mode: there is no "private slide".
      if (state.mode === 'blackout' && state.muted) {
        return { state, changed: false, refused: 'already private' };
      }
      return {
        state: { ...state, mode: 'blackout', muted: true, revision: state.revision + 1 },
        changed: true,
      };
    }
    case 'emergency-stop': {
      // Unreachable through transition(): the latch guard above refuses every
      // command but clear-emergency while stopped. Kept because this case must
      // be safe to call if the guard is ever restructured, and a silent no-op
      // here would be the worst outcome.
      if (state.stopped) return { state, changed: false, refused: 'already stopped' };
      // Stopping forces blackout and mute in one atomic move: a presenter who
      // hits it wants the room quiet and blank, not quiet over their slide.
      return {
        state: { ...state, stopped: true, mode: 'blackout', muted: true, revision: state.revision + 1 },
        changed: true,
      };
    }
    case 'clear-emergency': {
      if (!state.stopped) return { state, changed: false, refused: 'not stopped' };
      // Clearing returns to a known-good state rather than restoring the
      // pre-stop picture: "we do not know where we were" is worse than a
      // predictable 'slides' at the same index.
      return { state: { ...state, stopped: false, mode: 'slides', muted: false, revision: state.revision + 1 }, changed: true };
    }
    case 'canvas': {
      // Canvas moves route through the canvas reducer, which enforces the same
      // emergency-stop precedence. A refused canvas move changes nothing.
      const r = transitionCanvas(state.canvas, command.command, state.stopped);
      if (!r.changed) return { state, changed: false, refused: r.refused };
      return { state: { ...state, canvas: r.canvas, revision: state.revision + 1 }, changed: true };
    }
    default: {
      const exhaustive: never = command;
      return { state, changed: false, refused: `unknown command ${(exhaustive as Command).type}` };
    }
  }
}

/** Parse an untrusted command payload. Returns null when it is not a command. */
export function parseCommand(payload: unknown): Command | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const raw = payload as Record<string, unknown>;
  switch (raw.type) {
    case 'welcome':
      return { type: 'welcome' };
    case 'present':
      return { type: 'present' };
    case 'continue':
      return { type: 'continue' };
    case 'next':
      return { type: 'next' };
    case 'previous':
      return { type: 'previous' };
    case 'goto':
      return Number.isInteger(raw.slide) ? { type: 'goto', slide: raw.slide as number } : null;
    case 'goto-scene':
      return typeof raw.sceneId === 'string' && raw.sceneId.length > 0
        ? { type: 'goto-scene', sceneId: raw.sceneId }
        : null;
    case 'mode':
      return typeof raw.mode === 'string' && MODES.includes(raw.mode as Mode)
        ? { type: 'mode', mode: raw.mode as Mode }
        : null;
    case 'mute':
      return typeof raw.muted === 'boolean' ? { type: 'mute', muted: raw.muted } : null;
    case 'toggle-mute':
      return { type: 'toggle-mute' };
    case 'private':
      return { type: 'private' };
    case 'emergency-stop':
      return { type: 'emergency-stop' };
    case 'clear-emergency':
      return { type: 'clear-emergency' };
    case 'canvas': {
      const inner = parseCanvasCommand(raw.command);
      return inner ? { type: 'canvas', command: inner } : null;
    }
    default:
      return null;
  }
}
