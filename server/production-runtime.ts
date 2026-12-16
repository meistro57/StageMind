import { readdir, readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import {
  preflightProduction,
  resolveProductionAsset,
  type Cue,
  type PreflightResult,
  type Production,
  type RemoteButton,
} from './production.ts';
import { canvasStepsFor, type CanvasState } from './canvas.ts';
import type { Deck } from './stage.ts';
import type { Stage } from './stage-http.ts';
import type { Bus } from './events.ts';
import type { VisualDocument } from './visual.ts';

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
  return {
    slides: production.scenes.map((scene) => ({
      title: scene.title,
      body: scene.body,
      ...(scene.notes ? { notes: scene.notes } : {}),
      sceneId: scene.id,
      ...(scene.visual ? { visual: scene.visual } : {}),
    })),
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
    await options.onActivate?.(activeSummaryOf(result.production));
    return { ok: true, summary: activeSummaryOf(result.production), preflight: result };
  };

  const deactivate = () => {
    if (options.stage.state().stopped) return { ok: false, refused: 'emergency stop is latched' };
    options.stage.replaceDeck(options.defaultDeck, { canvas: null });
    activeProduction = null;
    options.bus.publish({ type: 'production', payload: { active: false } });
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
  };
}
