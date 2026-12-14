import { copyFile, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';
import { createId } from './context-contract.ts';
import { preflightProduction, resolveProductionAsset, type Finding, type Production, type PreflightResult } from './production.ts';
import type { ProductionRuntime } from './production-runtime.ts';
import type { LiveCanvasController } from './live-visual.ts';
import type { VisualDocument } from './visual.ts';

export type RehearsalStatus = 'proposed' | 'accepted' | 'rejected';
export type RehearsalProvenanceSource = 'director' | 'voice' | 'ai';
export const MAX_NOTES = 200;
export const MAX_CORRECTIONS = 200;
export const MAX_VISUALS = 20;
export const MAX_ASSET_BYTES = 20 * 1024 * 1024;
const AUDIO_EXTENSIONS = new Set(['.wav', '.mp3', '.ogg', '.m4a', '.aac', '.flac']);

export interface RehearsalProvenance {
  source: RehearsalProvenanceSource;
  ref?: string;
}

export interface RehearsalNote {
  id: string;
  sceneId?: string;
  text: string;
  status: RehearsalStatus;
  createdAt: number;
  updatedAt: number;
  provenance: RehearsalProvenance;
}

export type CorrectionKind =
  | 'scene-title'
  | 'scene-body'
  | 'scene-notes'
  | 'narration-script'
  | 'narration-audio'
  | 'briefing'
  | 'cue'
  | 'layout'
  | 'visual';

export interface RehearsalCorrection {
  id: string;
  kind: CorrectionKind;
  sceneId?: string;
  cueName?: string;
  value?: string;
  assetId?: string;
  visualId?: string;
  status: RehearsalStatus;
  note?: string;
  createdAt: number;
  updatedAt: number;
  provenance: RehearsalProvenance;
}

export interface RehearsalVisual {
  id: string;
  visualId: string;
  sceneId?: string;
  document: VisualDocument;
  createdAt: number;
  provenance: RehearsalProvenance;
}

export interface RehearsalAsset {
  id: string;
  filename: string;
  extension: string;
  bytes: number;
  contentType: string;
  createdAt: number;
}

export interface RehearsalDraft {
  schemaVersion: 1;
  rehearsalId: string;
  productionId: string;
  productionRevision: number;
  sourceTitle: string;
  createdAt: number;
  updatedAt: number;
  revision: number;
  status: 'open' | 'reassembled';
  notes: RehearsalNote[];
  corrections: RehearsalCorrection[];
  visuals: RehearsalVisual[];
  assets: RehearsalAsset[];
  reassembled?: { id: string; revision: number; at: number; backup?: string };
}

export interface RehearsalFinding {
  code: string;
  message: string;
}

export interface RehearsalChange {
  id: string;
  kind: CorrectionKind;
  sceneId?: string;
  cueName?: string;
  before?: unknown;
  after?: unknown;
  note?: string;
}

export interface ReassemblePreview {
  ok: boolean;
  target: { id: string; revision: number; activeSource: boolean; requiresNewId: boolean; targetExists: boolean; installedRevision: number | null };
  changes: RehearsalChange[];
  findings: RehearsalFinding[];
  narrationFlags: Array<{ sceneId: string; audio?: string; state: 'current' | 'stale' | 'missing' }>;
  summary: { sceneCount: number; visualCount: number; cueCount: number; remoteButtonCount: number } | null;
}

export interface RehearsalService {
  start(productionId: string, productionRevision?: number): Promise<{ draft: RehearsalDraft; sourceScenes: Array<{ id: string; title: string }> }>;
  read(productionId: string, productionRevision: number): Promise<RehearsalDraft | null>;
  addNote(input: { productionId: string; productionRevision: number; expectedRevision?: number; sceneId?: string; text: string; provenance?: RehearsalProvenance }): Promise<RehearsalDraft>;
  addCorrection(input: { productionId: string; productionRevision: number; expectedRevision?: number; kind: CorrectionKind; sceneId?: string; cueName?: string; value?: string; assetId?: string; visualId?: string; note?: string; provenance?: RehearsalProvenance }): Promise<RehearsalDraft>;
  setStatus(input: { productionId: string; productionRevision: number; expectedRevision?: number; id: string; status: RehearsalStatus }): Promise<RehearsalDraft>;
  deleteItem(input: { productionId: string; productionRevision: number; expectedRevision?: number; id: string }): Promise<RehearsalDraft>;
  addVisual(input: { productionId: string; productionRevision: number; expectedRevision?: number; sceneId?: string; visualId?: string }): Promise<RehearsalDraft>;
  addVoiceSuggestion(input: { productionId: string; productionRevision: number; expectedRevision?: number; consent: boolean; sceneId?: string; text: string; kind?: CorrectionKind }): Promise<RehearsalDraft>;
  addAsset(input: { productionId: string; productionRevision: number; expectedRevision?: number; filename: string; contentType: string; buffer: Buffer }): Promise<{ draft: RehearsalDraft; asset: RehearsalAsset }>;
  preview(draft: RehearsalDraft, newId?: string): Promise<ReassemblePreview>;
  commit(draft: RehearsalDraft, input: { expectedRevision: number; newId?: string; confirmReplace?: boolean }): Promise<{ ok: true; installed: { id: string; revision: number; directory: string }; backup?: string; preview: ReassemblePreview } | { ok: false; findings: RehearsalFinding[] }>;
  reset(productionId: string, productionRevision: number): Promise<void>;
  assetPath(draft: RehearsalDraft, asset: RehearsalAsset): string;
}

function safeSegment(value: string): boolean {
  return /^[a-z0-9][a-z0-9._-]{0,63}$/.test(value);
}

function fileFor(dir: string, productionId: string, revision: number): string {
  return join(dir, 'drafts', `${productionId}@${revision}.json`);
}

function manifestAssets(manifest: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const key of ['media', 'references']) {
    const list = manifest[key];
    if (Array.isArray(list)) for (const entry of list) if (typeof entry === 'string' && entry) out.push(entry);
  }
  const scenes = Array.isArray(manifest.scenes) ? manifest.scenes : [];
  for (const scene of scenes) {
    if (typeof scene !== 'object' || scene === null) continue;
    const narration = (scene as { narration?: unknown }).narration;
    if (typeof narration === 'object' && narration !== null) {
      const audio = (narration as { audio?: unknown }).audio;
      if (typeof audio === 'string' && audio) out.push(audio);
    }
  }
  return [...new Set(out)];
}

async function pathExists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

function isSafeValue(value: string): boolean {
  return value.length > 0 && !value.includes(String.fromCharCode(0)) && !value.includes(String.fromCharCode(92)) && !value.startsWith('/') && !value.split('/').some((part) => part === '..');
}

export function createRehearsalService(options: {
  productionsDir: string;
  dir: string;
  runtime: ProductionRuntime;
  liveCanvas: LiveCanvasController;
  now?: () => number;
  random?: (size: number) => Buffer;
}): RehearsalService {
  const now = options.now ?? Date.now;
  const random = options.random ?? ((size: number) => Buffer.from(Array.from({ length: size }, (_, index) => (index * 37 + 11) % 256)));
  const draftsDir = join(options.dir, 'drafts');
  const stagingRoot = join(options.productionsDir, '.staging');

  const sourcePath = (id: string) => join(options.productionsDir, id, 'production.json');
  const assetDir = (rehearsalId: string) => join(options.dir, 'assets', rehearsalId);

  const readSource = async (id: string): Promise<{ manifest: Record<string, unknown>; production: Production; root: string }> => {
    if (!safeSegment(id)) throw new Error('invalid production id');
    const root = join(options.productionsDir, id);
    const parsed = JSON.parse(await readFile(sourcePath(id), 'utf8')) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('production.json is not an object');
    const preflight = await preflightProduction(parsed, root, {
      exists: async (file) => {
        const target = resolveProductionAsset(root, file);
        return target ? pathExists(target) : false;
      },
    });
    if (!preflight.ok || !preflight.production) throw new Error(preflight.findings.map((finding) => finding.message).join('; '));
    return { manifest: parsed as Record<string, unknown>, production: preflight.production, root };
  };

  const readDraft = async (productionId: string, productionRevision: number): Promise<RehearsalDraft | null> => {
    try {
      const parsed = JSON.parse(await readFile(fileFor(options.dir, productionId, productionRevision), 'utf8')) as RehearsalDraft;
      return parsed && parsed.schemaVersion === 1 ? parsed : null;
    } catch {
      return null;
    }
  };

  const writeDraft = async (draft: RehearsalDraft): Promise<void> => {
    await mkdir(draftsDir, { recursive: true, mode: 0o700 });
    const path = fileFor(options.dir, draft.productionId, draft.productionRevision);
    const temp = `${path}.tmp-${process.pid}-${random(6).toString('hex')}`;
    await writeFile(temp, JSON.stringify(draft, null, 2), { mode: 0o600 });
    await rename(temp, path);
  };

  const mutate = async (
    productionId: string,
    productionRevision: number,
    expectedRevision: number | undefined,
    mutateDraft: (draft: RehearsalDraft) => void,
  ): Promise<RehearsalDraft> => {
    const draft = await readDraft(productionId, productionRevision);
    if (!draft) throw new Error('No rehearsal draft exists for that production revision.');
    if (expectedRevision !== undefined && expectedRevision !== draft.revision) {
      throw new Error(`Draft revision is ${draft.revision}, not ${expectedRevision}. Reload the rehearsal.`);
    }
    mutateDraft(draft);
    draft.revision += 1;
    draft.updatedAt = now();
    await writeDraft(draft);
    return draft;
  };

  const start: RehearsalService['start'] = async (productionId, productionRevision) => {
    const source = await readSource(productionId);
    const revision = productionRevision ?? source.production.revision;
    if (revision !== source.production.revision) throw new Error(`Source production is at revision ${source.production.revision}, not ${revision}.`);
    const existing = await readDraft(productionId, revision);
    if (existing) return { draft: existing, sourceScenes: source.production.scenes.map((scene) => ({ id: scene.id, title: scene.title })) };
    const at = now();
    const draft: RehearsalDraft = {
      schemaVersion: 1,
      rehearsalId: createId('rehearsal', { random: options.random }),
      productionId,
      productionRevision: revision,
      sourceTitle: source.production.title,
      createdAt: at,
      updatedAt: at,
      revision: 0,
      status: 'open',
      notes: [],
      corrections: [],
      visuals: [],
      assets: [],
    };
    await writeDraft(draft);
    return { draft, sourceScenes: source.production.scenes.map((scene) => ({ id: scene.id, title: scene.title })) };
  };

  const read = async (productionId: string, productionRevision: number) => {
    const draft = await readDraft(productionId, productionRevision);
    if (!draft) return null;
    return draft;
  };

  const addNote: RehearsalService['addNote'] = async (input) => {
    const text = input.text?.trim() ?? '';
    if (!text || text.length > 500) throw new Error('A note must be 1-500 characters.');
    return mutate(input.productionId, input.productionRevision, input.expectedRevision, (draft) => {
      if (draft.notes.length >= MAX_NOTES) throw new Error('The rehearsal note limit has been reached.');
      const at = now();
      draft.notes.push({
        id: createId('note', { random: options.random }),
        ...(input.sceneId ? { sceneId: input.sceneId } : {}),
        text,
        status: 'proposed',
        createdAt: at,
        updatedAt: at,
        provenance: input.provenance ?? { source: 'director' },
      });
    });
  };

  const addCorrection: RehearsalService['addCorrection'] = async (input) => {
    if (input.kind === 'narration-audio' && !input.assetId) throw new Error('Narration audio needs an uploaded asset.');
    if (input.kind === 'visual' && !input.visualId) throw new Error('Visual correction needs a stored visual id.');
    return mutate(input.productionId, input.productionRevision, input.expectedRevision, (draft) => {
      if (draft.corrections.length >= MAX_CORRECTIONS) throw new Error('The rehearsal correction limit has been reached.');
      const at = now();
      draft.corrections.push({
        id: createId('corr', { random: options.random }),
        kind: input.kind,
        ...(input.sceneId ? { sceneId: input.sceneId } : {}),
        ...(input.cueName ? { cueName: input.cueName } : {}),
        ...(input.value !== undefined ? { value: input.value } : {}),
        ...(input.assetId ? { assetId: input.assetId } : {}),
        ...(input.visualId ? { visualId: input.visualId } : {}),
        status: 'proposed',
        ...(input.note ? { note: input.note } : {}),
        createdAt: at,
        updatedAt: at,
        provenance: input.provenance ?? { source: 'director' },
      });
    });
  };

  const setStatus: RehearsalService['setStatus'] = async (input) =>
    mutate(input.productionId, input.productionRevision, input.expectedRevision, (draft) => {
      const target = draft.notes.find((note) => note.id === input.id) ?? draft.corrections.find((correction) => correction.id === input.id);
      if (!target) throw new Error('That rehearsal item does not exist.');
      target.status = input.status;
      target.updatedAt = now();
    });

  const deleteItem: RehearsalService['deleteItem'] = async (input) =>
    mutate(input.productionId, input.productionRevision, input.expectedRevision, (draft) => {
      const noteIndex = draft.notes.findIndex((note) => note.id === input.id);
      if (noteIndex !== -1) {
        draft.notes.splice(noteIndex, 1);
        return;
      }
      const correctionIndex = draft.corrections.findIndex((correction) => correction.id === input.id);
      if (correctionIndex !== -1) draft.corrections.splice(correctionIndex, 1);
    });

  const addVisual: RehearsalService['addVisual'] = async (input) => {
    const document = options.liveCanvas.exportVisual();
    if (!document) throw new Error('There is no approved live canvas to store.');
    return mutate(input.productionId, input.productionRevision, input.expectedRevision, (draft) => {
      if (draft.visuals.length >= MAX_VISUALS) throw new Error('The rehearsal visual limit has been reached.');
      const visualId = input.visualId?.trim() || `rehearsal-${draft.rehearsalId.slice(-8)}-${draft.visuals.length + 1}`;
      if (!safeSegment(visualId) || visualId === 'live-sketch') throw new Error('The visual id is invalid or reserved.');
      draft.visuals.push({
        id: createId('visual', { random: options.random }),
        visualId,
        ...(input.sceneId ? { sceneId: input.sceneId } : {}),
        document,
        createdAt: now(),
        provenance: { source: 'director' },
      });
    });
  };

  const addVoiceSuggestion: RehearsalService['addVoiceSuggestion'] = async (input) => {
    if (!input.consent) throw new Error('Explicit consent is required for a voice-derived suggestion.');
    const text = input.text?.trim() ?? '';
    if (!text || text.length > 500) throw new Error('A voice suggestion must be 1-500 characters.');
    return mutate(input.productionId, input.productionRevision, input.expectedRevision, (draft) => {
      if (draft.corrections.length >= MAX_CORRECTIONS) throw new Error('The rehearsal correction limit has been reached.');
      const at = now();
      draft.corrections.push({
        id: createId('corr', { random: options.random }),
        kind: input.kind ?? 'scene-body',
        ...(input.sceneId ? { sceneId: input.sceneId } : {}),
        value: text,
        status: 'proposed',
        createdAt: at,
        updatedAt: at,
        provenance: { source: 'voice' },
      });
    });
  };

  const addAsset: RehearsalService['addAsset'] = async (input) => {
    const extension = extname(input.filename).toLowerCase();
    if (!AUDIO_EXTENSIONS.has(extension)) throw new Error('Only local audio replacements are supported here.');
    if (input.buffer.length === 0 || input.buffer.length > MAX_ASSET_BYTES) throw new Error('The audio asset is empty or too large.');
    const draft = await readDraft(input.productionId, input.productionRevision);
    if (!draft) throw new Error('No rehearsal draft exists.');
    if (input.expectedRevision !== undefined && input.expectedRevision !== draft.revision) throw new Error('The rehearsal draft moved.');
    const asset: RehearsalAsset = {
      id: createId('asset', { random: options.random }),
      filename: input.filename.slice(0, 120),
      extension,
      bytes: input.buffer.length,
      contentType: input.contentType,
      createdAt: now(),
    };
    await mkdir(assetDir(draft.rehearsalId), { recursive: true, mode: 0o700 });
    await writeFile(join(assetDir(draft.rehearsalId), `${asset.id}${extension}`), input.buffer, { mode: 0o600 });
    draft.assets.push(asset);
    draft.revision += 1;
    draft.updatedAt = now();
    await writeDraft(draft);
    return { draft, asset };
  };

  const assetPath = (draft: RehearsalDraft, asset: RehearsalAsset): string =>
    join(assetDir(draft.rehearsalId), `${asset.id}${asset.extension}`);

  const applyCorrections = async (
    draft: RehearsalDraft,
    source: { manifest: Record<string, unknown>; root: string },
    stagingDir: string,
    targetId: string,
  ): Promise<{ ok: true; manifest: Record<string, unknown>; changes: RehearsalChange[] } | { ok: false; findings: RehearsalFinding[] }> => {
    const findings: RehearsalFinding[] = [];
    const changes: RehearsalChange[] = [];
    const manifest = JSON.parse(JSON.stringify(source.manifest)) as Record<string, unknown>;
    const scenes = Array.isArray(manifest.scenes) ? manifest.scenes as Array<Record<string, unknown>> : [];
    const accepted = draft.corrections.filter((correction) => correction.status === 'accepted');
    const sceneById = (id: string | undefined) => (id ? scenes.find((scene) => scene.id === id) : undefined);

    for (const correction of accepted) {
      if (correction.kind === 'briefing') {
        changes.push({ id: correction.id, kind: correction.kind, before: manifest.briefing, after: correction.value });
        manifest.briefing = correction.value ?? '';
      } else if (correction.kind === 'scene-title' || correction.kind === 'scene-body' || correction.kind === 'scene-notes') {
        const scene = sceneById(correction.sceneId);
        if (!scene) { findings.push({ code: 'scene.missing', message: `Correction ${correction.id} names a missing scene.` }); continue; }
        const key = correction.kind === 'scene-title' ? 'title' : correction.kind === 'scene-body' ? 'body' : 'notes';
        changes.push({ id: correction.id, kind: correction.kind, sceneId: correction.sceneId, before: scene[key], after: correction.value });
        scene[key] = correction.value ?? '';
      } else if (correction.kind === 'narration-script') {
        const scene = sceneById(correction.sceneId);
        if (!scene) { findings.push({ code: 'scene.missing', message: `Correction ${correction.id} names a missing scene.` }); continue; }
        const narration = typeof scene.narration === 'object' && scene.narration !== null ? scene.narration as Record<string, unknown> : {};
        changes.push({ id: correction.id, kind: correction.kind, sceneId: correction.sceneId, before: narration.script, after: correction.value });
        scene.narration = { ...narration, script: correction.value ?? '', audioState: narration.audio ? 'stale' : 'missing' };
      } else if (correction.kind === 'narration-audio') {
        const scene = sceneById(correction.sceneId);
        const asset = draft.assets.find((entry) => entry.id === correction.assetId);
        if (!scene || !asset) { findings.push({ code: 'asset.missing', message: `Narration audio correction ${correction.id} is incomplete.` }); continue; }
        const target = `media/narration/${scene.id}${asset.extension}`;
        const sourceAsset = assetPath(draft, asset);
        const destination = resolve(stagingDir, target);
        if (!isSafeValue(target) || !destination.startsWith(resolve(stagingDir))) {
          findings.push({ code: 'asset.escape', message: `Narration audio path is unsafe for ${scene.id}.` });
          continue;
        }
        await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
        await copyFile(sourceAsset, destination);
        const narration = typeof scene.narration === 'object' && scene.narration !== null ? scene.narration as Record<string, unknown> : {};
        scene.narration = { ...narration, audio: target, audioState: 'current' };
        const media = Array.isArray(manifest.media) ? manifest.media as string[] : [];
        if (!media.includes(target)) media.push(target);
        manifest.media = media;
        changes.push({ id: correction.id, kind: correction.kind, sceneId: correction.sceneId, after: target });
      } else if (correction.kind === 'cue') {
        const cues = Array.isArray(manifest.cues) ? manifest.cues as Array<Record<string, unknown>> : [];
        const name = correction.cueName ?? '';
        const action = correction.value ?? '';
        let parsed: unknown;
        try { parsed = JSON.parse(action); } catch { findings.push({ code: 'cue.invalid', message: `Cue ${name} is not valid JSON.` }); continue; }
        const index = cues.findIndex((cue) => cue.name === name);
        if (index === -1) cues.push({ name, action: parsed });
        else { changes.push({ id: correction.id, kind: correction.kind, cueName: name, before: cues[index]!.action, after: parsed }); cues[index]!.action = parsed; }
        manifest.cues = cues;
      } else if (correction.kind === 'layout') {
        try {
          const buttons = JSON.parse(correction.value ?? '[]') as unknown;
          if (!Array.isArray(buttons)) throw new Error('not an array');
          changes.push({ id: correction.id, kind: correction.kind, before: manifest.remoteLayout, after: buttons });
          manifest.remoteLayout = { buttons };
        } catch {
          findings.push({ code: 'layout.invalid', message: 'Layout correction must be a JSON array of buttons.' });
        }
      } else if (correction.kind === 'visual') {
        const visual = draft.visuals.find((entry) => entry.id === correction.visualId);
        if (!visual) { findings.push({ code: 'visual.missing', message: `Visual correction ${correction.id} is missing its document.` }); continue; }
        const visuals = Array.isArray(manifest.visuals) ? manifest.visuals as unknown[] : [];
        visuals.push({ ...visual.document, id: visual.visualId });
        manifest.visuals = visuals;
        const scene = sceneById(correction.sceneId);
        if (scene) scene.visual = visual.visualId;
        changes.push({ id: correction.id, kind: correction.kind, sceneId: correction.sceneId, after: visual.visualId });
      }
    }
    const narrationFlags: Array<{ sceneId: string; audio?: string; state: 'current' | 'stale' | 'missing' }> = [];
    for (const scene of scenes) {
      const narration = typeof scene.narration === 'object' && scene.narration !== null ? scene.narration as Record<string, unknown> : null;
      if (!narration) continue;
      const audio = typeof narration.audio === 'string' ? narration.audio : undefined;
      const state = narration.audioState === 'current' ? 'current' : audio ? 'stale' : 'missing';
      narration.audioState = state;
      if (typeof scene.id === 'string') narrationFlags.push({ sceneId: scene.id, ...(audio ? { audio } : {}), state });
    }
    manifest.id = targetId;
    manifest.revision = draft.productionRevision + 1;
    return findings.length > 0 ? { ok: false, findings } : { ok: true, manifest, changes };
  };

  const prepareStaging = async (draft: RehearsalDraft, source: { manifest: Record<string, unknown>; root: string }, stagingDir: string, targetId: string) => {
    await mkdir(stagingDir, { recursive: true, mode: 0o700 });
    for (const asset of manifestAssets(source.manifest)) {
      const from = resolveProductionAsset(source.root, asset);
      const to = resolve(stagingDir, asset);
      if (!from || !to.startsWith(resolve(stagingDir))) continue;
      await mkdir(dirname(to), { recursive: true, mode: 0o700 });
      await copyFile(from, to);
    }
    return applyCorrections(draft, source, stagingDir, targetId);
  };

  const narrationFlagsFor = (manifest: Record<string, unknown>): Array<{ sceneId: string; audio?: string; state: 'current' | 'stale' | 'missing' }> => {
    const scenes = Array.isArray(manifest.scenes) ? manifest.scenes as Array<Record<string, unknown>> : [];
    return scenes.flatMap((scene) => {
      const narration = typeof scene.narration === 'object' && scene.narration !== null ? scene.narration as Record<string, unknown> : null;
      if (!narration || typeof scene.id !== 'string') return [];
      return [{ sceneId: scene.id, ...(typeof narration.audio === 'string' ? { audio: narration.audio } : {}), state: narration.audioState as 'current' | 'stale' | 'missing' }];
    });
  };

  const preview = async (draft: RehearsalDraft, newId?: string): Promise<ReassemblePreview> => {
    const source = await readSource(draft.productionId);
    if (source.production.revision !== draft.productionRevision) {
      return {
        ok: false,
        target: { id: newId ?? draft.productionId, revision: draft.productionRevision + 1, activeSource: false, requiresNewId: false, targetExists: false, installedRevision: null },
        changes: [],
        findings: [{ code: 'source.stale', message: `Source revision is ${source.production.revision}, not ${draft.productionRevision}.` }],
        narrationFlags: [],
        summary: null,
      };
    }
    const activeSource = options.runtime.active()?.id === draft.productionId;
    const targetId = newId && safeSegment(newId) ? newId : draft.productionId;
    const targetRevision = draft.productionRevision + 1;
    const targetPath = join(options.productionsDir, targetId);
    const targetExists = await pathExists(join(targetPath, 'production.json'));
    let installedRevision: number | null = null;
    if (targetExists) {
      try {
        const existing = JSON.parse(await readFile(join(targetPath, 'production.json'), 'utf8')) as { revision?: unknown };
        installedRevision = Number.isInteger(existing.revision) ? Number(existing.revision) : null;
      } catch { installedRevision = null; }
    }
    const stagingDir = join(options.dir, '.staging', `preview-${draft.rehearsalId}-${random(6).toString('hex')}`);
    try {
      const built = await prepareStaging(draft, source, stagingDir, targetId);
      if (!built.ok) {
        return { ok: false, target: { id: targetId, revision: targetRevision, activeSource, requiresNewId: activeSource, targetExists, installedRevision }, changes: [], findings: built.findings, narrationFlags: [], summary: null };
      }
      const preflight = await preflightProduction(built.manifest, stagingDir, {
        exists: async (file) => {
          const target = resolveProductionAsset(stagingDir, file);
          return target ? pathExists(target) : false;
        },
      });
      const narrationFlags = narrationFlagsFor(built.manifest);
      if (!preflight.ok || !preflight.production) {
        return {
          ok: false,
          target: { id: targetId, revision: targetRevision, activeSource, requiresNewId: activeSource, targetExists, installedRevision },
          changes: built.changes,
          findings: preflight.findings.map((finding: Finding) => ({ code: 'production.invalid', message: `${finding.code}: ${finding.message}` })),
          narrationFlags,
          summary: null,
        };
      }
      return {
        ok: true,
        target: { id: targetId, revision: targetRevision, activeSource, requiresNewId: activeSource, targetExists, installedRevision },
        changes: built.changes,
        findings: [],
        narrationFlags,
        summary: {
          sceneCount: preflight.production.scenes.length,
          visualCount: preflight.production.visuals.length,
          cueCount: preflight.production.cues.length,
          remoteButtonCount: preflight.production.remoteLayout.buttons.length,
        },
      };
    } finally {
      await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
    }
  };

  const commit: RehearsalService['commit'] = async (draft, input) => {
    if (input.expectedRevision !== draft.revision) return { ok: false, findings: [{ code: 'draft.stale', message: `Draft revision is ${draft.revision}, not ${input.expectedRevision}.` }] };
    const source = await readSource(draft.productionId);
    if (source.production.revision !== draft.productionRevision) return { ok: false, findings: [{ code: 'source.stale', message: 'The source production changed.' }] };
    const activeSource = options.runtime.active()?.id === draft.productionId;
    if (activeSource && !input.newId) return { ok: false, findings: [{ code: 'source.active', message: 'The source production is active; choose a new production id.' }] };
    const targetId = input.newId?.trim() || draft.productionId;
    if (!safeSegment(targetId)) return { ok: false, findings: [{ code: 'target.invalid', message: 'The target production id is invalid.' }] };
    const target = join(options.productionsDir, targetId);
    const targetExists = await pathExists(join(target, 'production.json'));
    if (targetExists && targetId !== draft.productionId) return { ok: false, findings: [{ code: 'conflict.exists', message: `Production ${targetId} already exists.` }] };
    if (targetExists && targetId === draft.productionId && !input.confirmReplace) return { ok: false, findings: [{ code: 'conflict.exists', message: 'Replacing the inactive source production requires confirmation.' }] };
    const stagingDir = join(stagingRoot, `rehearsal-${draft.rehearsalId}-${random(6).toString('hex')}`);
    const backup = join(options.productionsDir, '.backups', `${targetId}-${now()}-${random(4).toString('hex')}`);
    let moved = false;
    try {
      const built = await prepareStaging(draft, source, stagingDir, targetId);
      if (!built.ok) return { ok: false, findings: built.findings };
      const preflight = await preflightProduction(built.manifest, stagingDir, {
        exists: async (file) => {
          const candidate = resolveProductionAsset(stagingDir, file);
          return candidate ? pathExists(candidate) : false;
        },
      });
      if (!preflight.ok || !preflight.production) {
        return { ok: false, findings: preflight.findings.map((finding) => ({ code: 'production.invalid', message: `${finding.code}: ${finding.message}` })) };
      }
      if (targetExists) {
        await mkdir(dirname(backup), { recursive: true, mode: 0o700 });
        await rename(target, backup);
        moved = true;
      }
      await writeFile(join(stagingDir, 'production.json'), JSON.stringify(built.manifest, null, 2), { mode: 0o600 });
      await rename(stagingDir, target);
      const at = now();
      draft.status = 'reassembled';
      draft.reassembled = { id: targetId, revision: draft.productionRevision + 1, at, ...(moved ? { backup } : {}) };
      draft.revision += 1;
      draft.updatedAt = at;
      await writeDraft(draft);
      const installedRevision = draft.productionRevision + 1;
      const previewResult: ReassemblePreview = {
        ok: true,
        target: { id: targetId, revision: installedRevision, activeSource, requiresNewId: activeSource, targetExists: true, installedRevision },
        changes: built.changes,
        findings: [],
        narrationFlags: narrationFlagsFor(built.manifest),
        summary: {
          sceneCount: preflight.production.scenes.length,
          visualCount: preflight.production.visuals.length,
          cueCount: preflight.production.cues.length,
          remoteButtonCount: preflight.production.remoteLayout.buttons.length,
        },
      };
      return { ok: true, installed: { id: targetId, revision: installedRevision, directory: target }, ...(moved ? { backup } : {}), preview: previewResult };
    } catch (error) {
      if (moved) await rename(backup, target).catch(() => undefined);
      await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
      return { ok: false, findings: [{ code: 'install.failed', message: `Reassemble failed: ${(error as Error).message}` }] };
    }
  };

  const reset: RehearsalService['reset'] = async (productionId, productionRevision) => {
    const draft = await readDraft(productionId, productionRevision);
    if (!draft) return;
    await rm(assetDir(draft.rehearsalId), { recursive: true, force: true }).catch(() => undefined);
    await rm(fileFor(options.dir, productionId, productionRevision), { force: true }).catch(() => undefined);
  };

  return { start, read, addNote, addCorrection, setStatus, deleteItem, addVisual, addVoiceSuggestion, addAsset, preview, commit, reset, assetPath };
}
