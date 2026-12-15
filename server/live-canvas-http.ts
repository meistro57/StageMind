import type { IncomingMessage, ServerResponse } from 'node:http';
import { authorizeDirector, isLoopback } from './auth.ts';
import type { Settings } from './config.ts';
import type { CanvasPatch, CanvasPatchOp, LiveCanvasController, LiveSafety } from './live-visual.ts';

export interface LiveCanvasRouteDeps {
  liveCanvas: LiveCanvasController;
  settings: Settings;
  safety: () => LiveSafety;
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
  return text.trim() === '' ? null : JSON.parse(text);
}

export async function handleLiveCanvasRoute(
  req: IncomingMessage,
  res: ServerResponse,
  { liveCanvas, settings, safety }: LiveCanvasRouteDeps,
): Promise<{ handled: boolean }> {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (!url.pathname.startsWith('/api/live-canvas')) return { handled: false };
  const loopback = isLoopback(req.socket.remoteAddress);
  const director =
    loopback ||
    authorizeDirector({ token: settings.directorToken, loopback, authorization: req.headers.authorization }) ===
      'director';
  if (!director) {
    json(res, 401, { error: 'Director authentication required.' });
    return { handled: true };
  }
  if (req.method !== 'GET' && req.headers.origin !== `http://${req.headers.host}`) {
    json(res, 403, { error: 'Unexpected origin.' });
    return { handled: true };
  }

  if (req.method === 'GET' && url.pathname === '/api/live-canvas/state') {
    const state = liveCanvas.directorState();
    json(res, 200, { ...state, safety: safety() });
    return { handled: true };
  }
  if (req.method === 'GET' && url.pathname === '/api/live-canvas/export') {
    const document = liveCanvas.exportVisual();
    if (!document) {
      json(res, 404, { error: 'There is no approved live canvas to export.' });
      return { handled: true };
    }
    const payload = JSON.stringify(document, null, 2);
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-disposition': `attachment; filename="${document.id}.json"`,
      'content-length': Buffer.byteLength(payload),
    });
    res.end(payload);
    return { handled: true };
  }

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

  if (req.method === 'POST' && url.pathname === '/api/live-canvas/authoring') {
    if (typeof record.enabled !== 'boolean') {
      json(res, 400, { error: 'enabled must be a boolean.' });
      return { handled: true };
    }
    liveCanvas.syncSafety(safety());
    liveCanvas.setAuthoring(record.enabled);
    json(res, 200, { ok: true, state: liveCanvas.directorState() });
    return { handled: true };
  }
  if (req.method === 'POST' && url.pathname === '/api/live-canvas/direct') {
    if (typeof record.enabled !== 'boolean') {
      json(res, 400, { error: 'enabled must be a boolean.' });
      return { handled: true };
    }
    liveCanvas.syncSafety(safety());
    liveCanvas.setDirectMode(record.enabled);
    json(res, 200, { ok: true, state: liveCanvas.directorState() });
    return { handled: true };
  }
  if (req.method === 'POST' && url.pathname === '/api/live-canvas/live-sketch') {
    const action = typeof record.action === 'string' ? record.action : '';
    liveCanvas.syncSafety(safety());
    const result = liveCanvas.liveSketchCommand(action, {
      ...(typeof record.speed === 'number' ? { speed: record.speed } : {}),
    });
    const status = result.ok ? 200 : result.code === 'live_sketch.invalid' ? 400 : 409;
    json(res, status, {
      ...result,
      ...(result.ok ? {} : { error: result.error }),
      state: { ...liveCanvas.directorState(), safety: safety() },
    });
    return { handled: true };
  }
  if (req.method === 'POST' && url.pathname === '/api/live-canvas/working-draft-inspection') {
    if (typeof record.enabled !== 'boolean') {
      json(res, 400, { error: 'enabled must be a boolean.' });
      return { handled: true };
    }
    liveCanvas.setWorkingDraftInspection(record.enabled);
    json(res, 200, { ok: true, state: liveCanvas.directorState() });
    return { handled: true };
  }
  if (req.method === 'POST' && url.pathname === '/api/live-canvas/pending-undo') {
    const result = liveCanvas.undoPending(safety());
    json(res, result.ok ? 200 : 409, result);
    return { handled: true };
  }
  if (req.method === 'POST' && url.pathname === '/api/live-canvas/intent') {
    liveCanvas.setIntent(typeof record.intent === 'string' ? record.intent : '');
    json(res, 200, { ok: true, state: liveCanvas.directorState() });
    return { handled: true };
  }
  if (req.method === 'POST' && url.pathname === '/api/live-canvas/patch') {
    if (!Number.isInteger(record.baseRevision) || typeof record.requestId !== 'string' || !Array.isArray(record.ops)) {
      json(res, 400, { error: 'baseRevision, requestId and ops are required.' });
      return { handled: true };
    }
    const scope = liveCanvas.scope();
    const patch: CanvasPatch = {
      productionId: scope.productionId,
      productionRevision: scope.productionRevision,
      activationEpoch: scope.activationEpoch,
      sessionGeneration: scope.sessionGeneration,
      baseRevision: Number(record.baseRevision),
      requestId: record.requestId,
      ops: record.ops as CanvasPatchOp[],
    };
    const result = liveCanvas.applyPatch(patch, safety());
    json(res, result.ok ? 200 : 409, result);
    return { handled: true };
  }
  if (req.method === 'POST' && url.pathname === '/api/live-canvas/approve') {
    if (!Number.isInteger(record.revision)) {
      json(res, 400, { error: 'revision is required.' });
      return { handled: true };
    }
    const result = liveCanvas.approve(Number(record.revision), safety());
    json(res, result.ok ? 200 : 409, result);
    return { handled: true };
  }
  if (req.method === 'POST' && url.pathname === '/api/live-canvas/reject') {
    json(res, 200, liveCanvas.reject());
    return { handled: true };
  }
  if (req.method === 'POST' && url.pathname === '/api/live-canvas/clear') {
    json(res, 200, liveCanvas.clear());
    return { handled: true };
  }
  if (req.method === 'POST' && url.pathname === '/api/live-canvas/undo') {
    const result = liveCanvas.undo(safety());
    json(res, result.ok ? 200 : 409, result);
    return { handled: true };
  }

  json(res, 404, { error: 'Not found.' });
  return { handled: true };
}
