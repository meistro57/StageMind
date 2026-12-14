import type { IncomingMessage, ServerResponse } from 'node:http';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { authorizeDirector, isLoopback } from './auth.ts';
import type { Settings } from './config.ts';
import type { CartridgeService } from './cartridge.ts';

export interface CartridgeRouteDeps {
  service: CartridgeService;
  settings: Settings;
}

const MAX_UPLOAD_BYTES = 64 * 1024 * 1024;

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

async function readRaw(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new BodyTooLarge();
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

async function readJson(req: IncomingMessage, limit: number): Promise<unknown> {
  const text = (await readRaw(req, limit)).toString('utf8');
  return text.trim() === '' ? null : JSON.parse(text);
}

export async function handleCartridgeRoute(
  req: IncomingMessage,
  res: ServerResponse,
  { service, settings }: CartridgeRouteDeps,
): Promise<{ handled: boolean }> {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (!url.pathname.startsWith('/api/cartridge')) return { handled: false };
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

  if (req.method === 'POST' && url.pathname === '/api/cartridge/preview') {
    let buffer: Buffer;
    try {
      buffer = await readRaw(req, MAX_UPLOAD_BYTES);
    } catch (error) {
      json(res, error instanceof BodyTooLarge ? 413 : 400, {
        error: error instanceof BodyTooLarge ? 'Cartridge upload exceeds 64 MiB.' : 'A cartridge upload is required.',
      });
      return { handled: true };
    }
    const result = await service.previewBuffer(buffer);
    json(res, result.ok ? 200 : 400, result);
    return { handled: true };
  }

  if (req.method === 'POST' && url.pathname === '/api/cartridge/install') {
    let payload: unknown;
    try {
      payload = await readJson(req, 8192);
    } catch {
      json(res, 400, { error: 'A JSON install choice is required.' });
      return { handled: true };
    }
    const record = (payload ?? {}) as Record<string, unknown>;
    if (typeof record.previewId !== 'string' || !record.previewId) {
      json(res, 400, { error: 'previewId is required.' });
      return { handled: true };
    }
    const conflict = record.conflict === 'new-id' || record.conflict === 'replace' || record.conflict === 'reject'
      ? record.conflict
      : undefined;
    const result = await service.install(record.previewId, {
      ...(conflict ? { conflict } : {}),
      ...(typeof record.newId === 'string' ? { newId: record.newId } : {}),
      ...(record.confirmReplace === true ? { confirmReplace: true } : {}),
    });
    json(res, result.ok ? 200 : 409, result);
    return { handled: true };
  }

  if (req.method === 'DELETE' && url.pathname.startsWith('/api/cartridge/preview/')) {
    const previewId = decodeURIComponent(url.pathname.slice('/api/cartridge/preview/'.length));
    await service.cancel(previewId);
    json(res, 200, { ok: true });
    return { handled: true };
  }

  if (req.method === 'GET' && url.pathname === '/api/cartridge/export') {
    const id = url.searchParams.get('id') ?? '';
    const includePrivate = url.searchParams.get('includePrivate') === '1';
    const result = await service.exportProduction(id, includePrivate);
    if (!result.ok) {
      json(res, 400, result);
      return { handled: true };
    }
    res.writeHead(200, {
      'content-type': 'application/zip',
      'cache-control': 'no-store',
      'content-disposition': `attachment; filename="${result.filename.replace(/"/g, '')}"`,
    });
    try {
      await pipeline(createReadStream(result.path), res);
    } finally {
      await result.cleanup();
    }
    return { handled: true };
  }

  json(res, 404, { error: 'Not found.' });
  return { handled: true };
}
