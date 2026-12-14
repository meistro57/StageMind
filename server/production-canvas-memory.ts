import type { LiveCanvasController, LiveSafety } from './live-visual.ts';
import type {
  VisualMemoryCompareResult,
  VisualMemoryDeleteResult,
  VisualMemoryListResult,
  VisualMemoryRestoreResult,
  VisualMemorySaveResult,
  VisualMemoryService,
  VisualMemoryStatus,
} from './visual-memory.ts';

export interface ProductionCanvasMemoryOptions {
  liveCanvas: LiveCanvasController;
  visualMemory: VisualMemoryService;
  safety: () => LiveSafety;
  conversationReferences?: () => Array<{ excerpt: string; role?: string; timestamp?: number }>;
}

export interface ProductionCanvasMemoryView extends VisualMemoryListResult {
  status: VisualMemoryStatus;
  scope: ReturnType<LiveCanvasController['scope']>;
  approvedRevision: number;
  pendingRevision: number | null;
}

export interface ProductionCanvasMemoryController {
  view(search?: string): Promise<ProductionCanvasMemoryView>;
  save(input: { title?: string; tags?: string[] | string; newDrawing?: boolean }): Promise<{
    ok: boolean;
    code?: string;
    error?: string;
    drawingId?: string;
    drawingTitle?: string;
    recordId?: string;
    version?: number;
    unchanged?: boolean;
    message: string;
    state: { approvedRevision: number; pendingRevision: number | null; approvedElementIds: string[]; pendingElementIds: string[] };
  }>;
  restore(input: { recordId?: string; drawingId?: string; version?: number; query?: string }): Promise<{
    ok: boolean;
    code?: string;
    error?: string;
    findings?: Array<{ code: string; message: string }>;
    drawingId?: string;
    drawingTitle?: string;
    recordId?: string;
    version?: number;
    message: string;
    state: { approvedRevision: number; pendingRevision: number | null; approvedElementIds: string[]; pendingElementIds: string[] };
  }>;
  compare(input: { drawingId?: string; recordId?: string }): Promise<{
    ok: boolean;
    code?: string;
    error?: string;
    summary?: string;
    diff?: unknown;
    message: string;
  }>;
  delete(input: { drawingId?: string; recordId?: string }): Promise<{
    ok: boolean;
    code?: string;
    error?: string;
    message: string;
  }>;
}

function elementIds(document: { components?: unknown } | null): string[] {
  if (!document || !Array.isArray(document.components)) return [];
  const component = document.components.find((entry: any) => entry && entry.kind === 'sketch');
  if (!component || !Array.isArray(component.elements)) return [];
  return component.elements.map((element: any) => element.id).filter((id: unknown): id is string => typeof id === 'string');
}

function summaryState(liveCanvas: LiveCanvasController) {
  const director = liveCanvas.directorState();
  return {
    approvedRevision: director.approvedRevision,
    pendingRevision: director.pendingRevision,
    approvedElementIds: elementIds(director.approved),
    pendingElementIds: elementIds(director.pending),
  };
}

function tagsOf(input: string[] | string | undefined): string[] | undefined {
  if (input === undefined) return undefined;
  return typeof input === 'string' ? input.split(/[,;]+/).map((tag) => tag.trim()).filter(Boolean) : input;
}

export function createProductionCanvasMemory(options: ProductionCanvasMemoryOptions): ProductionCanvasMemoryController {
  const { liveCanvas, visualMemory } = options;

  return {
    async view(search = '') {
      const scope = liveCanvas.scope();
      const director = liveCanvas.directorState();
      const [list, status] = await Promise.all([
        visualMemory.list({
          productionId: scope.productionId,
          productionRevision: scope.productionRevision,
          ...(search ? { search } : {}),
        }),
        visualMemory.status(scope),
      ]);
      return {
        ...list,
        status,
        scope: { ...scope },
        approvedRevision: director.approvedRevision,
        pendingRevision: director.pendingRevision,
      };
    },
    async save(input) {
      const scope = liveCanvas.scope();
      const director = liveCanvas.directorState();
      const result: VisualMemorySaveResult = await visualMemory.save({
        scope,
        approvedRevision: director.approvedRevision,
        document: director.approved,
        intent: director.intent,
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(tagsOf(input.tags) !== undefined ? { tags: tagsOf(input.tags) } : {}),
        ...(input.newDrawing !== undefined ? { newDrawing: input.newDrawing } : {}),
        source: 'panel',
        ...(options.conversationReferences ? { conversationReferences: options.conversationReferences() } : {}),
      });
      const resumed = result.ok
        ? `Saved "${result.drawing?.title ?? 'drawing'}" version ${result.version?.version ?? '?'}${result.unchanged ? ' (unchanged)' : ''}.`
        : result.error ?? 'Visual memory save refused.';
      return {
        ok: result.ok,
        ...(result.code ? { code: result.code } : {}),
        ...(result.error ? { error: result.error } : {}),
        ...(result.drawing ? { drawingId: result.drawing.id, drawingTitle: result.drawing.title } : {}),
        ...(result.version ? { recordId: result.version.id, version: result.version.version } : {}),
        ...(result.unchanged ? { unchanged: true } : {}),
        message: resumed,
        state: summaryState(liveCanvas),
      };
    },
    async restore(input) {
      const before = liveCanvas.directorState();
      if (before.pendingRevision !== null) {
        return {
          ok: false,
          code: 'pending.exists',
          error: 'A pending draft already exists; resolve it before restoring a saved drawing into pending preview.',
          message: 'A pending draft already exists; resolve it before restoring a saved drawing into pending preview.',
          state: summaryState(liveCanvas),
        };
      }
      const scope = liveCanvas.scope();
      const resolved: VisualMemoryRestoreResult = await visualMemory.restore({
        productionId: scope.productionId,
        productionRevision: scope.productionRevision,
        ...(input.recordId ? { recordId: input.recordId } : {}),
        ...(input.drawingId ? { drawingId: input.drawingId } : {}),
        ...(input.version !== undefined ? { version: input.version } : {}),
        ...(input.query ? { query: input.query } : {}),
      });
      if (!resolved.ok || !resolved.target) {
        return {
          ok: false,
          ...(resolved.code ? { code: resolved.code } : {}),
          ...(resolved.error ? { error: resolved.error } : {}),
          ...(resolved.findings ? { findings: resolved.findings } : {}),
          message: resolved.error ?? 'Restore refused.',
          state: summaryState(liveCanvas),
        };
      }
      liveCanvas.syncSafety(options.safety());
      const proposed = liveCanvas.proposeRestoredDocument(resolved.target.document, options.safety());
      if (!proposed.ok) {
        const first = proposed.findings?.[0];
        const error = first?.message ?? first?.code ?? 'Restore refused.';
        return {
          ok: false,
          code: first?.code ?? 'restore.refused',
          error,
          ...(proposed.findings ? { findings: proposed.findings } : {}),
          message: error,
          state: summaryState(liveCanvas),
        };
      }
      await visualMemory.setActiveDrawing({
        productionId: scope.productionId,
        productionRevision: scope.productionRevision,
        drawingId: resolved.target.drawingId,
      });
      const after = liveCanvas.directorState();
      const message = `Restored "${resolved.target.drawingTitle}" version ${resolved.target.version} into pending preview r${after.pendingRevision}. Approved r${after.approvedRevision} is unchanged until approval.`;
      return {
        ok: true,
        drawingId: resolved.target.drawingId,
        drawingTitle: resolved.target.drawingTitle,
        recordId: resolved.target.recordId,
        version: resolved.target.version,
        message,
        state: summaryState(liveCanvas),
      };
    },
    async compare(input) {
      const scope = liveCanvas.scope();
      const director = liveCanvas.directorState();
      const result: VisualMemoryCompareResult = await visualMemory.compare({
        productionId: scope.productionId,
        productionRevision: scope.productionRevision,
        currentDocument: director.approved,
        currentApprovedRevision: director.approvedRevision,
        currentIntent: director.intent,
        ...(input.drawingId ? { drawingId: input.drawingId } : {}),
        ...(input.recordId ? { recordId: input.recordId } : {}),
      });
      return {
        ok: result.ok,
        ...(result.code ? { code: result.code } : {}),
        ...(result.error ? { error: result.error } : {}),
        ...(result.summary ? { summary: result.summary } : {}),
        ...(result.diff ? { diff: result.diff } : {}),
        message: result.ok ? `Compare: ${result.summary ?? 'no differences'}.` : result.error ?? 'Compare refused.',
      };
    },
    async delete(input) {
      const scope = liveCanvas.scope();
      let result: VisualMemoryDeleteResult;
      if (input.drawingId && input.recordId) {
        result = await visualMemory.deleteVersion({
          productionId: scope.productionId,
          productionRevision: scope.productionRevision,
          drawingId: input.drawingId,
          recordId: input.recordId,
        });
      } else if (input.drawingId) {
        result = await visualMemory.deleteDrawing({
          productionId: scope.productionId,
          productionRevision: scope.productionRevision,
          drawingId: input.drawingId,
        });
      } else {
        result = { ok: false, code: 'memory.invalid_request', error: 'drawingId is required.' };
      }
      return {
        ok: result.ok,
        ...(result.code ? { code: result.code } : {}),
        ...(result.error ? { error: result.error } : {}),
        message: result.ok ? 'Deleted saved visual memory.' : result.error ?? 'Delete refused.',
      };
    },
  };
}
