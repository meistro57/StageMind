import { mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import {
  preflightProduction,
  resolveProductionAsset,
  type AudioAsset,
  type Cue,
  type PreflightResult,
  type Production,
  type ProductionAudio,
  type RemoteButton,
} from './production.ts';
import { canvasStepsFor, type CanvasState } from './canvas.ts';
import type { Deck } from './stage.ts';
import type { Stage } from './stage-http.ts';
import type { Bus } from './events.ts';
import type { VisualDocument } from './visual.ts';
import { buildAudioPlan } from './soundstage.ts';

export interface ProductionSummary {
  id: string;
  revision: number;
  title: string;
  sceneCount: number;
  visualCount: number;
  cueCount: number;
}

export interface ActiveProductionSummary extends ProductionSummary {
  scenes: Array<{ id: string; title: string; visual?: string }>;
  cues: Array<{ name: string; action: unknown }>;
  remoteButtonCount: number;
  visuals: string[];
}

export interface RemoteLayoutView {
  active: boolean;
  productionId: string | null;
  revision: number | null;
  title: string | null;
  buttons: RemoteButton[];
}

export type ActivateResult =
  | { ok: true; summary: ActiveProductionSummary; preflight: PreflightResult }
  | { ok: false; refused?: string; findings?: PreflightResult['findings']; preflight?: PreflightResult };

export type SaveAudioResult =
  | { ok: true; id: string; revision: number; production: Production; active: boolean; summary: ActiveProductionSummary }
  | { ok: false; error?: string; findings?: PreflightResult['findings']; conflict?: boolean };

export type ImportAudioResult =
  | { ok: true; id: string; revision: number; asset: AudioAsset; file: string; active: boolean; summary: ActiveProductionSummary }
  | { ok: false; error?: string; findings?: PreflightResult['findings'] };

export interface ProductionRuntime {
  list(): Promise<ProductionSummary[]>;
  preflight(id: string): Promise<PreflightResult>;
  activate(id: string): Promise<ActivateResult>;
  deactivate(): { ok: boolean; refused?: string };
  active(): Production | null;
  activeDir(): string | null;
  summary(): ActiveProductionSummary | null;
  layout(): RemoteLayoutView;
  visual(id: string): VisualDocument | null;
  /** Save a validated audio block, bumping revision; active audio refreshes live. */
  saveAudioConfig?(id: string, audio: ProductionAudio | Record<string, unknown>, expectedRevision?: number): Promise<SaveAudioResult>;
  /** Import one local browser-compatible audio file into the production media library. */
  importAudioAsset?(id: string, filename: string, buffer: Buffer, options?: { label?: string }): Promise<ImportAudioResult>;
}

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export function defaultProductionsDir(): string {
  return resolve(homedir(), '.stagemind', 'productions');
}

function summaryOf(production: Production): ProductionSummary {
  return {
    id: production.id,
    revision: production.revision,
    title: production.title,
    sceneCount: production.scenes.length,
    visualCount: production.visuals.length,
    cueCount: production.cues.length,
  };
}

function activeSummaryOf(production: Production): ActiveProductionSummary {
  return {
    ...summaryOf(production),
    scenes: production.scenes.map((scene) => ({
      id: scene.id,
      title: scene.title,
      ...(scene.visual ? { visual: scene.visual } : {}),
    })),
    cues: production.cues.map((cue: Cue) => ({ name: cue.name, action: cue.action })),
    remoteButtonCount: production.remoteLayout.buttons.length,
    visuals: production.visuals.map((visual) => visual.id),
  };
}

export function deckFromProduction(production: Production): Deck {
  const stepsById = new Map(production.visuals.map((visual) => [visual.id, canvasStepsFor(visual)]));
  return {
    slides: production.scenes.map((scene) => {
      const visualSteps = scene.visual ? stepsById.get(scene.visual) : undefined;
      return {
        title: scene.title,
        body: scene.body,
        ...(scene.notes ? { notes: scene.notes } : {}),
        sceneId: scene.id,
        ...(scene.visual ? { visual: scene.visual } : {}),
        ...(typeof visualSteps === 'number' ? { visualSteps } : {}),
      };
    }),
  };
}

function initialCanvas(production: Production): CanvasState | null {
  const first = production.scenes[0];
  if (!first?.visual) return null;
  const document = production.visuals.find((visual) => visual.id === first.visual);
  if (!document) return null;
  const steps = canvasStepsFor(document);
  return { documentId: document.id, step: steps, steps };
}

export function createProductionRuntime(options: {
  directory?: string;
  stage: Stage;
  bus: Bus;
  defaultDeck: Deck;
  allowCustomCode?: boolean;
  now?: () => number;
  onActivate?: (summary: ActiveProductionSummary | null) => void | Promise<void>;
}): ProductionRuntime {
  const directory = options.directory ?? process.env.PRODUCTIONS_DIR?.trim() ?? defaultProductionsDir();
  const now = options.now ?? Date.now;
  let activeProduction: Production | null = null;

  const manifestPath = (id: string): string | null =>
    ID_PATTERN.test(id) ? join(directory, id, 'production.json') : null;

  const readManifest = async (id: string): Promise<unknown | null> => {
    const path = manifestPath(id);
    if (!path) return null;
    try {
      return JSON.parse(await readFile(path, 'utf8')) as unknown;
    } catch {
      return null;
    }
  };

  const preflight = async (id: string): Promise<PreflightResult> => {
    const payload = await readManifest(id);
    if (payload === null) {
      return {
        ok: false,
        id,
        findings: [{ code: 'manifest.missing', message: `production "${id}" has no readable production.json` }],
      };
    }
    const root = join(directory, id);
    return preflightProduction(
      payload,
      root,
      {
        exists: async (file) => {
          const target = resolveProductionAsset(root, file);
          if (!target) return false;
          try {
            return (await stat(target)).isFile();
          } catch {
            return false;
          }
        },
      },
      { allowCustomCode: options.allowCustomCode === true },
    );
  };

  const list = async (): Promise<ProductionSummary[]> => {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      return [];
    }
    const summaries: ProductionSummary[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !ID_PATTERN.test(entry.name)) continue;
      const result = await preflight(entry.name);
      if (result.ok && result.production) summaries.push(summaryOf(result.production));
    }
    return summaries.sort((a, b) => a.title.localeCompare(b.title));
  };

  const activate = async (id: string): Promise<ActivateResult> => {
    const result = await preflight(id);
    if (!result.ok || !result.production) return { ok: false, findings: result.findings, preflight: result };
    if (options.stage.state().stopped)
      return { ok: false, refused: 'emergency stop is latched', findings: [], preflight: result };
    const replaced = options.stage.replaceDeck(deckFromProduction(result.production), {
      canvas: initialCanvas(result.production),
    });
    if (!replaced.ok) return { ok: false, refused: replaced.refused, findings: [], preflight: result };
    activeProduction = result.production;
    options.bus.publish({
      type: 'production',
      payload: {
        active: true,
        id: result.production.id,
        revision: result.production.revision,
        title: result.production.title,
      },
    });
    const audioPlan = buildAudioPlan(result.production);
    options.bus.publish({ type: 'audio-plan', payload: audioPlan ?? { active: false } });
    await options.onActivate?.(activeSummaryOf(result.production));
    return { ok: true, summary: activeSummaryOf(result.production), preflight: result };
  };

  const deactivate = () => {
    if (options.stage.state().stopped) return { ok: false, refused: 'emergency stop is latched' };
    options.stage.replaceDeck(options.defaultDeck, { canvas: null });
    activeProduction = null;
    options.bus.publish({ type: 'production', payload: { active: false } });
    options.bus.publish({ type: 'audio-plan', payload: { active: false } });
    void options.onActivate?.(null);
    return { ok: true };
  };

  const layout = (): RemoteLayoutView => {
    if (!activeProduction)
      return { active: false, productionId: null, revision: null, title: null, buttons: [] };
    return {
      active: true,
      productionId: activeProduction.id,
      revision: activeProduction.revision,
      title: activeProduction.title,
      buttons: [...activeProduction.remoteLayout.buttons]
        .sort((a, b) => a.order - b.order)
        .map((button) => {
          const action = button.action;
          if (action.verb !== 'canvas-set') return button;
          const found = activeProduction?.visuals.find((entry) => entry.id === action.documentId);
          return found ? { ...button, action: { ...action, steps: canvasStepsFor(found) } } : button;
        }),
    };
  };


  const readManifestRaw = async (id: string): Promise<Record<string, unknown> | null> => {
    const root = join(directory, id);
    if (!ID_PATTERN.test(id)) return null;
    try {
      const parsed = JSON.parse(await readFile(join(root, 'production.json'), 'utf8')) as unknown;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };

  const writeManifestAtomic = async (id: string, manifest: Record<string, unknown>): Promise<void> => {
    const root = join(directory, id);
    const target = join(root, 'production.json');
    const temp = join(root, `.production.${process.pid}.${Date.now()}.tmp`);
    await writeFile(temp, `${JSON.stringify(manifest, null, 2)}
`, { encoding: 'utf8', mode: 0o600 });
    await rename(temp, target);
  };

  const applyUpdatedProduction = (production: Production): void => {
    if (!activeProduction || activeProduction.id !== production.id) return;
    // Audio edits never change scenes or the live deck; keep the stage position
    // and only refresh audio metadata/plan.
    activeProduction = {
      ...activeProduction,
      revision: production.revision,
      ...(production.audio ? { audio: production.audio } : {}),
      media: production.media,
    };
    options.bus.publish({
      type: 'production',
      payload: {
        active: true,
        id: production.id,
        revision: production.revision,
        title: production.title,
      },
    });
    const plan = buildAudioPlan(activeProduction);
    if (plan) options.bus.publish({ type: 'audio-plan', payload: plan });
  };

  const validateAndStore = async (
    id: string,
    nextManifest: Record<string, unknown>,
  ): Promise<{ ok: true; production: Production; revision: number } | { ok: false; findings?: PreflightResult['findings']; error?: string }> => {
    const root = join(directory, id);
    const checked = await preflightProduction(nextManifest, root, {
      exists: async (file) => {
        const target = resolveProductionAsset(root, file);
        if (!target) return false;
        try {
          return (await stat(target)).isFile();
        } catch {
          return false;
        }
      },
    });
    if (!checked.ok || !checked.production) return { ok: false, findings: checked.findings };
    await writeManifestAtomic(id, nextManifest);
    applyUpdatedProduction(checked.production);
    return { ok: true, production: checked.production, revision: checked.production.revision };
  };

  const saveAudioConfig = async (
    id: string,
    audio: ProductionAudio | Record<string, unknown>,
    expectedRevision?: number,
  ): Promise<SaveAudioResult> => {
    if (!ID_PATTERN.test(id)) return { ok: false, error: 'Invalid production id.' };
    if (!audio || typeof audio !== 'object' || Array.isArray(audio)) return { ok: false, error: 'audio must be an object.' };
    const manifest = await readManifestRaw(id);
    if (!manifest) return { ok: false, error: 'Production manifest is missing or unreadable.' };
    const currentRevision = typeof manifest.revision === 'number' && Number.isInteger(manifest.revision) ? manifest.revision : 0;
    if (expectedRevision !== undefined && Number.isInteger(expectedRevision) && expectedRevision !== currentRevision) {
      return { ok: false, conflict: true, error: `Production revision changed (expected ${expectedRevision}, found ${currentRevision}). Reload before saving.` };
    }
    const nextRevision = currentRevision + 1;
    // Preserve media and add any audio asset files the payload references.
    const existingMedia = Array.isArray(manifest.media) ? manifest.media.filter((entry): entry is string => typeof entry === 'string') : [];
    const audioAssets = Array.isArray((audio as { assets?: unknown }).assets) ? ((audio as { assets: unknown[] }).assets) : [];
    const audioFiles = audioAssets
      .map((entry) => (entry && typeof entry === 'object' ? (entry as { file?: unknown }).file : null))
      .filter((file): file is string => typeof file === 'string' && file.length > 0);
    const nextManifest: Record<string, unknown> = {
      ...manifest,
      revision: nextRevision,
      audio,
      media: [...new Set([...existingMedia, ...audioFiles])],
    };
    const stored = await validateAndStore(id, nextManifest);
    if (!stored.ok) return stored;
    return {
      ok: true,
      id,
      revision: stored.revision,
      production: stored.production,
      active: activeProduction?.id === id,
      summary: activeSummaryOf(stored.production),
    };
  };

  const AUDIO_IMPORT_EXTENSIONS = new Set(['.wav', '.mp3', '.m4a', '.ogg', '.opus', '.aac', '.flac']);

  const importAudioAsset = async (
    id: string,
    filename: string,
    buffer: Buffer,
    importOptions: { label?: string } = {},
  ): Promise<ImportAudioResult> => {
    if (!ID_PATTERN.test(id)) return { ok: false, error: 'Invalid production id.' };
    if (!buffer || buffer.length === 0) return { ok: false, error: 'The audio upload is empty.' };
    if (buffer.length > 32 * 1024 * 1024) return { ok: false, error: 'The audio upload exceeds the 32 MiB limit.' };
    const manifest = await readManifestRaw(id);
    if (!manifest) return { ok: false, error: 'Production manifest is missing or unreadable.' };
    const safeBase = basename(String(filename || 'audio.wav')).replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^[.-]+/, '') || 'audio.wav';
    const ext = extname(safeBase).toLowerCase();
    if (!AUDIO_IMPORT_EXTENSIONS.has(ext)) {
      return { ok: false, error: `Unsupported audio file type "${ext || '(none)'}". Use WAV, MP3, M4A, OGG, OPUS, AAC or FLAC.` };
    }
    const stem = safeBase.slice(0, safeBase.length - ext.length).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'audio';
    const root = join(directory, id);
    await mkdir(join(root, 'media', 'audio'), { recursive: true });
    let file = `media/audio/${safeBase}`;
    let counter = 2;
    while (true) {
      const target = resolveProductionAsset(root, file);
      if (!target) return { ok: false, error: 'Audio file path escapes the production directory.' };
      try {
        await stat(target);
        const nextName = `${safeBase.slice(0, safeBase.length - ext.length)}-${counter}${ext}`;
        file = `media/audio/${nextName}`;
        counter += 1;
        if (counter > 999) return { ok: false, error: 'Could not find a free media filename.' };
      } catch {
        break;
      }
    }
    const target = resolveProductionAsset(root, file);
    if (!target) return { ok: false, error: 'Audio file path escapes the production directory.' };
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, buffer, { mode: 0o600 });

    const rawAudio = manifest.audio && typeof manifest.audio === 'object' && !Array.isArray(manifest.audio)
      ? JSON.parse(JSON.stringify(manifest.audio)) as Record<string, unknown>
      : {};
    if (!Array.isArray(rawAudio.assets)) rawAudio.assets = [];
    const existingAssets = rawAudio.assets as Array<Record<string, unknown>>;
    const existingIds = new Set(existingAssets.map((entry) => (entry && typeof entry.id === 'string' ? entry.id : '')));
    let assetId = stem.slice(0, 56) || 'audio';
    let suffix = 2;
    while (existingIds.has(assetId)) {
      assetId = `${stem.slice(0, 52)}-${suffix}`;
      suffix += 1;
      if (suffix > 999) break;
    }
    const asset: AudioAsset = {
      id: assetId,
      file,
      label: typeof importOptions.label === 'string' && importOptions.label.trim() ? importOptions.label.trim().slice(0, 80) : safeBase.slice(0, 80),
      kind: stem.includes('sfx') || stem.includes('effect') ? 'sfx' : 'music',
      loop: true,
      volume: 0.7,
      license: 'Locally imported by the operator',
    };
    existingAssets.push(asset as unknown as Record<string, unknown>);
    rawAudio.assets = existingAssets;
    const existingMedia = Array.isArray(manifest.media) ? manifest.media.filter((entry): entry is string => typeof entry === 'string') : [];
    const nextRevision = (typeof manifest.revision === 'number' && Number.isInteger(manifest.revision) ? manifest.revision : 0) + 1;
    const nextManifest: Record<string, unknown> = {
      ...manifest,
      revision: nextRevision,
      audio: rawAudio,
      media: [...new Set([...existingMedia, file])],
    };
    const stored = await validateAndStore(id, nextManifest);
    if (!stored.ok) {
      // Best effort rollback of the newly written orphan file.
      try { await import('node:fs/promises').then((fs) => fs.rm(target, { force: true })); } catch { /* ignore */ }
      return stored;
    }
    return {
      ok: true,
      id,
      revision: stored.revision,
      asset,
      file,
      active: activeProduction?.id === id,
      summary: activeSummaryOf(stored.production),
    };
  };

  return {
    list,
    preflight,
    activate,
    deactivate,
    active: () => activeProduction,
    activeDir: () => (activeProduction ? join(directory, activeProduction.id) : null),
    summary: () => (activeProduction ? activeSummaryOf(activeProduction) : null),
    layout,
    visual: (id) => activeProduction?.visuals.find((visual) => visual.id === id) ?? null,
    saveAudioConfig,
    importAudioAsset,
  };
}
