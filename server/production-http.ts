import type { IncomingMessage, ServerResponse } from 'node:http';
import { authorizeDirector, isLoopback } from './auth.ts';
import type { Settings } from './config.ts';
import type { ProductionRuntime } from './production-runtime.ts';
import type { Stage } from './stage-http.ts';
import { SHOW_TOOL_NAMES, createShowToolRegistry, type ShowToolDeps, type ShowToolRegistry, type ShowToolResult } from './show-tools.ts';
import type { LiveCanvasController, LiveSafety } from './live-visual.ts';
import type { WebStageController } from './web-stage.ts';
import { buildAudioPlan } from './soundstage.ts';

export interface ProductionRouteDeps {
  runtime: ProductionRuntime;
  settings: Settings;
  stage: Stage;
  showControl: { enabled(): boolean; set(value: boolean): boolean };
  liveCanvas?: LiveCanvasController;
  webStage?: WebStageController;
  liveSafety?: () => LiveSafety;
  toolRegistry?: ShowToolRegistry;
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

export async function handleProductionRoute(
  req: IncomingMessage,
  res: ServerResponse,
  { runtime, settings, stage, showControl, liveCanvas, webStage, liveSafety, toolRegistry }: ProductionRouteDeps,
): Promise<{ handled: boolean }> {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (!url.pathname.startsWith('/api/production') && !url.pathname.startsWith('/api/show')) return { handled: false };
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

  const path = url.pathname;
  if (req.method === 'GET' && path === '/api/show/ai') {
    json(res, 200, { enabled: showControl.enabled() });
    return { handled: true };
  }
  if (req.method === 'POST' && path === '/api/show/ai') {
    let payload: unknown = null;
    try {
      payload = await readJson(req, 2048);
    } catch {
      json(res, 400, { error: 'A JSON body is required.' });
      return { handled: true };
    }
    const enabled = (payload as { enabled?: unknown })?.enabled;
    if (typeof enabled !== 'boolean') {
      json(res, 400, { error: 'enabled must be a boolean.' });
      return { handled: true };
    }
    const updated = showControl.set(enabled);
    if (!updated) liveCanvas?.invalidateLiveSketch('ai-control-off');
    json(res, 200, { enabled: updated });
    return { handled: true };
  }
  if (req.method === 'POST' && path === '/api/show/tools') {
    let payload: unknown = null;
    try {
      payload = await readJson(req, 64 * 1024);
    } catch {
      json(res, 400, { error: 'A JSON body is required.' });
      return { handled: true };
    }
    const record = (payload ?? {}) as { tool?: unknown; arguments?: unknown; callId?: unknown; grantId?: unknown };
    if (typeof record.tool !== 'string') {
      json(res, 400, { error: 'tool is required.' });
      return { handled: true };
    }
    const raw = typeof record.arguments === 'string' ? record.arguments : JSON.stringify(record.arguments ?? {});
    const active = runtime.active();
    const registry = toolRegistry ?? createShowToolRegistry();
    const activeScope = webStage?.active() ? webStage.scope() : liveCanvas?.scope();
    const deps = {
      deck: stage.deck(),
      state: stage.state(),
      enabled: showControl.enabled(),
      visuals: active?.visuals ?? [],
      ...(liveCanvas ? { liveCanvas } : {}),
      ...(webStage ? { webStage } : {}),
      ...(liveSafety ? { liveSafety: liveSafety() } : {}),
      apply: (command: Parameters<ShowToolDeps['apply']>[0]) => stage.apply(command, { privileged: true }),
    };
    const callId = typeof record.callId === 'string' && record.callId ? record.callId : undefined;
    let grantId = typeof record.grantId === 'string' && record.grantId ? record.grantId : null;
    if (!grantId) {
      const scope = activeScope ?? {
        productionId: 'default',
        productionRevision: 0,
        activationEpoch: 0,
        sessionGeneration: 0,
      };
      const grant = registry.issueGrant({
        sessionGeneration: scope.sessionGeneration,
        productionId: scope.productionId,
        productionRevision: scope.productionRevision,
        activationEpoch: scope.activationEpoch,
        allowedTools: SHOW_TOOL_NAMES,
        showControlEnabled: showControl.enabled(),
      });
      grantId = grant.id;
    }
    const outcome: ShowToolResult = registry.dispatch({
      tool: record.tool,
      arguments: raw,
      ...(callId ? { callId } : {}),
      grantId,
      deps,
      ...(liveSafety ? { safety: liveSafety() } : {}),
      ...(activeScope ? { currentScope: activeScope } : {}),
    });
    json(res, outcome.ok ? 200 : 409, outcome);
    return { handled: true };
  }
  if (req.method === 'GET' && path === '/api/production/list') {
    json(res, 200, { productions: await runtime.list() });
    return { handled: true };
  }
  if (req.method === 'GET' && path === '/api/production/active') {
    json(res, 200, { active: runtime.summary() });
    return { handled: true };
  }


  if (req.method === 'GET' && path === '/api/production/audio/plan') {
    const active = runtime.active();
    json(res, 200, {
      active: Boolean(active?.audio),
      productionId: active?.id ?? null,
      productionRevision: active?.revision ?? null,
      title: active?.title ?? null,
      plan: buildAudioPlan(active),
      audio: active?.audio ?? null,
    });
    return { handled: true };
  }
  if (req.method === 'POST' && path === '/api/production/audio/save') {
    let payload: unknown = null;
    try {
      payload = await readJson(req, 256 * 1024);
    } catch (error) {
      json(res, error instanceof BodyTooLarge ? 413 : 400, {
        error: error instanceof BodyTooLarge ? 'Audio plan exceeds the 256 KiB limit.' : 'A JSON body is required.',
      });
      return { handled: true };
    }
    const record = (payload ?? {}) as { id?: unknown; expectedRevision?: unknown; audio?: unknown };
    const id = typeof record.id === 'string' ? record.id : '';
    if (!id) {
      json(res, 400, { error: 'id is required.' });
      return { handled: true };
    }
    if (!runtime.saveAudioConfig) {
      json(res, 501, { error: 'Audio config save is not available.' });
      return { handled: true };
    }
    const expectedRevision = typeof record.expectedRevision === 'number' && Number.isInteger(record.expectedRevision)
      ? record.expectedRevision
      : undefined;
    const result = await runtime.saveAudioConfig(id, record.audio as Record<string, unknown>, expectedRevision);
    if (!result.ok) {
      json(res, result.conflict ? 409 : 422, result);
      return { handled: true };
    }
    json(res, 200, {
      ok: true,
      id: result.id,
      revision: result.revision,
      active: result.active,
      message: result.active
        ? `Audio plan saved at revision ${result.revision}; the active show audio plan updated without moving the deck.`
        : `Audio plan saved at revision ${result.revision}.`,
      plan: buildAudioPlan(result.production),
    });
    return { handled: true };
  }
  if (req.method === 'POST' && path === '/api/production/audio/import') {
    const id = typeof url.searchParams.get('id') === 'string' ? url.searchParams.get('id')!.trim() : '';
    const filename = typeof url.searchParams.get('filename') === 'string' ? url.searchParams.get('filename')!.trim() : '';
    if (!id || !filename) {
      json(res, 400, { error: 'id and filename query parameters are required.' });
      return { handled: true };
    }
    if (!runtime.importAudioAsset) {
      json(res, 501, { error: 'Audio import is not available.' });
      return { handled: true };
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    try {
      for await (const chunk of req) {
        const buffer = chunk as Buffer;
        size += buffer.length;
        if (size > 32 * 1024 * 1024) {
          tooLarge = true;
          break;
        }
        chunks.push(buffer);
      }
    } catch {
      json(res, 400, { error: 'Could not read the audio upload.' });
      return { handled: true };
    }
    if (tooLarge) {
      json(res, 413, { error: 'The audio upload exceeds the 32 MiB limit.' });
      return { handled: true };
    }
    const label = typeof url.searchParams.get('label') === 'string' ? url.searchParams.get('label')! : undefined;
    const result = await runtime.importAudioAsset(id, filename, Buffer.concat(chunks), label ? { label } : {});
    if (!result.ok) {
      json(res, 422, result);
      return { handled: true };
    }
    json(res, 200, {
      ok: true,
      id: result.id,
      revision: result.revision,
      active: result.active,
      asset: result.asset,
      file: result.file,
      message: `Imported ${result.asset.label ?? result.asset.id} at revision ${result.revision}.`,
    });
    return { handled: true };
  }

  let body: unknown = null;
  if (req.method === 'POST') {
    try {
      body = await readJson(req, 4096);
    } catch (error) {
      json(res, error instanceof BodyTooLarge ? 413 : 400, {
        error: error instanceof BodyTooLarge ? 'Request body exceeds 4 KiB.' : 'A JSON body is required.',
      });
      return { handled: true };
    }
  }
  const record = (body ?? {}) as Record<string, unknown>;
  const id = typeof record.id === 'string' ? record.id : '';

  if (req.method === 'POST' && path === '/api/production/preflight') {
    if (!id) {
      json(res, 400, { error: 'id is required.' });
      return { handled: true };
    }
    json(res, 200, await runtime.preflight(id));
    return { handled: true };
  }
  if (req.method === 'POST' && path === '/api/production/activate') {
    if (!id) {
      json(res, 400, { error: 'id is required.' });
      return { handled: true };
    }
    const result = await runtime.activate(id);
    json(res, result.ok ? 200 : 409, result);
    return { handled: true };
  }
  if (req.method === 'POST' && path === '/api/production/deactivate') {
    const result = runtime.deactivate();
    json(res, result.ok ? 200 : 409, result);
    return { handled: true };
  }

  json(res, 404, { error: 'Not found.' });
  return { handled: true };
}
