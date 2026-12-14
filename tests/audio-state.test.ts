import test from 'node:test';
import assert from 'node:assert/strict';
import { applyAudioEvent, audioView, createAudioHolder, INITIAL_AUDIO } from '../server/audio-state.ts';
import { createBus } from '../server/events.ts';

test('audio reports are bounded and duplicate reports do not churn', () => {
  const first = applyAudioEvent(INITIAL_AUDIO, { kind: 'report', phase: 'locked', reason: 'x'.repeat(400) }, 10);
  assert.equal(first.changed, true);
  assert.equal(first.state.phase, 'locked');
  assert.equal(first.state.reason.length, 160);
  const same = applyAudioEvent(first.state, { kind: 'report', phase: 'locked', reason: 'x'.repeat(400) }, 20);
  assert.equal(same.changed, false);
  assert.equal(same.state.at, 10);
  const armed = applyAudioEvent(first.state, { kind: 'report', phase: 'armed', reason: 'gesture accepted' }, 30);
  assert.equal(armed.changed, true);
  assert.equal(armed.state.at, 30);
  assert.equal(audioView(armed.state).phase, 'armed');
});

test('the holder publishes an audio-state event for the director only', () => {
  const bus = createBus();
  const audienceFrames: string[] = [];
  const directorFrames: string[] = [];
  bus.subscribe({ writeHead() {}, write(chunk: string) { audienceFrames.push(chunk); return true; }, on() {}, end() {} } as never, {
    privileged: false,
  });
  bus.subscribe({ writeHead() {}, write(chunk: string) { directorFrames.push(chunk); return true; }, on() {}, end() {} } as never, {
    privileged: true,
  });
  const audio = createAudioHolder(bus, () => 100);
  audio.apply({ kind: 'report', phase: 'armed', reason: 'pre-show gesture accepted' });
  assert.equal(audio.state().phase, 'armed');
  assert.ok(directorFrames.some((frame) => frame.includes('audio-state')));
  assert.equal(audienceFrames.some((frame) => frame.includes('audio-state')), false, 'audio readiness is not audience content');
});
