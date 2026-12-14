import type { IncomingMessage, ServerResponse } from 'node:http';
import { authorizeDirector, isLoopback } from './auth.ts';
import type { Settings } from './config.ts';
import type { Continuity } from './continuity.ts';
import type { IncomingStatement, IncomingTurn } from './context-contract.ts';
import type { RolloverContext, RolloverPolicy } from './rollover.ts';

export interface ContinuityRouteDeps {
  continuity: Continuity;
  settings: Settings;
  rollover?: RolloverPolicy;
  rolloverContext?: () => Omit<RolloverContext, 'now'>;
}

function recordBoolean(record: Record<string, unknown>, key: string): boolean {
  return record[key] === true;
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

class BodyTooLarge extends Error {}

async function readJson(req: IncomingMessage, limit: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new BodyTooLarge();
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (text.trim() === '') return null;
  return JSON.parse(text);
}

export async function handleContinuityRoute(
  req: IncomingMessage,
  res: ServerResponse,
  { continuity, settings, rollover, rolloverContext }: ContinuityRouteDeps,
): Promise<{ handled: boolean }> {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (!url.pathname.startsWith('/api/continuity')) return { handled: false };

  const loopback = isLoopback(req.socket.remoteAddress);
  const authorized =
    loopback ||
    authorizeDirector({
      token: settings.directorToken,
      loopback,
      authorization: req.headers.authorization,
    }) === 'director';
  if (!authorized) {
    json(res, 401, { error: 'Director authentication required.' });
    return { handled: true };
  }

  if (req.method !== 'GET' && req.headers.origin !== `http://${req.headers.host}`) {
    json(res, 403, { error: 'Unexpected origin.' });
    return { handled: true };
  }

  const context = (): Omit<RolloverContext, 'now'> =>
    rolloverContext?.() ?? {
      stopped: false,
      muted: false,
      mode: 'slides',
      productionId: 'unwired',
      contextMode: 'public',
    };

  const path = url.pathname;
  let body: unknown = null;
  if (req.method === 'POST') {
    try {
      body = await readJson(req, 64 * 1024);
    } catch (error) {
      json(res, error instanceof BodyTooLarge ? 413 : 400, {
        error: error instanceof BodyTooLarge ? 'Request body exceeds 64 KiB.' : 'A JSON body is required.',
      });
      return { handled: true };
    }
  }
  const record = (body ?? {}) as Record<string, unknown>;

  if (rollover && req.method === 'GET' && (path === '/api/continuity/rollover' || path === '/api/continuity/rollover/status')) {
    json(res, 200, { rollover: rollover.status(context()), continuity: await continuity.status() });
    return { handled: true };
  }
  if (rollover && req.method === 'POST' && path === '/api/continuity/rollover/arm') {
    const result = rollover.arm({
      consent: recordBoolean(record, 'consent'),
      ...(Number.isInteger(record.maxSessions) ? { maxSessions: Number(record.maxSessions) } : {}),
    });
    json(res, result.ok ? 200 : 400, result);
    return { handled: true };
  }
  if (rollover && req.method === 'POST' && path === '/api/continuity/rollover/disarm') {
    json(res, 200, { rollover: rollover.disarm(typeof record.reason === 'string' ? record.reason : undefined) });
    return { handled: true };
  }
  if (rollover && req.method === 'POST' && path === '/api/continuity/rollover/session') {
    if (typeof record.sessionId !== 'string' || !record.sessionId) {
      json(res, 400, { error: 'sessionId is required.' });
      return { handled: true };
    }
    const current = rollover.status(context());
    const result =
      current.state === 'transitioning'
        ? rollover.sessionCreated({ sessionId: record.sessionId })
        : rollover.sessionStarted({ sessionId: record.sessionId });
    json(res, result.ok ? 200 : 409, result);
    return { handled: true };
  }
  if (rollover && req.method === 'POST' && path === '/api/continuity/rollover/turn') {
    json(res, 200, { rollover: rollover.turnCompleted() });
    return { handled: true };
  }
  if (rollover && req.method === 'POST' && path === '/api/continuity/rollover/fail') {
    json(res, 200, {
      rollover: rollover.markFailure(typeof record.reason === 'string' ? record.reason : 'rollover failed'),
    });
    return { handled: true };
  }
  if (rollover && req.method === 'POST' && path === '/api/continuity/rollover/handoff') {
    if (typeof record.sessionId !== 'string' || !record.sessionId) {
      json(res, 400, { error: 'sessionId is required.' });
      return { handled: true };
    }
    const began = rollover.beginHandoff({ sessionId: record.sessionId, context: context() });
    if (!began.ok) {
      json(res, 409, began);
      return { handled: true };
    }
    const resumed = await continuity.resume();
    if (!resumed.ok) {
      const failed = rollover.markFailure(resumed.reason);
      json(res, 409, { ok: false, error: resumed.reason, rollover: failed, continuity: resumed.status });
      return { handled: true };
    }
    json(res, 200, {
      ok: true,
      rollover: rollover.status(context()),
      continuity: resumed.status,
      generationId: resumed.generationId,
      injectionId: resumed.injectionId,
    });
    return { handled: true };
  }
  if (req.method === 'GET' && (path === '/api/continuity' || path === '/api/continuity/status')) {
    json(res, 200, await continuity.status());
    return { handled: true };
  }
  if (req.method === 'GET' && path === '/api/continuity/notes') {
    json(res, 200, { ...(await continuity.view()), status: await continuity.status() });
    return { handled: true };
  }

  if (req.method === 'POST' && path === '/api/continuity/retention') {
    if (typeof record.enabled !== 'boolean') {
      json(res, 400, { error: 'enabled must be a boolean.' });
      return { handled: true };
    }
    json(res, 200, await continuity.setRetention(record.enabled));
    return { handled: true };
  }

  if (req.method === 'POST' && path === '/api/continuity/checkpoint') {
    const turns = Array.isArray(record.turns) ? (record.turns as IncomingTurn[]) : [];
    const decisions = Array.isArray(record.decisions) ? (record.decisions as IncomingStatement[]) : [];
    const openQuestions = Array.isArray(record.openQuestions) ? (record.openQuestions as IncomingStatement[]) : [];
    const result = await continuity.checkpoint({
      turns,
      decisions,
      openQuestions,
      ...(typeof record.summary === 'string' ? { summary: record.summary } : {}),
      ...(typeof record.providerGenerationId === 'string' ? { providerGenerationId: record.providerGenerationId } : {}),
      ...(typeof record.generationId === 'string' ? { generationId: record.generationId } : {}),
      ...(typeof record.reason === 'string' ? { reason: record.reason } : {}),
    });
    json(res, 200, result);
    return { handled: true };
  }

  if (req.method === 'POST' && path === '/api/continuity/handoff') {
    json(res, 200, await continuity.handoff(typeof record.reason === 'string' ? record.reason : 'operator handoff'));
    return { handled: true };
  }

  if (req.method === 'POST' && path === '/api/continuity/resume') {
    const result = await continuity.resume();
    json(res, result.ok ? 200 : 409, result);
    return { handled: true };
  }

  if (req.method === 'POST' && path === '/api/continuity/ack') {
    if (typeof record.injectionId !== 'string') {
      json(res, 400, { error: 'injectionId is required.' });
      return { handled: true };
    }
    const result = await continuity.ack(record.injectionId);
    json(res, result.ok ? 200 : 404, result);
    return { handled: true };
  }

  if (
    (req.method === 'POST' && path === '/api/continuity/clear') ||
    (req.method === 'DELETE' && (path === '/api/continuity/checkpoint' || path === '/api/continuity'))
  ) {
    json(res, 200, await continuity.clear());
    return { handled: true };
  }

  if (req.method === 'POST' && path === '/api/continuity/notes') {
    const result = await continuity.saveNotes({
      text: typeof record.text === 'string' ? record.text : '',
      consent: record.consent === true,
      ...(record.followUp === true ? { followUp: true } : {}),
    });
    json(res, result.ok ? 200 : 400, result);
    return { handled: true };
  }

  json(res, 404, { error: 'Not found.' });
  return { handled: true };
}
