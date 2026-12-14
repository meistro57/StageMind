// StageMind Phase 2 -- canvas state tests (issue #6, slice S7).
//
// These test the *wiring* half: canvas state living in stage state, moved only
// by the allowlisted canvas commands, with STOP/private/blackout precedence
// preserved. They are falsifiable: each asserts a specific refusal or a
// specific visibility flag, so a regression that lets a canvas show over a
// blackout, or advance past the end, fails loudly.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  canvasStepsFor,
  transitionCanvas,
  parseCanvasCommand,
  audienceCanvas,
  type CanvasState,
} from '../server/canvas.ts';
import { initialStage, transition, parseCommand } from '../server/stage.ts';
import type { VisualDocument } from '../server/visual.ts';

const doc: VisualDocument = {
  version: 1,
  id: 'demo',
  width: 1280,
  components: [
    { kind: 'progressive-text', id: 'pt', title: 'Steps', illustrative: true, steps: ['a', 'b', 'c'] },
  ],
};

const deck = { slides: [{ title: 'One', body: 'first' }, { title: 'Two', body: 'second' }] };

test('canvasStepsFor counts progressive-text and timeline steps, defaulting to 1', () => {
  assert.equal(canvasStepsFor(doc), 3, 'progressive-text with 3 steps -> 3');
  const stat = { ...doc, components: [{ kind: 'counter', id: 'c', title: 'C', illustrative: true, value: 1 }] };
  assert.equal(canvasStepsFor(stat as VisualDocument), 1, 'a static component -> one frame');
});

test('set-document loads a canvas at step 0; steps are clamped to >= 1', () => {
  const r = transitionCanvas(null, { type: 'set-document', documentId: 'demo', steps: 3 }, false);
  assert.equal(r.changed, true);
  assert.deepEqual(r.canvas, { documentId: 'demo', step: 0, steps: 3 });
  const z = transitionCanvas(null, { type: 'set-document', documentId: 'demo', steps: 0 }, false);
  assert.deepEqual(z.canvas, { documentId: 'demo', step: 0, steps: 1 }, 'steps<1 clamps to 1');
});

test('reveal-step stops at the last step; hide-step stops at zero', () => {
  let c: CanvasState | null = { documentId: 'd', step: 0, steps: 2 };
  c = transitionCanvas(c, { type: 'reveal-step' }, false).canvas;
  assert.equal(c!.step, 1);
  c = transitionCanvas(c, { type: 'reveal-step' }, false).canvas;
  assert.equal(c!.step, 2);
  const over = transitionCanvas(c, { type: 'reveal-step' }, false);
  assert.equal(over.changed, false, 'cannot reveal past the end');
  assert.equal(over.refused, 'canvas is fully revealed');
  let down: CanvasState | null = { documentId: 'd', step: 1, steps: 2 };
  down = transitionCanvas(down, { type: 'hide-step' }, false).canvas;
  assert.equal(down!.step, 0);
  assert.equal(transitionCanvas(down, { type: 'hide-step' }, false).changed, false);
});

test('every non-clear canvas command is refused while the emergency stop is latched', () => {
  const set = transitionCanvas(null, { type: 'set-document', documentId: 'd', steps: 1 }, true);
  assert.equal(set.changed, false);
  assert.equal(set.refused, 'emergency stop is latched');
  const rev = transitionCanvas({ documentId: 'd', step: 0, steps: 2 }, { type: 'reveal-step' }, true);
  assert.equal(rev.changed, false);
  // clear-canvas is allowed through even when stopped, so the canvas can be
  // emptied for a clean recovery -- it never *shows* anything.
  const clr = transitionCanvas({ documentId: 'd', step: 0, steps: 2 }, { type: 'clear-canvas' }, true);
  assert.equal(clr.changed, true);
  assert.equal(clr.canvas, null);
});

test('a canvas is never VISIBLE over a blackout or a stop (private = blackout+mute)', () => {
  const c: CanvasState = { documentId: 'd', step: 1, steps: 2 };
  assert.equal(audienceCanvas(c, { stopped: false, mode: 'slides' })!.visible, true);
  assert.equal(audienceCanvas(c, { stopped: false, mode: 'blackout' })!.visible, false, 'blackout hides it');
  assert.equal(audienceCanvas(c, { stopped: true, mode: 'slides' })!.visible, false, 'stop hides it');
  // The data is still reported so the client can show it the instant we clear.
  assert.equal(audienceCanvas(c, { stopped: false, mode: 'blackout' })!.step, 1);
});

test('the composite stage command routes canvas moves and bumps revision', () => {
  const s0 = initialStage(deck);
  assert.equal(s0.canvas, null, 'a fresh stage has no canvas');
  const r1 = transition(s0, deck, { type: 'canvas', command: { type: 'set-document', documentId: 'demo', steps: 3 } });
  assert.equal(r1.changed, true);
  assert.equal(r1.state.canvas!.documentId, 'demo');
  assert.equal(r1.state.revision, s0.revision + 1);
  const r2 = transition(r1.state, deck, { type: 'canvas', command: { type: 'reveal-step' } });
  assert.equal(r2.state.canvas!.step, 1);
});

test('emergency-stop through the stage reducer still refuses canvas moves', () => {
  let s = initialStage(deck);
  s = transition(s, deck, { type: 'canvas', command: { type: 'set-document', documentId: 'demo', steps: 3 } }).state;
  s = transition(s, deck, { type: 'emergency-stop' }).state;
  const blocked = transition(s, deck, { type: 'canvas', command: { type: 'reveal-step' } });
  assert.equal(blocked.changed, false);
  assert.match(String(blocked.refused), /emergency stop/);
  // And the canvas is not visible while stopped.
  assert.equal(audienceCanvas(s.canvas, { stopped: s.stopped, mode: s.mode })!.visible, false);
});

test('the composite clear-canvas command clears canvas state under STOP without releasing STOP', () => {
  let s = initialStage(deck);
  s = transition(s, deck, { type: 'canvas', command: { type: 'set-document', documentId: 'demo', steps: 3 } }).state;
  s = transition(s, deck, { type: 'canvas', command: { type: 'reveal-step' } }).state;
  const stopped = transition(s, deck, { type: 'emergency-stop' }).state;

  for (const command of [
    { type: 'set-document', documentId: 'other', steps: 1 },
    { type: 'reveal-step' },
    { type: 'hide-step' },
  ] as const) {
    const refused = transition(stopped, deck, { type: 'canvas', command });
    assert.equal(refused.changed, false, `${command.type} must stay refused under STOP`);
    assert.match(String(refused.refused), /emergency stop/);
  }

  const cleared = transition(stopped, deck, { type: 'canvas', command: { type: 'clear-canvas' } });
  assert.equal(cleared.changed, true);
  assert.equal(cleared.state.canvas, null, 'the stage canvas state must clear');
  assert.equal(cleared.state.stopped, true, 'clear must not release STOP');
  assert.equal(cleared.state.mode, 'blackout', 'clear must not reveal the stage');
  assert.equal(cleared.state.muted, true, 'clear must not unmute audio');
  assert.equal(cleared.state.revision, stopped.revision + 1, 'an accepted clear is one revision');
  assert.equal(cleared.state.title, stopped.title);
  assert.equal(cleared.state.body, stopped.body);
});

test('parseCommand accepts only well-formed canvas commands and rejects junk', () => {
  assert.deepEqual(parseCommand({ type: 'canvas', command: { type: 'reveal-step' } }), {
    type: 'canvas',
    command: { type: 'reveal-step' },
  });
  assert.equal(parseCommand({ type: 'canvas', command: { type: 'set-document' } }), null, 'no documentId -> null');
  assert.equal(parseCommand({ type: 'canvas', command: { type: 'evil-action' } }), null);
  assert.equal(parseCommand({ type: 'canvas' }), null);
  assert.equal(parseCanvasCommand({ type: 'set-document', documentId: 'd', steps: 2 })!.type, 'set-document');
});

test('the canvas reducer is deterministic and side-effect free', () => {
  const a = transitionCanvas({ documentId: 'd', step: 1, steps: 3 }, { type: 'reveal-step' }, false);
  const b = transitionCanvas({ documentId: 'd', step: 1, steps: 3 }, { type: 'reveal-step' }, false);
  assert.deepEqual(a, b);
});

test('audience projection of a missing canvas is null, not a fabricated empty canvas', () => {
  assert.equal(audienceCanvas(null, { stopped: false, mode: 'slides' }), null);
});
