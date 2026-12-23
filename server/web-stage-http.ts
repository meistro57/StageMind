// HTTP routes for StageMind Live Web Stage (Slice 1 / issue #45).
//
// Audience routes (read-only, audience-safe):
//   GET /api/stage/web/state         — current public Web Stage snapshot
//   GET /api/stage/web/asset/<path>  — confined local raster media declared by
//                                      the active Web Stage production
//
// Director routes (director-authenticated, exact Origin on POST):
//   GET  /api/web-stage/state        — director status including full scope
//   POST /api/web-stage/navigate     — server-authoritative page navigation
//   POST /api/web-stage/transaction  — atomic revision/scope/idempotency-fenced
//                                      block/page mutation

import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { extname, sep } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { authorizeDirector, isLoopback } from './auth.ts';
import type { Settings } from './config.ts';
import { resolveProductionAsset } from './production.ts';
import type { ProductionRuntime } from './production-runtime.ts';
import type { Stage } from './stage-http.ts';
import {
  isSafeWebMediaPath,
  type WebStageController,
  type WebStageSafety,
} from './web-stage.ts';
import {
  getLivingScene,
  livingSceneCatalog,
  validateLivingSceneBlockProps,
  validateLivingSceneLooks,
} from './living-scenes.ts';
import { validatePresentationSpec } from './web-stage-registry.ts';

const WEB_STAGE_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const WEB_STAGE_REGION_VALUES = new Set(['main', 'header', 'aside', 'footer', 'overlay']);
const LIVING_SCENE_PREVIEW_KEYS = new Set([
  'sceneId',
  'presetId',
  'blockId',
  'pageId',
  'region',
  'title',
  'caption',
  'illustrative',
  'source',
  'aspectRatio',
  'background',
  'params',
  'playback',
  'transition',
  'control',
  'action',
  'stepSeconds',
  'presentation',
]);
const LIVING_SCENE_PRESENTATION_KEYS = new Set(['pageId', 'presentation']);

export interface WebStageRouteDeps {
  webStage: WebStageController;
  runtime: ProductionRuntime;
  stage: Stage;
  settings: Settings;
  safety: () => WebStageSafety;
}

const MAX_WEB_MEDIA_ASSET_BYTES = 128 * 1024 * 1024; // 128 MiB ceiling per local asset
const MAX_STREAM_CHUNK_BYTES = 4 * 1024 * 1024; // 4 MiB bounded window for open-ended byte ranges

const MEDIA_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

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

export async function handleWebStageRoute(
  req: IncomingMessage,
  res: ServerResponse,
  { webStage, runtime, stage, settings, safety }: WebStageRouteDeps,
): Promise<{ handled: boolean }> {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const path = url.pathname;

  // --- Audience read-only routes --------------------------------------------
  if (path === '/api/stage/web/state') {
    if (req.method !== 'GET') {
      json(res, 405, { error: 'GET only.' });
      return { handled: true };
    }
    json(res, 200, webStage.publicState());
    return { handled: true };
  }

  if (path.startsWith('/api/stage/web/asset/')) {
    if (req.method !== 'GET') {
      json(res, 405, { error: 'GET only.' });
      return { handled: true };
    }
    if (!webStage.enabled() || !webStage.active()) {
      json(res, 404, { error: 'No active Web Stage production.' });
      return { handled: true };
    }
    const rawSegment = path.slice('/api/stage/web/asset/'.length);
    let relPath: string;
    try {
      relPath = decodeURIComponent(rawSegment);
    } catch {
      json(res, 400, { error: 'Malformed asset path.' });
      return { handled: true };
    }
    if (!isSafeWebMediaPath(relPath) || !webStage.isDeclaredMedia(relPath)) {
      json(res, 404, { error: 'Asset not available in the active Web Stage production.' });
      return { handled: true };
    }
    const rootDir = runtime.activeDir();
    if (!rootDir) {
      json(res, 404, { error: 'No active production directory.' });
      return { handled: true };
    }
    const safePath = resolveProductionAsset(rootDir, relPath);
    if (!safePath) {
      json(res, 404, { error: 'Asset path escapes the production directory.' });
      return { handled: true };
    }
    const mime = MEDIA_MIME[extname(safePath).toLowerCase()];
    if (!mime) {
      json(res, 404, { error: 'Unsupported Web Stage media type.' });
      return { handled: true };
    }
    let realTarget: string;
    let fileSize = 0;
    try {
      const [realRoot, resolvedReal] = await Promise.all([realpath(rootDir), realpath(safePath)]);
      if (resolvedReal !== realRoot && !resolvedReal.startsWith(realRoot + sep)) {
        json(res, 404, { error: 'Asset path escapes the production directory.' });
        return { handled: true };
      }
      realTarget = resolvedReal;
      const st = await stat(realTarget);
      if (!st.isFile()) {
        json(res, 404, { error: 'Asset file is missing from disk.' });
        return { handled: true };
      }
      fileSize = st.size;
    } catch {
      json(res, 404, { error: 'Asset file is missing from disk.' });
      return { handled: true };
    }
    if (fileSize > MAX_WEB_MEDIA_ASSET_BYTES) {
      json(res, 413, { error: 'Asset exceeds maximum permitted size.' });
      return { handled: true };
    }
    const baseHeaders: Record<string, string | number> = {
      'content-type': mime,
      'cache-control': 'no-store',
      'accept-ranges': 'bytes',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
    };
    const streamRange = (start: number, end: number, status: 200 | 206) =>
      new Promise<void>((resolveStream) => {
        const length = end >= start ? end - start + 1 : 0;
        const headers: Record<string, string | number> = {
          ...baseHeaders,
          'content-length': length,
          ...(status === 206 ? { 'content-range': `bytes ${start}-${end}/${fileSize}` } : {}),
        };
        res.writeHead(status, headers);
        if (length === 0) {
          res.end();
          resolveStream();
          return;
        }
        const stream = createReadStream(realTarget, { start, end });
        let settled = false;
        const finish = (destroyStream: boolean) => {
          if (settled) return;
          settled = true;
          res.off('close', onClose);
          res.off('error', onResError);
          if (destroyStream && !stream.destroyed) stream.destroy();
          resolveStream();
        };
        const onClose = () => finish(!res.writableEnded);
        const onResError = () => finish(true);
        res.once('close', onClose);
        res.once('error', onResError);
        stream.once('error', () => {
          if (!res.writableEnded) res.destroy();
          finish(true);
        });
        stream.once('end', () => finish(false));
        stream.pipe(res);
      });

    const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range.trim() : '';
    if (rangeHeader.length > 0 && rangeHeader.toLowerCase().startsWith('bytes=')) {
      const rangeMatch = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader);
      if (!rangeMatch || (!rangeMatch[1] && !rangeMatch[2]) || fileSize === 0) {
        res.writeHead(416, { ...baseHeaders, 'content-range': `bytes */${fileSize}` });
        res.end();
        return { handled: true };
      }
      let start: number;
      let requestedEnd: number;
      if (!rangeMatch[1]) {
        // Suffix byte range: bytes=-N (last N bytes, capped to MAX_STREAM_CHUNK_BYTES)
        const suffix = Number(rangeMatch[2]);
        if (!Number.isSafeInteger(suffix) || suffix <= 0) {
          res.writeHead(416, { ...baseHeaders, 'content-range': `bytes */${fileSize}` });
          res.end();
          return { handled: true };
        }
        const count = Math.min(suffix, fileSize, MAX_STREAM_CHUNK_BYTES);
        start = fileSize - count;
        requestedEnd = fileSize - 1;
      } else {
        start = Number(rangeMatch[1]);
        const rawEnd = rangeMatch[2] ? Number(rangeMatch[2]) : fileSize - 1;
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(rawEnd) || start < 0 || start >= fileSize || rawEnd < start) {
          res.writeHead(416, { ...baseHeaders, 'content-range': `bytes */${fileSize}` });
          res.end();
          return { handled: true };
        }
        requestedEnd = Math.min(rawEnd, start + MAX_STREAM_CHUNK_BYTES - 1, fileSize - 1);
      }
      await streamRange(start, requestedEnd, 206);
      return { handled: true };
    }
    await streamRange(0, Math.max(0, fileSize - 1), 200);
    return { handled: true };
  }

  // --- Director control routes ----------------------------------------------
  if (!path.startsWith('/api/web-stage')) return { handled: false };

  const loopback = isLoopback(req.socket.remoteAddress);
  const isDirector =
    loopback ||
    authorizeDirector({
      token: settings.directorToken,
      loopback,
      authorization: req.headers.authorization,
    }) === 'director';
  if (!isDirector) {
    json(res, 401, { error: 'Director authentication required.' });
    return { handled: true };
  }
  if (req.method !== 'GET' && req.headers.origin !== `http://${req.headers.host}`) {
    json(res, 403, { error: 'Unexpected origin.' });
    return { handled: true };
  }

  if (path === '/api/web-stage/state') {
    if (req.method !== 'GET') {
      json(res, 405, { error: 'GET only.' });
      return { handled: true };
    }
    json(res, 200, { ...webStage.directorState(), safety: safety() });
    return { handled: true };
  }

  if (path === '/api/web-stage/living-scenes') {
    if (req.method !== 'GET') {
      json(res, 405, { error: 'GET only.' });
      return { handled: true };
    }
    json(res, 200, livingSceneCatalog());
    return { handled: true };
  }

  if (path === '/api/web-stage/living-scenes/preview') {
    if (req.method !== 'POST') {
      json(res, 405, { error: 'POST only.' });
      return { handled: true };
    }
    let payload: unknown;
    try {
      payload = await readJson(req, 8192);
    } catch (error) {
      json(res, error instanceof BodyTooLarge ? 413 : 400, {
        error: error instanceof BodyTooLarge ? 'Preview request exceeds 8 KiB.' : 'A JSON body is required.',
      });
      return { handled: true };
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      json(res, 400, { error: 'A JSON object is required.' });
      return { handled: true };
    }
    const body = payload as Record<string, unknown>;
    for (const key of Object.keys(body)) {
      if (!LIVING_SCENE_PREVIEW_KEYS.has(key)) {
        json(res, 400, { error: `Unknown field "${key}".` });
        return { handled: true };
      }
    }
    const sceneId = typeof body.sceneId === 'string' ? body.sceneId.trim() : '';
    if (!WEB_STAGE_ID_PATTERN.test(sceneId)) {
      json(res, 400, { error: 'sceneId is required and must be a valid Living Worlds scene id.' });
      return { handled: true };
    }
    const scene = getLivingScene(sceneId);
    if (!scene) {
      json(res, 400, { ok: false, error: `Unknown Living Worlds scene "${sceneId}".`, findings: [{ code: 'webstage.unknown_living_scene', message: `Unknown Living Worlds scene "${sceneId}".` }] });
      return { handled: true };
    }
    const rawProps: Record<string, unknown> = {
      sceneId,
      illustrative: true,
      ...(typeof body.presetId === 'string' && body.presetId ? { preset: body.presetId } : {}),
      ...(typeof body.title === 'string' ? { title: body.title } : {}),
      ...(typeof body.caption === 'string' ? { caption: body.caption } : {}),
      ...(typeof body.illustrative === 'boolean' ? { illustrative: body.illustrative } : {}),
      ...(typeof body.source === 'string' ? { source: body.source } : {}),
      ...(typeof body.aspectRatio === 'string' ? { aspectRatio: body.aspectRatio } : {}),
      ...(typeof body.background === 'string' ? { background: body.background } : {}),
      ...(body.params !== undefined ? { params: body.params } : {}),
      ...(body.playback !== undefined ? { playback: body.playback } : {}),
      ...(body.transition !== undefined ? { transition: body.transition } : {}),
      ...(body.control !== undefined ? { control: body.control } : {}),
    };
    let previewPresentation: unknown;
    if (body.presentation !== undefined) {
      const presentationFindings: Array<{ code: string; path?: string; message: string }> = [];
      const parsedPresentation = validatePresentationSpec(body.presentation, 'livingScenes.preview.presentation', presentationFindings as any);
      if (!parsedPresentation) {
        json(res, 400, {
          ok: false,
          error: presentationFindings.map((finding) => finding.message).join('; '),
          findings: presentationFindings,
        });
        return { handled: true };
      }
      previewPresentation = parsedPresentation;
    }
    const currentSafety = safety();
    if (!webStage.enabled()) {
      json(res, 409, { ok: false, code: 'disabled', error: 'Web Stage is disabled (set WEB_STAGE_ENABLED=1).' });
      return { handled: true };
    }
    if (!webStage.active()) {
      json(res, 409, { ok: false, code: 'inactive', error: 'No Web Stage production is active.' });
      return { handled: true };
    }
    if (currentSafety.stopped) {
      json(res, 409, { ok: false, code: 'stopped', error: 'Emergency STOP is latched.' });
      return { handled: true };
    }
    const state = webStage.directorState();
    const sourceDoc = state.pendingDocument ?? state.document;
    if (!sourceDoc) {
      json(res, 409, { ok: false, code: 'inactive', error: 'No Web Stage document is active.' });
      return { handled: true };
    }
    const requestedPageId = typeof body.pageId === 'string' && body.pageId ? body.pageId : '';
    if (requestedPageId && !WEB_STAGE_ID_PATTERN.test(requestedPageId)) {
      json(res, 400, { error: 'pageId must be a valid page id.' });
      return { handled: true };
    }
    const fallbackPageId = state.pendingDocument ? state.pendingActivePageId : state.activePageId;
    const pageId = requestedPageId || fallbackPageId || sourceDoc.initialPageId;
    const page = sourceDoc.pages.find((entry) => entry.id === pageId);
    if (!page) {
      json(res, 409, { ok: false, code: 'unknown_page', error: `Unknown Web Stage page "${pageId}".` });
      return { handled: true };
    }
    const requestedBlockId = typeof body.blockId === 'string' && body.blockId ? body.blockId : '';
    if (requestedBlockId && !WEB_STAGE_ID_PATTERN.test(requestedBlockId)) {
      json(res, 400, { error: 'blockId must be a valid block id.' });
      return { handled: true };
    }
    if (body.region !== undefined && (typeof body.region !== 'string' || !WEB_STAGE_REGION_VALUES.has(body.region))) {
      json(res, 400, { error: 'region must be main, header, aside, footer or overlay.' });
      return { handled: true };
    }
    const existingBlock = requestedBlockId ? page.blocks.find((entry) => entry.id === requestedBlockId) : null;
    if (requestedBlockId && (!existingBlock || existingBlock.kind !== 'living-scene')) {
      json(res, 409, { ok: false, code: 'unknown_block', error: `No living-scene block "${requestedBlockId}" exists on page "${pageId}".` });
      return { handled: true };
    }
    if (body.action !== undefined) {
      if (
        typeof body.action !== 'string' ||
        !['pause', 'resume', 'step', 'replay', 'reset'].includes(body.action)
      ) {
        json(res, 400, { error: 'action must be one of: pause, resume, step, replay, reset.' });
        return { handled: true };
      }
      const priorPlayback =
        existingBlock && existingBlock.kind === 'living-scene'
          ? existingBlock.props.playback
          : { playing: true, speed: 1, maxFps: 30, seed: 1 };
      const mergedPlayback = {
        ...priorPlayback,
        ...(payload && typeof body.playback === 'object' && body.playback ? (body.playback as Record<string, unknown>) : {}),
      };
      if (body.action === 'pause') {
        mergedPlayback.playing = false;
      } else if (body.action === 'resume') {
        mergedPlayback.playing = true;
      } else if (body.action === 'step') {
        const stepSeconds = body.stepSeconds === undefined ? 1 / 30 : body.stepSeconds;
        if (typeof stepSeconds !== 'number' || !Number.isFinite(stepSeconds) || stepSeconds < 0.016 || stepSeconds > 0.5) {
          json(res, 400, { error: 'stepSeconds must be between 0.016 and 0.5.' });
          return { handled: true };
        }
        mergedPlayback.playing = false;
        const priorSeq =
          existingBlock && existingBlock.kind === 'living-scene'
            ? Number((existingBlock.props as unknown as Record<string, any>).control?.sequence) || 0
            : 0;
        rawProps.control = { verb: 'step', sequence: Math.min(2147483647, priorSeq + 1), deltaSeconds: stepSeconds };
      } else {
        const priorSeq =
          existingBlock && existingBlock.kind === 'living-scene'
            ? Number((existingBlock.props as unknown as Record<string, any>).control?.sequence) || 0
            : 0;
        rawProps.control = { verb: body.action, sequence: Math.min(2147483647, priorSeq + 1) };
      }
      rawProps.playback = mergedPlayback;
      delete (rawProps as Record<string, unknown>).action;
      delete (rawProps as Record<string, unknown>).stepSeconds;
    }
    if (body.stepSeconds !== undefined && body.action !== 'step') {
      json(res, 400, { error: 'stepSeconds is only valid with action "step".' });
      return { handled: true };
    }
    const checked = validateLivingSceneBlockProps(rawProps, 'livingScenes.preview');
    if (!checked.ok) {
      json(res, 400, {
        ok: false,
        error: checked.findings.map((finding) => finding.message).join('; '),
        findings: checked.findings,
      });
      return { handled: true };
    }
    const allBlockIds = new Set(sourceDoc.pages.flatMap((entry) => entry.blocks.map((block) => block.id)));
    let blockId = requestedBlockId;
    if (!blockId) {
      const base = `scene-${sceneId}`.slice(0, 56);
      blockId = base;
      let suffix = 2;
      while (allBlockIds.has(blockId) && suffix <= 99) {
        blockId = `${base}-${suffix}`;
        suffix += 1;
      }
      if (allBlockIds.has(blockId)) {
        json(res, 409, { ok: false, code: 'validation_failed', error: 'No unique block id is available for this scene preview.' });
        return { handled: true };
      }
    }
    const blockProps = {
      ...checked.props,
      ...(checked.props.title ? {} : { title: (existingBlock && existingBlock.kind === 'living-scene' ? existingBlock.props.title : undefined) ?? scene.label }),
    };
    const blockOps = existingBlock
      ? [{ op: 'update-block', pageId, blockId, props: blockProps as unknown as Record<string, unknown> }]
      : [
          {
            op: 'add-block',
            pageId,
            block: {
              id: blockId,
              kind: 'living-scene',
              region: typeof body.region === 'string' ? body.region : 'main',
              props: blockProps,
            },
          },
        ];
    const ops = previewPresentation
      ? [
          ...blockOps,
          { op: 'set-presentation', pageId, presentation: previewPresentation as Record<string, unknown> },
        ]
      : blockOps;
    const baseRevision =
      state.pendingDocument && state.pendingRevision !== null ? state.pendingRevision : state.approvedRevision;
    const result = webStage.applyPreviewTransaction(
      {
        transactionId: `director-preview-${randomBytes(8).toString('hex')}`,
        baseRevision,
        scope: webStage.scope(),
        ops,
      },
      currentSafety,
    );
    if (!result.ok) {
      json(res, 409, result);
      return { handled: true };
    }
    json(res, 200, {
      ok: true,
      preview: {
        sceneId,
        presetId: typeof body.presetId === 'string' ? body.presetId : null,
        pageId,
        blockId,
        blockAction: existingBlock ? 'update' : 'add',
        pendingRevision: result.pendingRevision,
        approvalRequired: true,
        direct: false,
        ...(previewPresentation ? { presentation: previewPresentation } : {}),
      },
      result,
      state: { ...webStage.directorState(), safety: safety() },
    });
    return { handled: true };
  }

  if (path === '/api/web-stage/looks') {
    if (req.method !== 'POST') {
      json(res, 405, { error: 'POST only.' });
      return { handled: true };
    }
    let payload: unknown;
    try {
      payload = await readJson(req, 32768);
    } catch (error) {
      json(res, error instanceof BodyTooLarge ? 413 : 400, {
        error: error instanceof BodyTooLarge ? 'Saved looks request exceeds 32 KiB.' : 'A JSON body is required.',
      });
      return { handled: true };
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      json(res, 400, { error: 'A JSON object is required.' });
      return { handled: true };
    }
    const body = payload as Record<string, unknown>;
    for (const key of Object.keys(body)) {
      if (key !== 'looks') {
        json(res, 400, { error: `Unknown field "${key}".` });
        return { handled: true };
      }
    }
    const checked = validateLivingSceneLooks(body.looks, 'looks');
    if (!checked.ok) {
      json(res, 400, {
        ok: false,
        error: checked.findings.map((finding) => finding.message).join('; '),
        findings: checked.findings,
      });
      return { handled: true };
    }
    const currentSafety = safety();
    if (!webStage.enabled()) {
      json(res, 409, { ok: false, code: 'disabled', error: 'Web Stage is disabled (set WEB_STAGE_ENABLED=1).' });
      return { handled: true };
    }
    if (!webStage.active()) {
      json(res, 409, { ok: false, code: 'inactive', error: 'No Web Stage production is active.' });
      return { handled: true };
    }
    if (currentSafety.stopped) {
      json(res, 409, { ok: false, code: 'stopped', error: 'Emergency STOP is latched.' });
      return { handled: true };
    }
    const state = webStage.directorState();
    if (!state.document) {
      json(res, 409, { ok: false, code: 'inactive', error: 'No Web Stage document is active.' });
      return { handled: true };
    }
    const baseRevision =
      state.pendingDocument && state.pendingRevision !== null ? state.pendingRevision : state.approvedRevision;
    const result = webStage.applyPreviewTransaction(
      {
        transactionId: `director-looks-${randomBytes(8).toString('hex')}`,
        baseRevision,
        scope: webStage.scope(),
        ops: [{ op: 'set-looks', looks: checked.looks }],
      },
      currentSafety,
    );
    if (!result.ok) {
      json(res, 409, result);
      return { handled: true };
    }
    json(res, 200, {
      ok: true,
      looks: checked.looks,
      result,
      state: { ...webStage.directorState(), safety: safety() },
    });
    return { handled: true };
  }

  if (path === '/api/web-stage/living-scenes/presentation') {
    if (req.method !== 'POST') {
      json(res, 405, { error: 'POST only.' });
      return { handled: true };
    }
    let payload: unknown;
    try {
      payload = await readJson(req, 8192);
    } catch (error) {
      json(res, error instanceof BodyTooLarge ? 413 : 400, {
        error: error instanceof BodyTooLarge ? 'Presentation request exceeds 8 KiB.' : 'A JSON body is required.',
      });
      return { handled: true };
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      json(res, 400, { error: 'A JSON object is required.' });
      return { handled: true };
    }
    const body = payload as Record<string, unknown>;
    for (const key of Object.keys(body)) {
      if (!LIVING_SCENE_PRESENTATION_KEYS.has(key)) {
        json(res, 400, { error: `Unknown field "${key}".` });
        return { handled: true };
      }
    }
    const presentationFindings: Array<{ code: string; path?: string; message: string }> = [];
    const parsedPresentation = validatePresentationSpec(body.presentation, 'presentation', presentationFindings as any);
    if (!parsedPresentation) {
      json(res, 400, {
        ok: false,
        error: presentationFindings.map((finding) => finding.message).join('; '),
        findings: presentationFindings,
      });
      return { handled: true };
    }
    const currentSafety = safety();
    if (!webStage.enabled()) {
      json(res, 409, { ok: false, code: 'disabled', error: 'Web Stage is disabled (set WEB_STAGE_ENABLED=1).' });
      return { handled: true };
    }
    if (!webStage.active()) {
      json(res, 409, { ok: false, code: 'inactive', error: 'No Web Stage production is active.' });
      return { handled: true };
    }
    if (currentSafety.stopped) {
      json(res, 409, { ok: false, code: 'stopped', error: 'Emergency STOP is latched.' });
      return { handled: true };
    }
    const state = webStage.directorState();
    const sourceDoc = state.pendingDocument ?? state.document;
    if (!sourceDoc) {
      json(res, 409, { ok: false, code: 'inactive', error: 'No Web Stage document is active.' });
      return { handled: true };
    }
    const requestedPageId = typeof body.pageId === 'string' && body.pageId ? body.pageId : '';
    if (requestedPageId && !WEB_STAGE_ID_PATTERN.test(requestedPageId)) {
      json(res, 400, { error: 'pageId must be a valid page id.' });
      return { handled: true };
    }
    const pageId = requestedPageId || (state.pendingDocument ? state.pendingActivePageId : state.activePageId) || sourceDoc.initialPageId;
    if (!sourceDoc.pages.some((entry) => entry.id === pageId)) {
      json(res, 409, { ok: false, code: 'unknown_page', error: `Unknown Web Stage page "${pageId}".` });
      return { handled: true };
    }
    const baseRevision = state.pendingDocument && state.pendingRevision !== null ? state.pendingRevision : state.approvedRevision;
    const result = webStage.applyPreviewTransaction(
      {
        transactionId: `director-presentation-${randomBytes(8).toString('hex')}`,
        baseRevision,
        scope: webStage.scope(),
        ops: [{ op: 'set-presentation', pageId, presentation: parsedPresentation }],
      },
      currentSafety,
    );
    if (!result.ok) {
      json(res, 409, result);
      return { handled: true };
    }
    json(res, 200, {
      ok: true,
      preview: {
        pageId,
        presentation: parsedPresentation,
        pendingRevision: result.pendingRevision,
        approvalRequired: true,
        direct: false,
      },
      result,
      state: { ...webStage.directorState(), safety: safety() },
    });
    return { handled: true };
  }

  if (path === '/api/web-stage/direct') {
    if (req.method !== 'POST') {
      json(res, 405, { error: 'POST only.' });
      return { handled: true };
    }
    let payload: unknown;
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
    webStage.setDirectMode(enabled);
    json(res, 200, { ok: true, direct: webStage.directMode(), state: { ...webStage.directorState(), safety: safety() } });
    return { handled: true };
  }

  if (path === '/api/web-stage/working-draft-inspection') {
    if (req.method !== 'POST') {
      json(res, 405, { error: 'POST only.' });
      return { handled: true };
    }
    let payload: unknown;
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
    webStage.setWorkingDraftInspection(enabled);
    json(res, 200, { ok: true, workingDraftInspection: webStage.workingDraftInspection(), state: { ...webStage.directorState(), safety: safety() } });
    return { handled: true };
  }

  if (path === '/api/web-stage/approve') {
    if (req.method !== 'POST') {
      json(res, 405, { error: 'POST only.' });
      return { handled: true };
    }
    let payload: unknown;
    try {
      payload = await readJson(req, 8192);
    } catch {
      json(res, 400, { error: 'A JSON body with exact revision is required.' });
      return { handled: true };
    }
    const body = payload as {
      revision?: unknown;
      approveCustomCode?: unknown;
      customCodeDigests?: unknown;
    } | null;
    const revision = body?.revision;
    if (!Number.isInteger(revision) || (revision as number) < 0) {
      json(res, 400, { error: 'revision must be a non-negative integer.' });
      return { handled: true };
    }
    if (body?.approveCustomCode !== undefined && typeof body.approveCustomCode !== 'boolean') {
      json(res, 400, { error: 'approveCustomCode must be a boolean.' });
      return { handled: true };
    }
    let customCodeDigests: Record<string, string> | undefined;
    if (body?.customCodeDigests !== undefined) {
      if (typeof body.customCodeDigests !== 'object' || body.customCodeDigests === null || Array.isArray(body.customCodeDigests)) {
        json(res, 400, { error: 'customCodeDigests must be an object map of blockId -> sha256 hex digest.' });
        return { handled: true };
      }
      customCodeDigests = {};
      for (const [k, v] of Object.entries(body.customCodeDigests as Record<string, unknown>)) {
        if (typeof v !== 'string') {
          json(res, 400, { error: `customCodeDigests["${k}"] must be a string digest.` });
          return { handled: true };
        }
        customCodeDigests[k] = v;
      }
    }
    const result = webStage.approve(Number(revision), safety(), {
      ...(typeof body?.approveCustomCode === 'boolean' ? { approveCustomCode: body.approveCustomCode } : {}),
      ...(customCodeDigests ? { customCodeDigests } : {}),
    });
    if (result.ok) {
      const nextSceneId = result.snapshot.activePage?.sceneId;
      if (nextSceneId && stage.state().sceneId !== nextSceneId && !stage.state().stopped) {
        stage.apply({ type: 'goto-scene', sceneId: nextSceneId }, { privileged: true });
      }
    }
    json(res, result.ok ? 200 : 409, result);
    return { handled: true };
  }

  if (path === '/api/web-stage/reject') {
    if (req.method !== 'POST') {
      json(res, 405, { error: 'POST only.' });
      return { handled: true };
    }
    const result = webStage.reject();
    json(res, 200, { ...result, state: { ...webStage.directorState(), safety: safety() } });
    return { handled: true };
  }

  if (path === '/api/web-stage/undo') {
    if (req.method !== 'POST') {
      json(res, 405, { error: 'POST only.' });
      return { handled: true };
    }
    const result = webStage.undo(safety());
    if (result.ok) {
      const nextSceneId = result.snapshot.activePage?.sceneId;
      if (nextSceneId && stage.state().sceneId !== nextSceneId && !stage.state().stopped) {
        stage.apply({ type: 'goto-scene', sceneId: nextSceneId }, { privileged: true });
      }
    }
    json(res, result.ok ? 200 : 409, result);
    return { handled: true };
  }

  if (path === '/api/web-stage/pending-undo') {
    if (req.method !== 'POST') {
      json(res, 405, { error: 'POST only.' });
      return { handled: true };
    }
    const result = webStage.undoPending(safety());
    json(res, result.ok ? 200 : 409, result);
    return { handled: true };
  }

  if (path === '/api/web-stage/focus') {
    if (req.method !== 'POST') {
      json(res, 405, { error: 'POST only.' });
      return { handled: true };
    }
    let payload: unknown;
    try {
      payload = await readJson(req, 2048);
    } catch {
      json(res, 400, { error: 'A JSON body with blockId (string or null) is required.' });
      return { handled: true };
    }
    const rawBlockId = (payload as { blockId?: unknown } | null)?.blockId;
    if (rawBlockId !== null && rawBlockId !== undefined && typeof rawBlockId !== 'string') {
      json(res, 400, { error: 'blockId must be a string or null.' });
      return { handled: true };
    }
    const blockId = typeof rawBlockId === 'string' && rawBlockId.trim().length > 0 ? rawBlockId.trim() : null;
    const result = webStage.setCanvasFocus(blockId, safety());
    json(res, result.ok ? 200 : 409, result);
    return { handled: true };
  }

  if (path === '/api/web-stage/navigate') {
    if (req.method !== 'POST') {
      json(res, 405, { error: 'POST only.' });
      return { handled: true };
    }
    let payload: unknown;
    try {
      payload = await readJson(req, 4096);
    } catch (error) {
      json(res, error instanceof BodyTooLarge ? 413 : 400, {
        error: error instanceof BodyTooLarge ? 'Request exceeds 4 KiB.' : 'A JSON body is required.',
      });
      return { handled: true };
    }
    const pageId = (payload as { pageId?: unknown })?.pageId;
    if (typeof pageId !== 'string' || pageId.trim().length === 0) {
      json(res, 400, { error: 'pageId is required.' });
      return { handled: true };
    }
    const currentSafety = safety();
    if (!webStage.enabled()) {
      json(res, 409, { ok: false, code: 'disabled', error: 'Web Stage is disabled (set WEB_STAGE_ENABLED=1).' });
      return { handled: true };
    }
    if (!webStage.active()) {
      json(res, 409, { ok: false, code: 'inactive', error: 'No Web Stage production is active.' });
      return { handled: true };
    }
    if (currentSafety.stopped) {
      json(res, 409, { ok: false, code: 'stopped', error: 'Emergency STOP is latched.' });
      return { handled: true };
    }

    const dirState = webStage.directorState();
    const targetPage = dirState.document?.pages.find((entry) => entry.id === pageId);
    if (!targetPage) {
      json(res, 409, { ok: false, code: 'unknown_page', error: `Unknown Web Stage page "${pageId}".` });
      return { handled: true };
    }

    // If the page is bound to a production scene, drive the authoritative stage
    // reducer first so stage slide state, narration, continuity and Web Stage
    // stay in lockstep. stage.onChange triggers webStage.syncFromStage().
    if (targetPage.sceneId && stage.state().sceneId !== targetPage.sceneId) {
      const stageResult = stage.apply({ type: 'goto-scene', sceneId: targetPage.sceneId }, { privileged: true });
      if (!stageResult.ok && webStage.directorState().activePageId !== targetPage.id) {
        const fallback = webStage.navigate(targetPage.id, safety());
        json(res, fallback.ok ? 200 : 409, fallback);
        return { handled: true };
      }
      const after = webStage.publicState();
      json(res, 200, {
        ok: true,
        changed: true,
        webRevision: after.webRevision,
        seq: after.seq,
        activePageId: after.activePageId,
        snapshot: after,
      });
      return { handled: true };
    }

    const result = webStage.navigate(targetPage.id, currentSafety);
    json(res, result.ok ? 200 : 409, result);
    return { handled: true };
  }

  if (path === '/api/web-stage/transaction') {
    if (req.method !== 'POST') {
      json(res, 405, { error: 'POST only.' });
      return { handled: true };
    }
    let payload: unknown;
    try {
      payload = await readJson(req, 64 * 1024);
    } catch (error) {
      json(res, error instanceof BodyTooLarge ? 413 : 400, {
        error: error instanceof BodyTooLarge ? 'Transaction exceeds 64 KiB.' : 'A JSON body is required.',
      });
      return { handled: true };
    }
    let review: { approveCustomCode?: boolean; customCodeDigests?: Record<string, string> } | undefined;
    let txPayload = payload;
    if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
      const rec = payload as Record<string, unknown>;
      if ('approveCustomCode' in rec || 'customCodeDigests' in rec) {
        const { approveCustomCode, customCodeDigests, ...rest } = rec;
        txPayload = rest;
        review = {
          ...(typeof approveCustomCode === 'boolean' ? { approveCustomCode } : {}),
          ...(customCodeDigests && typeof customCodeDigests === 'object' && !Array.isArray(customCodeDigests)
            ? { customCodeDigests: customCodeDigests as Record<string, string> }
            : {}),
        };
      }
    }
    const result = webStage.applyTransaction(txPayload, safety(), review);
    if (!result.ok) {
      const status = result.code === 'invalid_transaction' ? 400 : 409;
      json(res, status, result);
      return { handled: true };
    }
    // If the committed transaction navigated to a scene-bound page, keep the
    // authoritative stage scene aligned as well.
    const nextSceneId = result.snapshot.activePage?.sceneId;
    if (nextSceneId && stage.state().sceneId !== nextSceneId && !stage.state().stopped) {
      stage.apply({ type: 'goto-scene', sceneId: nextSceneId }, { privileged: true });
    }
    json(res, 200, result);
    return { handled: true };
  }

  json(res, 404, { error: 'Not found.' });
  return { handled: true };
}
