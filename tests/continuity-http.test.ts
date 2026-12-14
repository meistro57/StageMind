import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { settingsFromEnv } from '../server/config.ts';
import { createHandler } from '../server/http.ts';
import { createContinuity } from '../server/continuity.ts';
import { createMemoryCheckpointStore } from '../server/checkpoint-store.ts';
import { handleContinuityRoute } from '../server/continuity-http.ts';
import { composePlanBriefing } from '../server/presentation-plan.ts';
import { initialStage, type Deck } from '../server/stage.ts';

const now = 1_800_000_000_000;
let counter = 0;
const idOptions = { random: (size: number) => Buffer.alloc(size, ++counter) };
const DECK: Deck = { slides: [{ title: 'One', body: 'First' }, { title: 'Two', body: 'Second' }] };

function makeContinuity() {
  const store = createMemoryCheckpointStore();
  return createContinuity({
    store,
    mode: 'private',
    production: { id: 'prod-http', title: 'HTTP show' },
    now: () => now,
    idOptions,
    plan: () => composePlanBriefing(DECK, initialStage(DECK), { deckPath: 'http.json' }),
    scene: () => ({
      deckId: 'http.json#2',
      slide: 0,
      total: 2,
      mode: 'slides',
      stopped: false,
      muted: false,
      revision: 1,
      capturedAt: now,
    }),
    retentionDefault: true,
    budgetChars: 1200,
  });
}

async function start() {
  const settings = settingsFromEnv({
    PORT: '3033',
    OPENAI_API_KEY: 'sk-test-not-real',
    CONTEXT_RETENTION: '1',
  } as NodeJS.ProcessEnv);
  const continuity = makeContinuity();
  const handler = createHandler({
    settings,
    createSession: async () => ({ id: 'sess_x', sdp: 'v=0\r\nanswer' }),
    hangupSession: async () => {},
    continuity: { takeOpening: () => continuity.takeOpening() },
    stage: async (req, res) => {
      const result = await handleContinuityRoute(req, res, { continuity, settings });
      return result.handled ? result : { handled: false };
    },
  });
  const server = createServer(handler);
  const port = await new Promise<number>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port)),
  );
  (settings as { port: number }).port = port;
  (settings as { origin: string }).origin = `http://127.0.0.1:${port}`;
  return {
    base: `http://127.0.0.1:${port}`,
    settings,
    continuity,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}

async function post(base: string, path: string, body: unknown, headers: Record<string, string> = {}) {
  return fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base, ...headers },
    body: JSON.stringify(body),
  });
}

test('the continuity surface is director-only and origin-checked', async () => {
  const app = await start();
  try {
    const status = await fetch(app.base + '/api/continuity/status');
    assert.equal(status.status, 200);
    const noOrigin = await fetch(app.base + '/api/continuity/retention', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(noOrigin.status, 403);
    const on = await post(app.base, '/api/continuity/retention', { enabled: true });
    assert.equal(on.status, 200);
    const saved = await post(app.base, '/api/continuity/checkpoint', {
      turns: [{ role: 'user', text: 'We approved the plan.', completed: true }],
      openQuestions: [{ text: 'Who follows up?' }],
    });
    assert.equal(saved.status, 200);
    const savedBody = await saved.json();
    assert.equal(savedBody.stored, true);
    const notes = await post(app.base, '/api/continuity/notes', {
      text: 'The room asked about timing.',
      consent: true,
      followUp: true,
    });
    assert.equal(notes.status, 200);
    const notesBody = await notes.json();
    assert.match(notesBody.followUpDraft, /Follow-up draft/);
    const view = await (await fetch(app.base + '/api/continuity/notes')).json();
    assert.match(view.meetingNotes, /timing/);
  } finally {
    await app.close();
  }
});

test('resume is explicit and the next session receives one rehydration briefing', async () => {
  const app = await start();
  try {
    await post(app.base, '/api/continuity/checkpoint', {
      turns: [{ role: 'user', text: 'A retained fact.', completed: true }],
    });
    const resumed = await post(app.base, '/api/continuity/resume', {});
    assert.equal(resumed.status, 200);
    const resumedBody = await resumed.json();
    assert.equal(resumedBody.ok, true);
    assert.match(resumedBody.briefing, /A retained fact/);
    const sdp = 'v=0\r\n' + 'x'.repeat(32);
    const first = await post(app.base, '/api/sessions', { sdp });
    assert.equal(first.status, 201);
    const firstBody = await first.json();
    assert.match(firstBody.context.rehydration.briefing, /A retained fact/);
    assert.equal(firstBody.context.rehydration.providerConversationIdentity, 'does_not_persist');
    const second = await post(app.base, '/api/sessions', { sdp });
    const secondBody = await second.json();
    assert.equal(secondBody.context, undefined, 'a generation cannot receive the briefing twice');
  } finally {
    await app.close();
  }
});

test('a non-loopback caller without a director token is refused', async () => {
  const settings = settingsFromEnv({ PORT: '3034', DIRECTOR_TOKEN: 'a'.repeat(16) } as NodeJS.ProcessEnv);
  const continuity = makeContinuity();
  const req = {
    url: '/api/continuity/status',
    method: 'GET',
    headers: { host: '10.0.0.9:3034' },
    socket: { remoteAddress: '10.0.0.9' },
  } as unknown as IncomingMessage;
  let status = 0;
  let payload = '';
  const res = {
    writeHead(code: number) {
      status = code;
    },
    end(body: string) {
      payload = body;
    },
  } as unknown as ServerResponse;
  const result = await handleContinuityRoute(req, res, { continuity, settings });
  assert.equal(result.handled, true);
  assert.equal(status, 401);
  assert.match(payload, /Director authentication/);
});
