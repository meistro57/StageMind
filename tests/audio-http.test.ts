import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { settingsFromEnv } from '../server/config.ts';
import { createHandler } from '../server/http.ts';
import { createBus } from '../server/events.ts';
import { createStage, handleStageRoute, loadDeck } from '../server/stage-http.ts';
import { createAudioHolder } from '../server/audio-state.ts';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const deck = await loadDeck(resolve(root, 'client/deck.json'));

async function start() {
  const settings = settingsFromEnv({ PORT: '3036', HOST: '127.0.0.1' } as NodeJS.ProcessEnv);
  const bus = createBus();
  const stage = createStage({ settings, bus, deck });
  const audio = createAudioHolder(bus);
  const handler = createHandler({
    settings,
    createSession: async () => ({ id: 'sess_a', sdp: 'v=0' }),
    hangupSession: async () => {},
    stage: (req, res) => handleStageRoute(req, res, { stage, bus, settings, audio }),
  });
  const server = createServer(handler);
  const port = await new Promise<number>((ok) => server.listen(0, '127.0.0.1', () => ok((server.address() as { port: number }).port)));
  (settings as { port: number }).port = port;
  (settings as { origin: string }).origin = `http://127.0.0.1:${port}`;
  return {
    base: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((done) => { server.close(() => done()); server.closeAllConnections?.(); }),
  };
}

test('the audience document reports arming, blocking and playback honestly', async () => {
  const app = await start();
  try {
    const post = (body: unknown) =>
      fetch(app.base + '/api/stage/audio/report', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: app.base },
        body: JSON.stringify(body),
      });
    const armed = await post({ phase: 'armed', reason: 'pre-show gesture accepted' });
    assert.equal(armed.status, 200);
    const blocked = await post({ phase: 'blocked', reason: 'autoplay blocked' });
    assert.equal(blocked.status, 200);
    const bad = await post({ phase: 'measured' });
    assert.equal(bad.status, 400);
    const state = await (await fetch(app.base + '/api/stage/audio')).json();
    assert.equal(state.audio.phase, 'blocked');
    assert.match(state.audio.reason, /autoplay/);
  } finally {
    await app.close();
  }
});

test('Voice Lab audio modules and the PCM AudioWorklet are served by exact local routes', async () => {
  const app = await start();
  try {
    for (const [path, expected] of [
      ['/live-speech-player.js', /createLiveSpeechPlayer/],
      ['/audio-engine.js', /createAudioEngine/],
      ['/audio-fixtures.js', /createSyntheticPcmChunks/],
      ['/audio-diagnostics.js', /createAudioDiagnostics/],
      ['/audio-mixer.js', /createChannelMixPlan/],
      ['/audio-simulator.js', /simulatePcmPlayback/],
      ['/voice-lab.js', /mountVoiceLab/],
      ['/microphone-capture.js', /createMicrophoneCapture/],
      ['/pcm-ring-player.worklet.js', /registerProcessor\('stagemind-pcm-ring-player'/],
      ['/pcm-capture.worklet.js', /registerProcessor\('stagemind-pcm-capture'/],
    ] as Array<[string, RegExp]>) {
      const response = await fetch(app.base + path);
      assert.equal(response.status, 200, `${path} must be served`);
      assert.match(response.headers.get('content-type') ?? '', /javascript/);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.match(await response.text(), expected);
    }
    const missing = await fetch(app.base + '/audio-unknown.js');
    assert.equal(missing.status, 404);
  } finally {
    await app.close();
  }
});
