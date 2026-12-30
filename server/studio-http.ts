// StageMind Cartridge Studio HTTP routes (Mission 026).
//
// Director-authenticated, origin-checked, loopback/LAN consistent with the
// existing production and cartridge routes. All routes operate on isolated
// Studio drafts and the isolated rehearsal runtime; none route through the live
// stage unless a separate explicit activation command is issued elsewhere.

import type { IncomingMessage, ServerResponse } from 'node:http';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { authorizeDirector, isLoopback } from './auth.ts';
import type { Settings } from './config.ts';
import type { StudioService } from './studio.ts';
import type { StudioRehearsalManager, StudioRehearsalAction } from './studio-rehearsal.ts';

export interface StudioRouteDeps {
  service: StudioService;
  rehearsal: StudioRehearsalManager;
  settings: Settings;
}

const MAX_ZIP_BYTES = 64 * 1024 * 1024;
const MAX_ASSET_BYTES = 32 * 1024 * 1024;
const MAX_JSON_BYTES = 2 * 1024 * 1024;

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

async function readJson(req: IncomingMessage, limit = MAX_JSON_BYTES): Promise<unknown> {
  const text = (await readRaw(req, limit)).toString('utf8');
  return text.trim() === '' ? null : JSON.parse(text);
}

const REHEARSAL_ACTIONS: readonly StudioRehearsalAction[] = [
  'play',
  'pause',
  'resume',
  'stop',
  'seek',
  'next',
  'previous',
  'goto',
  'reset',
  'tick',
];

export async function handleStudioRoute(
  req: IncomingMessage,
  res: ServerResponse,
  { service, rehearsal, settings }: StudioRouteDeps,
): Promise<{ handled: boolean }> {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (!url.pathname.startsWith('/api/studio')) return { handled: false };
  const loopback = isLoopback(req.socket.remoteAddress);
  const director =
    loopback ||
    authorizeDirector({ token: settings.directorToken, loopback, authorization: req.headers.authorization }) === 'director';
  if (!director) {
    json(res, 401, { error: 'Director authentication required.' });
    return { handled: true };
  }
  if (req.method !== 'GET' && req.headers.origin !== `http://${req.headers.host}`) {
    json(res, 403, { error: 'Unexpected origin.' });
    return { handled: true };
  }

  const path = url.pathname;
  const method = req.method ?? 'GET';

  try {
    // --- draft collection ------------------------------------------------
    if (method === 'GET' && path === '/api/studio/drafts') {
      json(res, 200, { drafts: await service.listDrafts() });
      return { handled: true };
    }
    if (method === 'POST' && path === '/api/studio/drafts/create') {
      let payload: unknown = null;
      try {
        payload = await readJson(req);
      } catch (error) {
        json(res, error instanceof BodyTooLarge ? 413 : 400, { error: 'A JSON body is required.' });
        return { handled: true };
      }
      const record = (payload ?? {}) as { manifest?: unknown; title?: unknown; id?: unknown };
      if (record.manifest !== undefined && (typeof record.manifest !== 'object' || record.manifest === null || Array.isArray(record.manifest))) {
        json(res, 400, { error: 'manifest must be a JSON object.' });
        return { handled: true };
      }
      const draft = await service.createDraft({
        ...(record.manifest ? { manifest: record.manifest as Record<string, unknown> } : {}),
        ...(typeof record.title === 'string' ? { title: record.title } : {}),
        ...(typeof record.id === 'string' ? { id: record.id } : {}),
      });
      const view = await service.read(draft.draftId);
      json(res, 200, { ok: true, draft, view, message: `Created isolated Studio draft ${draft.draftId}.` });
      return { handled: true };
    }
    if (method === 'POST' && path === '/api/studio/drafts/from-production') {
      let payload: unknown = null;
      try {
        payload = await readJson(req);
      } catch {
        json(res, 400, { error: 'A JSON body is required.' });
        return { handled: true };
      }
      const productionId = typeof (payload as { productionId?: unknown })?.productionId === 'string'
        ? (payload as { productionId: string }).productionId
        : '';
      if (!productionId) {
        json(res, 400, { error: 'productionId is required.' });
        return { handled: true };
      }
      const result = await service.createFromProduction(productionId);
      if (!result.ok) {
        json(res, 404, { error: result.error });
        return { handled: true };
      }
      const view = await service.read(result.draft.draftId);
      json(res, 200, { ok: true, draft: result.draft, view, message: `Editing ${productionId} in an isolated Studio draft; the installed production is untouched.` });
      return { handled: true };
    }
    if (method === 'POST' && path === '/api/studio/drafts/import') {
      let buffer: Buffer;
      try {
        buffer = await readRaw(req, MAX_ZIP_BYTES);
      } catch (error) {
        json(res, error instanceof BodyTooLarge ? 413 : 400, {
          error: error instanceof BodyTooLarge ? 'Cartridge upload exceeds 64 MiB.' : 'A cartridge upload is required.',
        });
        return { handled: true };
      }
      const result = await service.importCartridge(buffer);
      if (!result.ok) {
        json(res, 400, result);
        return { handled: true };
      }
      const view = await service.read(result.draft.draftId);
      json(res, 200, { ok: true, draft: result.draft, view, warnings: result.warnings, message: 'Imported cartridge into an isolated Studio draft.' });
      return { handled: true };
    }

    // --- rehearsal -------------------------------------------------------
    if (path.startsWith('/api/studio/rehearsal')) {
      if (method === 'GET' && path === '/api/studio/rehearsal') {
        const sessionId = url.searchParams.get('sessionId') ?? '';
        const snapshot = rehearsal.snapshot(sessionId);
        if (!snapshot) {
          json(res, 404, { error: 'Rehearsal session not found.' });
          return { handled: true };
        }
        json(res, 200, { snapshot });
        return { handled: true };
      }
      if (method === 'GET' && path === '/api/studio/rehearsal/list') {
        json(res, 200, { sessions: rehearsal.list() });
        return { handled: true };
      }
      let payload: unknown = null;
      try {
        payload = await readJson(req);
      } catch {
        json(res, 400, { error: 'A JSON body is required.' });
        return { handled: true };
      }
      const record = (payload ?? {}) as Record<string, unknown>;
      if (method === 'POST' && path === '/api/studio/rehearsal/start') {
        const draftId = typeof record.draftId === 'string' ? record.draftId : '';
        const view = await service.read(draftId);
        if (!view) {
          json(res, 404, { error: 'Draft not found.' });
          return { handled: true };
        }
        const mode = record.mode === 'timed' ? 'timed' : 'manual';
        const snapshot = rehearsal.start({
          draftId,
          manifest: view.manifest,
          mode,
          ...(typeof record.sceneId === 'string' ? { sceneId: record.sceneId } : {}),
          ...(typeof record.startMs === 'number' ? { startMs: record.startMs } : {}),
          ...(typeof record.playing === 'boolean' ? { playing: record.playing } : {}),
        });
        json(res, 200, { ok: true, sessionId: snapshot.id, snapshot, isolated: true });
        return { handled: true };
      }
      if (method === 'POST' && path === '/api/studio/rehearsal/control') {
        const sessionId = typeof record.sessionId === 'string' ? record.sessionId : '';
        const action = typeof record.action === 'string' && (REHEARSAL_ACTIONS as readonly string[]).includes(record.action)
          ? (record.action as StudioRehearsalAction)
          : null;
        if (!sessionId || !action) {
          json(res, 400, { error: 'sessionId and a valid action are required.' });
          return { handled: true };
        }
        const snapshot = rehearsal.control(sessionId, action, {
          ...(typeof record.elapsedMs === 'number' ? { elapsedMs: record.elapsedMs } : {}),
          ...(typeof record.sceneId === 'string' ? { sceneId: record.sceneId } : {}),
        });
        if (!snapshot) {
          json(res, 404, { error: 'Rehearsal session not found.' });
          return { handled: true };
        }
        json(res, 200, { ok: true, snapshot, isolated: true });
        return { handled: true };
      }
      if (method === 'POST' && path === '/api/studio/rehearsal/ai') {
        const sessionId = typeof record.sessionId === 'string' ? record.sessionId : '';
        const outcome = rehearsal.simulateAi(sessionId, {
          ...(typeof record.prompt === 'string' ? { prompt: record.prompt } : {}),
          ...(typeof record.sceneId === 'string' ? { sceneId: record.sceneId } : {}),
          ...(typeof record.action === 'string' ? { action: record.action } : {}),
          ...(record.actionArgs && typeof record.actionArgs === 'object' && !Array.isArray(record.actionArgs)
            ? { actionArgs: record.actionArgs as Record<string, unknown> }
            : {}),
        });
        if (!outcome) {
          json(res, 404, { error: 'Rehearsal session not found.' });
          return { handled: true };
        }
        json(res, 200, { ok: true, ...outcome, isolated: true });
        return { handled: true };
      }
      if (method === 'POST' && path === '/api/studio/rehearsal/stop') {
        const sessionId = typeof record.sessionId === 'string' ? record.sessionId : '';
        json(res, 200, { ok: rehearsal.stop(sessionId) });
        return { handled: true };
      }
      json(res, 404, { error: 'Not found.' });
      return { handled: true };
    }

    // --- asset reads -----------------------------------------------------
    if (method === 'GET' && path === '/api/studio/asset') {
      const draftId = url.searchParams.get('draftId') ?? '';
      const assetPath = url.searchParams.get('path') ?? '';
      const result = await service.readAsset(draftId, assetPath);
      if (!result.ok) {
        json(res, 404, { error: result.error });
        return { handled: true };
      }
      res.writeHead(200, {
        'content-type': result.contentType,
        'cache-control': 'no-store',
        'content-length': result.buffer.length,
        'x-content-type-options': 'nosniff',
      });
      res.end(result.buffer);
      return { handled: true };
    }
    if (method === 'GET' && path === '/api/studio/waveform') {
      const draftId = url.searchParams.get('draftId') ?? '';
      const assetPath = url.searchParams.get('path') ?? '';
      const bins = Number(url.searchParams.get('bins') ?? '64');
      const result = await service.waveform(draftId, assetPath, Number.isFinite(bins) ? bins : 64);
      if (!result.ok) {
        json(res, 404, { error: result.error });
        return { handled: true };
      }
      json(res, 200, { ok: true, waveform: result.waveform });
      return { handled: true };
    }
    if (method === 'GET' && path === '/api/studio/export') {
      const draftId = url.searchParams.get('id') ?? '';
      const includePrivate = url.searchParams.get('includePrivate') !== '0';
      const result = await service.exportDraft(draftId, includePrivate);
      if (!result.ok) {
        json(res, 422, result);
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

    // --- per-draft routes ------------------------------------------------
    const draftMatch = /^\/api\/studio\/drafts\/([a-f0-9]{12,32})(?:\/(.*))?$/.exec(path);
    if (draftMatch) {
      const draftId = draftMatch[1]!;
      const tail = draftMatch[2] ?? '';
      if (method === 'GET' && tail === '') {
        const view = await service.read(draftId);
        if (!view) {
          json(res, 404, { error: 'Draft not found.' });
          return { handled: true };
        }
        json(res, 200, { ok: true, view });
        return { handled: true };
      }
      if (method === 'GET' && tail === 'assets') {
        const result = await service.assets(draftId);
        if (!result.ok) {
          json(res, 404, { error: result.error });
          return { handled: true };
        }
        json(res, 200, { ok: true, ...result.report });
        return { handled: true };
      }
      if (method === 'GET' && tail === 'history') {
        const view = await service.read(draftId);
        if (!view) {
          json(res, 404, { error: 'Draft not found.' });
          return { handled: true };
        }
        json(res, 200, { ok: true, history: await service.history(draftId) });
        return { handled: true };
      }
      if (method === 'GET' && tail === 'validate') {
        const result = await service.validate(draftId);
        if (!result.ok) {
          json(res, 404, { error: result.error });
          return { handled: true };
        }
        json(res, result.result.ok ? 200 : 422, { ok: result.result.ok, result: result.result });
        return { handled: true };
      }
      if (method === 'GET' && tail === 'timeline') {
        const view = await service.read(draftId);
        if (!view) {
          json(res, 404, { error: 'Draft not found.' });
          return { handled: true };
        }
        json(res, 200, { ok: true, timeline: view.timeline, revision: view.draft.revision });
        return { handled: true };
      }
      if (method === 'GET' && tail === 'graph') {
        const result = await service.readGraph(draftId);
        if (!result.ok) {
          json(res, 404, { error: result.error });
          return { handled: true };
        }
        json(res, 200, { ok: true, view: result.view });
        return { handled: true };
      }
      if (method === 'DELETE' && tail === '') {
        json(res, 200, await service.deleteDraft(draftId));
        return { handled: true };
      }
      if (method === 'POST' && tail === 'assets') {
        const filename = url.searchParams.get('filename') ?? '';
        if (!filename) {
          json(res, 400, { error: 'filename query parameter is required.' });
          return { handled: true };
        }
        let buffer: Buffer;
        try {
          buffer = await readRaw(req, MAX_ASSET_BYTES);
        } catch (error) {
          json(res, error instanceof BodyTooLarge ? 413 : 400, {
            error: error instanceof BodyTooLarge ? 'Asset upload exceeds the 32 MiB limit.' : 'An asset body is required.',
          });
          return { handled: true };
        }
        const result = await service.importAsset(draftId, {
          filename,
          buffer,
          ...(url.searchParams.get('kind') ? { kindHint: url.searchParams.get('kind')! } : {}),
          ...(url.searchParams.get('label') ? { label: url.searchParams.get('label')! } : {}),
          ...(url.searchParams.get('audioKind') ? { audioKind: url.searchParams.get('audioKind')! } : {}),
        });
        if (!result.ok) {
          json(res, result.status ?? 422, { error: result.error });
          return { handled: true };
        }
        const view = await service.read(draftId);
        json(res, 200, {
          ok: true,
          asset: result.asset,
          duplicate: result.duplicate,
          ...(result.duplicateOf ? { duplicateOf: result.duplicateOf } : {}),
          draft: result.draft,
          view,
          message: result.duplicate
            ? `Identical asset already exists at ${result.duplicateOf}; no duplicate file written.`
            : `Imported ${result.asset.path}.`,
        });
        return { handled: true };
      }
      if (method === 'DELETE' && tail === 'assets') {
        const assetPath = url.searchParams.get('path') ?? '';
        const detach = url.searchParams.get('detach') === '1';
        const result = await service.deleteAsset(draftId, assetPath, { detach });
        if (!result.ok) {
          json(res, 409, { error: result.error });
          return { handled: true };
        }
        json(res, 200, { ok: true, draft: result.draft });
        return { handled: true };
      }
      if (method === 'POST' && (tail === 'graph/validate' || tail === 'graph/compile')) {
        let payload: unknown = null;
        try {
          payload = await readJson(req);
        } catch (error) {
          json(res, error instanceof BodyTooLarge ? 413 : 400, { error: 'A JSON body is required.' });
          return { handled: true };
        }
        const record = (payload ?? {}) as Record<string, unknown>;
        const expectedRevision = typeof record.expectedRevision === 'number' && Number.isInteger(record.expectedRevision)
          ? record.expectedRevision
          : undefined;
        if (tail === 'graph/validate') {
          const result = await service.validateGraph(draftId, record.graph !== undefined ? { graph: record.graph } : {});
          if (!result.ok) {
            json(res, 404, { error: result.error });
            return { handled: true };
          }
          json(res, result.result.ok ? 200 : 422, { ok: result.result.ok, result: result.result });
          return { handled: true };
        }
        if (record.graph === undefined) {
          json(res, 400, { ok: false, error: 'graph is required.', findings: [{ code: 'graph.invalid', message: 'Node graph is required.' }] });
          return { handled: true };
        }
        const result = await service.compileGraph(draftId, record.graph, {
          ...(expectedRevision !== undefined ? { expectedRevision } : {}),
          ...(typeof record.title === 'string' ? { title: record.title } : {}),
          ...(typeof record.id === 'string' ? { id: record.id } : {}),
          ...(record.manifest && typeof record.manifest === 'object' && !Array.isArray(record.manifest)
            ? { manifest: record.manifest as Record<string, unknown> }
            : {}),
        });
        if (!result.ok) {
          json(res, result.status ?? 422, result);
          return { handled: true };
        }
        json(res, 200, {
          ok: true,
          view: result.view,
          graph: result.graph,
          compiled: result.view.manifest,
          findings: [],
          message: 'Compiled node graph into the isolated Studio draft. Nothing was activated.',
        });
        return { handled: true };
      }
      if (method === 'POST' && (tail === 'undo' || tail === 'redo' || tail === 'save' || tail === 'validate' || tail === 'publish' || tail === 'duplicate' || tail === 'restore' || tail === 'ai/simulate')) {
        let payload: unknown = null;
        try {
          payload = await readJson(req);
        } catch (error) {
          json(res, error instanceof BodyTooLarge ? 413 : 400, { error: 'A JSON body is required.' });
          return { handled: true };
        }
        const record = (payload ?? {}) as Record<string, unknown>;
        const expectedRevision = typeof record.expectedRevision === 'number' && Number.isInteger(record.expectedRevision)
          ? record.expectedRevision
          : undefined;

        if (tail === 'save') {
          if (!record.manifest || typeof record.manifest !== 'object' || Array.isArray(record.manifest)) {
            json(res, 400, { error: 'manifest must be a JSON object.' });
            return { handled: true };
          }
          const result = await service.save(draftId, record.manifest as Record<string, unknown>, {
            ...(expectedRevision !== undefined ? { expectedRevision } : {}),
            ...(typeof record.label === 'string' ? { label: record.label } : {}),
            ...(record.autosave === true ? { autosave: true } : {}),
          });
          if (!result.ok) {
            json(res, result.status ?? 400, result);
            return { handled: true };
          }
          json(res, 200, { ok: true, view: result.view, message: record.autosave === true ? 'Autosaved draft.' : 'Saved draft.' });
          return { handled: true };
        }
        if (tail === 'undo' || tail === 'redo') {
          const result = tail === 'undo' ? await service.undo(draftId, expectedRevision) : await service.redo(draftId, expectedRevision);
          if (!result.ok) {
            json(res, result.conflict ? 409 : 400, result);
            return { handled: true };
          }
          json(res, 200, { ok: true, view: result.view });
          return { handled: true };
        }
        if (tail === 'validate') {
          const result = await service.validate(draftId);
          if (!result.ok) {
            json(res, 404, { error: result.error });
            return { handled: true };
          }
          json(res, result.result.ok ? 200 : 422, { ok: result.result.ok, result: result.result });
          return { handled: true };
        }
        if (tail === 'publish') {
          const result = await service.publish(draftId, {
            ...(typeof record.targetId === 'string' ? { targetId: record.targetId } : {}),
            ...(typeof record.newId === 'string' ? { newId: record.newId } : {}),
            ...(expectedRevision !== undefined ? { expectedRevision } : {}),
            ...(record.confirmReplace === true ? { confirmReplace: true } : {}),
          });
          if (!result.ok) {
            json(res, result.status ?? 409, result);
            return { handled: true };
          }
          json(res, 200, {
            ok: true,
            installed: result.installed,
            ...(result.backup ? { backup: result.backup } : {}),
            draft: result.draft,
            message: `Published ${result.installed.id} at revision ${result.installed.revision}. The live stage was not activated or moved.`,
          });
          return { handled: true };
        }
        if (tail === 'duplicate') {
          const newId = typeof record.newId === 'string' ? record.newId : '';
          const result = await service.duplicateDraft(draftId, {
            newId,
            ...(typeof record.title === 'string' ? { title: record.title } : {}),
          });
          if (!result.ok) {
            json(res, 422, { error: result.error });
            return { handled: true };
          }
          const view = await service.read(result.draft.draftId);
          json(res, 200, { ok: true, draft: result.draft, view });
          return { handled: true };
        }
        if (tail === 'restore') {
          const entryId = typeof record.entryId === 'string' ? record.entryId : '';
          const result = await service.restoreHistory(draftId, entryId, expectedRevision);
          if (!result.ok) {
            json(res, result.conflict ? 409 : 400, result);
            return { handled: true };
          }
          json(res, 200, { ok: true, view: result.view });
          return { handled: true };
        }
        if (tail === 'ai/simulate') {
          const result = await service.simulateAi(draftId, {
            ...(typeof record.prompt === 'string' ? { prompt: record.prompt } : {}),
            ...(typeof record.sceneId === 'string' ? { sceneId: record.sceneId } : {}),
            ...(typeof record.action === 'string' ? { action: record.action } : {}),
            ...(record.actionArgs && typeof record.actionArgs === 'object' && !Array.isArray(record.actionArgs)
              ? { actionArgs: record.actionArgs as Record<string, unknown> }
              : {}),
          });
          if (!result.ok) {
            json(res, 404, { error: result.error });
            return { handled: true };
          }
          json(res, 200, { ok: true, result: result.result, simulated: true, paid: false, network: false });
          return { handled: true };
        }
      }
    }

    json(res, 404, { error: 'Not found.' });
    return { handled: true };
  } catch (error) {
    json(res, 400, { ok: false, error: (error as Error).message || 'Studio request failed.' });
    return { handled: true };
  }
}
