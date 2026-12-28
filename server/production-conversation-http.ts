import type { IncomingMessage, ServerResponse } from 'node:http';
import { authorizeDirector, isLoopback } from './auth.ts';
import type { Settings } from './config.ts';
import type { LiveCanvasController, LiveSafety } from './live-visual.ts';
import type { ProductionCanvasMemoryController } from './production-canvas-memory.ts';
import type { ProductionConversationController } from './production-conversation.ts';

export interface ProductionConversationRouteDeps {
  conversation: ProductionConversationController;
  memory: ProductionCanvasMemoryController;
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

async function readJson(req: IncomingMessage, limit = 64 * 1024): Promise<unknown> {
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

function canvasState(liveCanvas: LiveCanvasController, safety: () => LiveSafety) {
  return { ...liveCanvas.directorState(), safety: safety() };
}

export async function handleProductionConversationRoute(
  req: IncomingMessage,
  res: ServerResponse,
  { conversation, memory, liveCanvas, settings, safety }: ProductionConversationRouteDeps,
): Promise<{ handled: boolean }> {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const path = url.pathname;
  if (!path.startsWith('/api/live-canvas/conversation') && !path.startsWith('/api/live-canvas/memory')) {
    return { handled: false };
  }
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

  if (req.method === 'GET' && path === '/api/live-canvas/conversation/state') {
    json(res, 200, {
      ok: true,
      conversation: conversation.state(),
      canvas: canvasState(liveCanvas, safety),
    });
    return { handled: true };
  }

  if (req.method === 'GET' && path === '/api/live-canvas/memory') {
    const search = url.searchParams.get('q') ?? url.searchParams.get('search') ?? '';
    json(res, 200, { ok: true, memory: await memory.view(search) });
    return { handled: true };
  }

  let body: Record<string, unknown> = {};
  if (req.method === 'POST') {
    let parsed: unknown;
    try {
      parsed = await readJson(req);
    } catch (error) {
      json(res, error instanceof BodyTooLarge ? 413 : 400, {
        error: error instanceof BodyTooLarge ? 'Request body exceeds 64 KiB.' : 'A JSON body is required.',
      });
      return { handled: true };
    }
    if (parsed === null) parsed = {};
    if (typeof parsed !== 'object' || Array.isArray(parsed)) {
      json(res, 400, { error: 'A JSON object body is required.' });
      return { handled: true };
    }
    body = parsed as Record<string, unknown>;
  }

  if (req.method === 'POST' && path === '/api/live-canvas/conversation/connect') {
    const result = await conversation.connect();
    json(res, result.ok ? 200 : 409, { ...result, canvas: canvasState(liveCanvas, safety) });
    return { handled: true };
  }
  if (req.method === 'POST' && path === '/api/live-canvas/conversation/disconnect') {
    const result = await conversation.disconnect();
    json(res, 200, { ...result, canvas: canvasState(liveCanvas, safety) });
    return { handled: true };
  }
  if (req.method === 'POST' && path === '/api/live-canvas/conversation/terminate') {
    const result = await conversation.terminate();
    json(res, result.ok ? 200 : 409, { ...result, canvas: canvasState(liveCanvas, safety) });
    return { handled: true };
  }
  if (req.method === 'POST' && path === '/api/live-canvas/conversation/interrupt') {
    const result = conversation.interrupt(typeof body.reason === 'string' && body.reason ? body.reason.slice(0, 80) : 'operator');
    json(res, 200, { ...result, canvas: canvasState(liveCanvas, safety) });
    return { handled: true };
  }
  if (req.method === 'POST' && path === '/api/live-canvas/conversation/audio-output') {
    const owner = body.owner;
    if (owner !== 'off' && owner !== 'director' && owner !== 'stage') {
      json(res, 400, { ok: false, error: 'owner must be off, director or stage.' });
      return { handled: true };
    }
    const result = conversation.setAudioOutput(owner);
    json(res, result.ok ? 200 : 400, result);
    return { handled: true };
  }
  if (req.method === 'POST' && path === '/api/live-canvas/conversation/microphone/start') {
    const config = body.config && typeof body.config === 'object' && !Array.isArray(body.config) ? body.config : body;
    const result = conversation.startMicrophone(config);
    json(res, result.ok ? 200 : 409, { ...result, canvas: canvasState(liveCanvas, safety) });
    return { handled: true };
  }
  if (req.method === 'POST' && path === '/api/live-canvas/conversation/microphone/stop') {
    const reason = typeof body.reason === 'string' && body.reason ? body.reason.slice(0, 80) : 'operator';
    const result = conversation.stopMicrophone(reason);
    json(res, 200, { ...result, canvas: canvasState(liveCanvas, safety) });
    return { handled: true };
  }
  if (req.method === 'POST' && path === '/api/live-canvas/conversation/microphone/mute') {
    if (typeof body.muted !== 'boolean') {
      json(res, 400, { ok: false, error: 'muted must be a boolean.' });
      return { handled: true };
    }
    const result = conversation.setMicrophoneMuted(body.muted);
    json(res, result.ok ? 200 : 400, { ...result, canvas: canvasState(liveCanvas, safety) });
    return { handled: true };
  }
  if (req.method === 'POST' && path === '/api/live-canvas/conversation/audio-input') {
    if (typeof body.chunk !== 'string' || !body.chunk) {
      json(res, 400, { ok: false, error: 'chunk is required.' });
      return { handled: true };
    }
    const seq = typeof body.seq === 'number' && Number.isInteger(body.seq) && body.seq >= 0 ? body.seq : undefined;
    const sampleRate = typeof body.sampleRate === 'number' ? body.sampleRate : undefined;
    const channels = typeof body.channels === 'number' ? body.channels : undefined;
    const captureId = typeof body.captureId === 'string' && body.captureId ? body.captureId.slice(0, 80) : undefined;
    const result = await conversation.appendAudioInput({
      chunk: body.chunk,
      ...(seq === undefined ? {} : { seq }),
      ...(sampleRate === undefined ? {} : { sampleRate }),
      ...(channels === undefined ? {} : { channels }),
      ...(captureId === undefined ? {} : { captureId }),
    });
    const status = result.ok
      ? 200
      : result.code === 'audio.invalid' || result.code === 'audio.empty' || result.code === 'audio.too_large' || result.code === 'audio.unaligned' || result.code === 'audio.sample_rate' || result.code === 'audio.channels'
        ? 400
        : 409;
    json(res, status, { ...result, canvas: canvasState(liveCanvas, safety) });
    return { handled: true };
  }
  if (req.method === 'POST' && path === '/api/live-canvas/conversation/message') {
    if (typeof body.message !== 'string' || !body.message.trim()) {
      json(res, 400, { ok: false, error: 'message is required.' });
      return { handled: true };
    }
    if (body.message.length > 4000) {
      json(res, 400, { ok: false, error: 'message exceeds 4000 characters.' });
      return { handled: true };
    }
    const result = await conversation.message({
      message: body.message,
      ...(typeof body.speak === 'boolean' ? { speak: body.speak } : {}),
    });
    json(res, result.ok ? 200 : result.busy ? 409 : 502, {
      ...result,
      canvas: canvasState(liveCanvas, safety),
    });
    return { handled: true };
  }
  if (req.method === 'POST' && path === '/api/live-canvas/memory/save') {
    const result = await memory.save({
      ...(typeof body.title === 'string' ? { title: body.title } : {}),
      ...(typeof body.tags === 'string' || Array.isArray(body.tags) ? { tags: body.tags as string | string[] } : {}),
      ...(body.newDrawing !== undefined ? { newDrawing: body.newDrawing === true } : {}),
    });
    json(res, result.ok ? 200 : 409, { ...result, canvas: canvasState(liveCanvas, safety) });
    return { handled: true };
  }
  if (req.method === 'POST' && path === '/api/live-canvas/memory/restore') {
    const result = await memory.restore({
      ...(typeof body.recordId === 'string' && body.recordId ? { recordId: body.recordId } : {}),
      ...(typeof body.drawingId === 'string' && body.drawingId ? { drawingId: body.drawingId } : {}),
      ...(typeof body.version === 'number' && Number.isInteger(body.version) ? { version: body.version } : {}),
      ...(typeof body.query === 'string' && body.query.trim() ? { query: body.query.trim() } : {}),
    });
    json(res, result.ok ? 200 : 409, { ...result, canvas: canvasState(liveCanvas, safety) });
    return { handled: true };
  }
  if (req.method === 'POST' && path === '/api/live-canvas/memory/compare') {
    const result = await memory.compare({
      ...(typeof body.drawingId === 'string' && body.drawingId ? { drawingId: body.drawingId } : {}),
      ...(typeof body.recordId === 'string' && body.recordId ? { recordId: body.recordId } : {}),
    });
    json(res, result.ok ? 200 : 409, result);
    return { handled: true };
  }
  if (req.method === 'POST' && path === '/api/live-canvas/memory/delete') {
    const result = await memory.delete({
      ...(typeof body.drawingId === 'string' && body.drawingId ? { drawingId: body.drawingId } : {}),
      ...(typeof body.recordId === 'string' && body.recordId ? { recordId: body.recordId } : {}),
    });
    json(res, result.ok ? 200 : 409, result);
    return { handled: true };
  }

  json(res, 404, { error: 'Not found.' });
  return { handled: true };
}
