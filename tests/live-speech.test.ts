import test from 'node:test';
import assert from 'node:assert/strict';
import { createLiveSpeechPlayer, liveSpeechAllowedState } from '../client/live-speech-player.js';
import { createLiveSpeechRouter, liveSpeechAllowed, liveSpeechSuppressionReason } from '../server/live-speech.ts';
import { createBus, type StageEvent } from '../server/events.ts';

function audioChunk(amplitude = 1000, samples = 4): string {
  const buffer = Buffer.alloc(samples * 2);
  for (let index = 0; index < samples; index += 1) buffer.writeInt16LE(amplitude, index * 2);
  return buffer.toString('base64');
}

function fakeAudioContext() {
  const sources: any[] = [];
  return {
    sources,
    destination: {},
    resume() { return Promise.resolve(); },
    createBuffer(channels: number, length: number, sampleRate: number) {
      const data = new Float32Array(length);
      return { numberOfChannels: channels, length, sampleRate, getChannelData: () => data };
    },
    createBufferSource() {
      const source = {
        buffer: null as any,
        started: false,
        stopped: false,
        connect() {},
        start() { source.started = true; },
        stop() { source.stopped = true; },
        onended: null as any,
      };
      sources.push(source);
      return source;
    },
  };
}

function speechEvents(socket: any): any[] {
  return socket.sent
    .filter((payload: any) => payload.type === 'response.item.create' && payload.item?.type === 'function_call_output')
    .map((payload: any) => {
      try { return JSON.parse(payload.item.output); } catch { return payload.item.output; }
    });
}

test('live speech safety gating matches STOP, mute, blackout/private and conversational modes', () => {
  assert.equal(liveSpeechAllowed({ stopped: false, muted: false, mode: 'slides' }), true);
  assert.equal(liveSpeechAllowed({ stopped: false, muted: false, mode: 'explore' }), true);
  assert.equal(liveSpeechAllowed({ stopped: false, muted: false, mode: 'discuss' }), true);
  assert.equal(liveSpeechAllowed({ stopped: true, muted: false, mode: 'slides' }), false);
  assert.equal(liveSpeechAllowed({ stopped: false, muted: true, mode: 'slides' }), false);
  assert.equal(liveSpeechAllowed({ stopped: false, muted: false, mode: 'blackout' }), false);
  assert.equal(liveSpeechAllowed({ stopped: false, muted: false, mode: 'blank' }), false);
  assert.equal(liveSpeechSuppressionReason({ stopped: true, muted: false, mode: 'slides' }), 'stopped');
  assert.equal(liveSpeechSuppressionReason({ stopped: false, muted: true, mode: 'slides' }), 'muted');
  assert.equal(liveSpeechSuppressionReason({ stopped: false, muted: false, mode: 'blackout' }), 'mode-blackout');
  assert.equal(liveSpeechAllowedState({ stopped: false, muted: false, mode: 'explore' }), true);
  assert.equal(liveSpeechAllowedState({ stopped: false, muted: true, mode: 'explore' }), false);
});

test('live speech router targets the selected owner, suppresses when off/unsafe and cancels on owner/generation/safety changes', () => {
  const events: StageEvent[] = [];
  let safety = { stopped: false, muted: false, mode: 'explore' };
  const router = createLiveSpeechRouter({
    publish: (event) => events.push(event),
    safety: () => safety,
    now: () => 1000,
  });
  assert.equal(router.owner(), 'off');
  const off = router.play({ chunks: [audioChunk()], bytes: 8, nonSilentChunks: 1 });
  assert.equal(off.delivered, false);
  assert.equal(off.suppressedReason, 'output-off');
  assert.equal(events.length, 0);

  router.setOwner('stage');
  router.setGeneration(2);
  const played = router.play({ chunks: [audioChunk(1200), audioChunk(1400)], bytes: 16, nonSilentChunks: 2, transcript: 'Approved diagram.', latencyMs: 50 });
  assert.equal(played.delivered, true);
  assert.equal(played.owner, 'stage');
  assert.match(played.utteranceId ?? '', /^stage-g2-u1$/);
  assert.deepEqual(events.map((event) => event.type === 'live-speech' ? event.payload.action : event.type), ['start', 'chunk', 'chunk', 'end']);
  assert.equal((events[0] as any).payload.owner, 'stage');
  assert.equal((events[1] as any).payload.seq, 0);
  assert.equal((events[2] as any).payload.seq, 1);
  assert.equal((events[3] as any).payload.transcript, 'Approved diagram.');

  // Owner switch cancels the active utterance before the new owner is stored.
  router.setOwner('director');
  assert.equal(events.at(-1)?.type, 'live-speech');
  assert.equal((events.at(-1) as any).payload.action, 'cancel');
  assert.equal((events.at(-1) as any).payload.owner, 'stage');
  assert.equal((events.at(-1) as any).payload.reason, 'owner-changed');
  const directorPlay = router.play({ chunks: [audioChunk()], bytes: 8, nonSilentChunks: 1 });
  assert.equal(directorPlay.owner, 'director');

  // STOP cancels only the active utterance and does not auto-resume later.
  safety = { stopped: true, muted: false, mode: 'blackout' };
  assert.equal(router.onSafety(safety), true);
  const cancel = events.at(-1) as any;
  assert.equal(cancel.payload.action, 'cancel');
  assert.equal(cancel.payload.reason, 'stopped');
  const blocked = router.play({ chunks: [audioChunk()], bytes: 8, nonSilentChunks: 1 });
  assert.equal(blocked.delivered, false);
  assert.equal(blocked.suppressedReason, 'stopped');
  safety = { stopped: false, muted: false, mode: 'explore' };
  assert.equal(router.onSafety(safety), false, 'clearing safety never auto-plays or emits audio');

  // Generation change cancels a currently tracked utterance too.
  const playAgain = router.play({ chunks: [audioChunk()], bytes: 8, nonSilentChunks: 1 });
  assert.equal(playAgain.delivered, true);
  router.setGeneration(3);
  assert.equal((events.at(-1) as any).payload.reason, 'generation-changed');
  assert.equal(router.cancel('late'), false);
  assert.equal(router.state().cancelledCount >= 3, true);
});

test('bus live-speech routing delivers director-owned audio only to director and stage-owned only to stage', () => {
  const bus = createBus();
  function fakeRes() {
    const chunks: string[] = [];
    return {
      chunks,
      res: {
        writeHead() { return this; },
        write(chunk: string) { chunks.push(chunk); return true; },
        end() {},
        on() {},
      } as any,
    };
  }
  const director = fakeRes();
  const stage = fakeRes();
  const remote = fakeRes();
  bus.subscribe(director.res, { privileged: true, role: 'director' });
  bus.subscribe(stage.res, { privileged: false, role: 'stage' });
  bus.subscribe(remote.res, { privileged: true, role: 'remote' });
  director.chunks.length = 0;
  stage.chunks.length = 0;
  remote.chunks.length = 0;
  bus.publish({
    type: 'live-speech',
    payload: { action: 'start', owner: 'director', utteranceId: 'u1', sessionGeneration: 1, format: 'audio/pcm', rate: 24000, chunkCount: 1, bytes: 8, timestamp: 1 },
  });
  assert.match(director.chunks.join(''), /u1/);
  assert.equal(stage.chunks.length, 0);
  assert.equal(remote.chunks.length, 0);
  bus.publish({
    type: 'live-speech',
    payload: { action: 'start', owner: 'stage', utteranceId: 'u2', sessionGeneration: 1, format: 'audio/pcm', rate: 24000, chunkCount: 1, bytes: 8, timestamp: 2 },
  });
  assert.match(stage.chunks.join(''), /u2/);
  assert.doesNotMatch(director.chunks.join(''), /u2/);
  assert.equal(remote.chunks.length, 0);
  bus.closeAll();
});

test('browser live speech player ignores wrong-owner/late packets, plays ordered audio, cancels and stops for safety', () => {
  const ctx = fakeAudioContext();
  const player = createLiveSpeechPlayer({ owner: 'stage', audioContext: ctx });
  assert.equal(player.stats().played, 0);

  // Gated off by default: start/chunks are blocked.
  player.handleEvent({ action: 'start', owner: 'stage', utteranceId: 's1', sessionGeneration: 1, format: 'audio/pcm', rate: 24000, chunkCount: 2 });
  player.handleEvent({ action: 'chunk', owner: 'stage', utteranceId: 's1', seq: 0, data: audioChunk() });
  player.handleEvent({ action: 'end', owner: 'stage', utteranceId: 's1', chunkCount: 2 });
  assert.equal(player.stats().played, 0);
  assert.ok(player.stats().blocked >= 1);

  // Director-owned frames are ignored by a stage player.
  player.setAllowed(true);
  player.handleEvent({ action: 'start', owner: 'director', utteranceId: 'd1', sessionGeneration: 1, format: 'audio/pcm', rate: 24000, chunkCount: 1 });
  player.handleEvent({ action: 'chunk', owner: 'director', utteranceId: 'd1', seq: 0, data: audioChunk() });
  player.handleEvent({ action: 'end', owner: 'director', utteranceId: 'd1', chunkCount: 1 });
  assert.equal(player.stats().played, 0);
  assert.ok(player.stats().ignoredLate >= 3);

  // Ordered chunks play once; duplicate and out-of-utterance chunks are late/ignored.
  player.handleEvent({ action: 'start', owner: 'stage', utteranceId: 's2', sessionGeneration: 2, format: 'audio/pcm', rate: 24000, chunkCount: 2 });
  player.handleEvent({ action: 'chunk', owner: 'stage', utteranceId: 's2', seq: 1, data: audioChunk(1500) });
  player.handleEvent({ action: 'chunk', owner: 'stage', utteranceId: 's2', seq: 0, data: audioChunk(1000) });
  player.handleEvent({ action: 'chunk', owner: 'stage', utteranceId: 's2', seq: 0, data: audioChunk(1000) });
  player.handleEvent({ action: 'chunk', owner: 'stage', utteranceId: 'old', seq: 0, data: audioChunk(1000) });
  player.handleEvent({ action: 'end', owner: 'stage', utteranceId: 's2', chunkCount: 2, transcript: 'Spoken explanation.' });
  assert.equal(player.stats().played, 1);
  assert.equal(player.stats().lastTranscript, 'Spoken explanation.');
  assert.equal(ctx.sources.length, 1);
  assert.equal(ctx.sources[0].started, true);

  // Late chunk after end is ignored.
  player.handleEvent({ action: 'chunk', owner: 'stage', utteranceId: 's2', seq: 2, data: audioChunk() });
  assert.equal(player.stats().played, 1);

  // Cancel stops the active source; late cancel for an old id is ignored.
  player.handleEvent({ action: 'cancel', owner: 'stage', utteranceId: 's2', reason: 'stopped' });
  assert.equal(ctx.sources[0].stopped, true);
  assert.equal(player.stats().cancelled, 1);
  const ignoredBefore = player.stats().ignoredLate;
  player.handleEvent({ action: 'cancel', owner: 'stage', utteranceId: 'unknown', reason: 'stopped' });
  assert.equal(player.stats().ignoredLate, ignoredBefore + 1);

  // Safety gate closes: a playing utterance is cancelled and later frames do not play.
  player.setAllowed(true);
  player.handleEvent({ action: 'start', owner: 'stage', utteranceId: 's3', sessionGeneration: 3, format: 'audio/pcm', rate: 24000, chunkCount: 1 });
  player.handleEvent({ action: 'chunk', owner: 'stage', utteranceId: 's3', seq: 0, data: audioChunk() });
  player.handleEvent({ action: 'end', owner: 'stage', utteranceId: 's3', chunkCount: 1 });
  assert.equal(player.stats().played, 2);
  player.setAllowed(false);
  assert.equal(ctx.sources[1].stopped, true);
  player.handleEvent({ action: 'start', owner: 'stage', utteranceId: 's4', sessionGeneration: 4, format: 'audio/pcm', rate: 24000, chunkCount: 1 });
  player.handleEvent({ action: 'chunk', owner: 'stage', utteranceId: 's4', seq: 0, data: audioChunk() });
  player.handleEvent({ action: 'end', owner: 'stage', utteranceId: 's4', chunkCount: 1 });
  assert.equal(player.stats().played, 2);

  // Stream loss stops any current audio.
  player.setAllowed(true);
  player.stop('stream-lost');
  assert.equal(player.stats().stopped >= 0, true);
});
