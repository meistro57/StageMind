import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { settingsFromEnv } from '../server/config.ts';
import { createHandler } from '../server/http.ts';
import { createContinuity } from '../server/continuity.ts';
import { createMemoryCheckpointStore } from '../server/checkpoint-store.ts';
import { createRolloverPolicy } from '../server/rollover.ts';
import { handleContinuityRoute } from '../server/continuity-http.ts';
import { composePlanBriefing } from '../server/presentation-plan.ts';
import { initialStage, type Deck } from '../server/stage.ts';

const DECK: Deck = { slides: [{ title: 'One', body: 'First' }] };

async function start() {
  let clock = 1_800_000_000_000;
  const settings = settingsFromEnv({ PORT: '3035', CONTEXT_RETENTION: '1' } as NodeJS.ProcessEnv);
  const continuity = createContinuity({
    store: createMemoryCheckpointStore(),
    mode: 'private',
    production: { id: 'prod-roll' },
    now: () => clock,
    retentionDefault: true,
    plan: () => composePlanBriefing(DECK, initialStage(DECK), { deckPath: 'roll.json' }),
  });
  const rollover = createRolloverPolicy({
    now: () => clock,
    sessionDeadlineMs: 120_000,
    leadMs: 20_000,
    turnGraceMs: 0,
    productionId: 'prod-roll',
    contextMode: 'private',
  });
  const handler = createHandler({
    settings,
    createSession: async () => ({ id: 'unused', sdp: 'v=0\r\nanswer' }),
    hangupSession: async () => {},
    stage: async (req, res) => {
      const result = await handleContinuityRoute(req, res, {
        continuity,
        settings,
        rollover,
        rolloverContext: () => ({
          stopped: false,
          muted: false,
          mode: 'slides',
          productionId: 'prod-roll',
          contextMode: 'private',
        }),
      });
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
    advance(ms: number) {
      clock += ms;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}

async function post(base: string, path: string, body: unknown) {
  return fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base },
    body: JSON.stringify(body),
  });
}

test('continuous voice is off by default and requires explicit consent', async () => {
  const app = await start();
  try {
    const status = await (await fetch(app.base + '/api/continuity/rollover')).json();
    assert.equal(status.rollover.state, 'off');
    assert.equal(status.rollover.defaultOff, true);
    const refused = await post(app.base, '/api/continuity/rollover/arm', { consent: false });
    assert.equal(refused.status, 400);
  } finally {
    await app.close();
  }
});

test('an armed rollover hands off once, resumes continuity and then accepts the new session', async () => {
  const app = await start();
  try {
    const checkpoint = await post(app.base, '/api/continuity/checkpoint', {
      turns: [{ role: 'user', text: 'A retained decision', completed: true }],
    });
    assert.equal(checkpoint.status, 200);
    const armed = await post(app.base, '/api/continuity/rollover/arm', { consent: true, maxSessions: 3 });
    assert.equal(armed.status, 200);
    const started = await post(app.base, '/api/continuity/rollover/session', { sessionId: 'sess-a' });
    assert.equal(started.status, 200);
    const before = await (await fetch(app.base + '/api/continuity/rollover')).json();
    assert.equal(before.rollover.handoffDue, false);

    app.advance(100_000);
    const due = await (await fetch(app.base + '/api/continuity/rollover')).json();
    assert.equal(due.rollover.handoffDue, true);
    const handoff = await post(app.base, '/api/continuity/rollover/handoff', { sessionId: 'sess-a' });
    assert.equal(handoff.status, 200);
    const handoffBody = await handoff.json();
    assert.equal(handoffBody.ok, true);
    assert.ok(handoffBody.generationId);
    assert.equal(handoffBody.rollover.state, 'transitioning');

    const next = await post(app.base, '/api/continuity/rollover/session', { sessionId: 'sess-b' });
    assert.equal(next.status, 200);
    const after = await (await fetch(app.base + '/api/continuity/rollover')).json();
    assert.equal(after.rollover.state, 'armed');
    assert.equal(after.rollover.sessionCount, 2);
    assert.equal(after.rollover.activeSessionId, 'sess-b');

    const duplicate = await post(app.base, '/api/continuity/rollover/handoff', { sessionId: 'sess-b' });
    assert.equal(duplicate.status, 409, 'a second handoff before the next deadline must be refused');
  } finally {
    await app.close();
  }
});

test('a failed rollover returns to explicit operator control', async () => {
  const app = await start();
  try {
    await post(app.base, '/api/continuity/rollover/arm', { consent: true });
    await post(app.base, '/api/continuity/rollover/session', { sessionId: 'sess-a' });
    app.advance(100_000);
    const failed = await post(app.base, '/api/continuity/rollover/fail', { reason: 'provider refused' });
    assert.equal(failed.status, 200);
    const body = await failed.json();
    assert.equal(body.rollover.armed, false);
    assert.match(body.rollover.lastError, /provider refused/);
  } finally {
    await app.close();
  }
});

test('the director console exposes explicit consent and disarm controls', () => {
  const html = readFileSync(resolve('client/director.html'), 'utf8');
  const js = readFileSync(resolve('client/director.js'), 'utf8');
  assert.match(html, /id="rollover-consent"/);
  assert.match(html, /id="rollover-arm"/);
  assert.match(html, /id="rollover-disarm"/);
  assert.match(html, /type="checkbox"/);
  assert.match(js, /\/api\/continuity\/rollover\/arm/);
  assert.match(js, /\/api\/continuity\/rollover\/disarm/);
  assert.match(js, /Consent is required/);
});
