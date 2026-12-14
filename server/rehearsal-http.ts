import type { IncomingMessage, ServerResponse } from 'node:http';
import { authorizeDirector, isLoopback } from './auth.ts';
import type { Settings } from './config.ts';
import type { RehearsalCorrection, RehearsalService, RehearsalStatus } from './rehearsal.ts';

export interface RehearsalRouteDeps {
  service: RehearsalService;
  settings: Settings;
}

const MAX_ASSET_BYTES = 20 * 1024 * 1024;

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

async function readJson(req: IncomingMessage, limit = 64 * 1024): Promise<unknown> {
  const text = (await readRaw(req, limit)).toString('utf8');
  return text.trim() === '' ? null : JSON.parse(text);
}

function statusOf(value: unknown): RehearsalStatus | null {
  return value === 'accepted' || value === 'rejected' || value === 'proposed' ? value : null;
}

export async function handleRehearsalRoute(
  req: IncomingMessage,
  res: ServerResponse,
  { service, settings }: RehearsalRouteDeps,
): Promise<{ handled: boolean }> {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (!url.pathname.startsWith('/api/rehearsal')) return { handled: false };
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

  try {
    if (req.method === 'GET' && url.pathname === '/api/rehearsal/draft') {
      const productionId = url.searchParams.get('productionId') ?? '';
      const revision = Number(url.searchParams.get('productionRevision'));
      const draft = await service.read(productionId, revision);
      if (!draft) {
        json(res, 404, { error: 'No rehearsal draft exists for that production revision.' });
        return { handled: true };
      }
      json(res, 200, { draft });
      return { handled: true };
    }

    if (req.method === 'POST' && url.pathname === '/api/rehearsal/asset') {
      const filenameHeader = req.headers['x-filename'];
      const filename = Array.isArray(filenameHeader) ? filenameHeader[0] : filenameHeader;
      if (!filename) {
        json(res, 400, { error: 'x-filename is required.' });
        return { handled: true };
      }
      const body = await readJsonOrError(req, 0);
      if (body instanceof Error) {
        json(res, body instanceof BodyTooLarge ? 413 : 400, { error: 'A local audio asset is required.' });
        return { handled: true };
      }
      const productionId = url.searchParams.get('productionId') ?? '';
      const productionRevision = Number(url.searchParams.get('productionRevision'));
      const expectedRevision = url.searchParams.get('expectedRevision');
      const result = await service.addAsset({
        productionId,
        productionRevision,
        ...(expectedRevision ? { expectedRevision: Number(expectedRevision) } : {}),
        filename,
        contentType: Array.isArray(req.headers['content-type']) ? req.headers['content-type'][0]! : req.headers['content-type'] ?? 'application/octet-stream',
        buffer: body,
      });
      json(res, 200, { ok: true, asset: result.asset, draft: result.draft });
      return { handled: true };
    }

    let payload: unknown = null;
    if (req.method === 'POST' || req.method === 'DELETE') {
      try {
        payload = await readJson(req);
      } catch (error) {
        json(res, error instanceof BodyTooLarge ? 413 : 400, { error: 'A JSON body is required.' });
        return { handled: true };
      }
    }
    const record = (payload ?? {}) as Record<string, unknown>;
    const productionId = typeof record.productionId === 'string' ? record.productionId : '';
    const productionRevision = Number(record.productionRevision);
    const expectedRevision = Number.isInteger(record.expectedRevision) ? Number(record.expectedRevision) : undefined;

    if (req.method === 'POST' && url.pathname === '/api/rehearsal/start') {
      const result = await service.start(productionId, Number.isInteger(productionRevision) ? productionRevision : undefined);
      json(res, 200, result);
      return { handled: true };
    }
    if (req.method === 'POST' && url.pathname === '/api/rehearsal/note') {
      const draft = await service.addNote({
        productionId,
        productionRevision,
        ...(expectedRevision === undefined ? {} : { expectedRevision }),
        ...(typeof record.sceneId === 'string' ? { sceneId: record.sceneId } : {}),
        text: typeof record.text === 'string' ? record.text : '',
      });
      json(res, 200, { draft });
      return { handled: true };
    }
    if (req.method === 'POST' && url.pathname === '/api/rehearsal/correction') {
      const draft = await service.addCorrection({
        productionId,
        productionRevision,
        ...(expectedRevision === undefined ? {} : { expectedRevision }),
        kind: String(record.kind ?? '') as RehearsalCorrection['kind'],
        ...(typeof record.sceneId === 'string' ? { sceneId: record.sceneId } : {}),
        ...(typeof record.cueName === 'string' ? { cueName: record.cueName } : {}),
        ...(typeof record.value === 'string' ? { value: record.value } : {}),
        ...(typeof record.assetId === 'string' ? { assetId: record.assetId } : {}),
        ...(typeof record.visualId === 'string' ? { visualId: record.visualId } : {}),
        ...(typeof record.note === 'string' ? { note: record.note } : {}),
      });
      json(res, 200, { draft });
      return { handled: true };
    }
    if (req.method === 'POST' && url.pathname === '/api/rehearsal/status') {
      const status = statusOf(record.status);
      if (!status) {
        json(res, 400, { error: 'status must be proposed, accepted or rejected.' });
        return { handled: true };
      }
      const draft = await service.setStatus({
        productionId,
        productionRevision,
        ...(expectedRevision === undefined ? {} : { expectedRevision }),
        id: String(record.id ?? ''),
        status,
      });
      json(res, 200, { draft });
      return { handled: true };
    }
    if (req.method === 'POST' && url.pathname === '/api/rehearsal/delete') {
      const draft = await service.deleteItem({
        productionId,
        productionRevision,
        ...(expectedRevision === undefined ? {} : { expectedRevision }),
        id: String(record.id ?? ''),
      });
      json(res, 200, { draft });
      return { handled: true };
    }
    if (req.method === 'POST' && url.pathname === '/api/rehearsal/visual') {
      const draft = await service.addVisual({
        productionId,
        productionRevision,
        ...(expectedRevision === undefined ? {} : { expectedRevision }),
        ...(typeof record.sceneId === 'string' ? { sceneId: record.sceneId } : {}),
        ...(typeof record.visualId === 'string' ? { visualId: record.visualId } : {}),
      });
      json(res, 200, { draft });
      return { handled: true };
    }
    if (req.method === 'POST' && url.pathname === '/api/rehearsal/voice') {
      const draft = await service.addVoiceSuggestion({
        productionId,
        productionRevision,
        ...(expectedRevision === undefined ? {} : { expectedRevision }),
        consent: record.consent === true,
        ...(typeof record.sceneId === 'string' ? { sceneId: record.sceneId } : {}),
        text: typeof record.text === 'string' ? record.text : '',
        ...(typeof record.kind === 'string' ? { kind: record.kind as RehearsalCorrection['kind'] } : {}),
      });
      json(res, 200, { draft });
      return { handled: true };
    }
    if (req.method === 'POST' && url.pathname === '/api/rehearsal/preview') {
      const draft = await service.read(productionId, productionRevision);
      if (!draft) {
        json(res, 404, { error: 'No rehearsal draft exists.' });
        return { handled: true };
      }
      if (expectedRevision !== undefined && expectedRevision !== draft.revision) {
        json(res, 409, { error: `Draft revision is ${draft.revision}, not ${expectedRevision}.` });
        return { handled: true };
      }
      const preview = await service.preview(draft, typeof record.newId === 'string' ? record.newId : undefined);
      json(res, 200, { draft, preview });
      return { handled: true };
    }
    if (req.method === 'POST' && url.pathname === '/api/rehearsal/commit') {
      const draft = await service.read(productionId, productionRevision);
      if (!draft) {
        json(res, 404, { error: 'No rehearsal draft exists.' });
        return { handled: true };
      }
      const result = await service.commit(draft, {
        expectedRevision: Number(record.expectedRevision ?? -1),
        ...(typeof record.newId === 'string' ? { newId: record.newId } : {}),
        ...(record.confirmReplace === true ? { confirmReplace: true } : {}),
      });
      json(res, result.ok ? 200 : 409, result);
      return { handled: true };
    }
    if (req.method === 'DELETE' && url.pathname === '/api/rehearsal/draft') {
      await service.reset(productionId, productionRevision);
      json(res, 200, { ok: true });
      return { handled: true };
    }
  } catch (error) {
    json(res, 400, { error: (error as Error).message });
    return { handled: true };
  }

  json(res, 404, { error: 'Not found.' });
  return { handled: true };
}

async function readJsonOrError(req: IncomingMessage, limit: number): Promise<Buffer | Error> {
  try {
    return await readRaw(req, limit > 0 ? limit : MAX_ASSET_BYTES);
  } catch (error) {
    return error as Error;
  }
}
