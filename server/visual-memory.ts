import { createHash, randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { inspectDrawing, type InspectedElement } from './drawing-inspection.ts';
import { LIVE_VISUAL_ID, type LiveScope } from './live-visual.ts';
import { validateVisual, type SketchElement, type VisualDocument, type VisualFinding } from './visual.ts';

export const VISUAL_MEMORY_SCHEMA_VERSION = 1;
export const MAX_MEMORY_DRAWINGS = 200;
export const MAX_MEMORY_VERSIONS = 50;
export const MAX_MEMORY_TITLE_CHARS = 120;
export const MAX_MEMORY_TAGS = 12;
export const MAX_MEMORY_TAG_CHARS = 40;
export const MAX_MEMORY_INTENT_CHARS = 500;
export const MAX_MEMORY_DESCRIPTION_CHARS = 800;
export const MAX_MEMORY_RELATIONSHIPS = 100;
export const MAX_MEMORY_CONVERSATION_REFS = 8;
export const MAX_MEMORY_CORRECTIONS = 20;

export interface VisualMemoryElementIdentity {
  id: string;
  kind: InspectedElement['kind'];
  parentId?: string;
  text?: string;
  bounds?: { x: number; y: number; w: number; h: number };
}

export interface VisualMemoryRelationship {
  from: string;
  to: string;
  kind: 'contains' | 'connects';
}

export interface VisualMemoryConversationReference {
  messageId?: string;
  role?: string;
  excerpt: string;
  timestamp?: number;
  turnId?: string;
  requestId?: string;
}

export interface VisualMemoryCorrectionEntry {
  timestamp?: number;
  action: string;
  ok: boolean;
  summary: string;
  approvedRevision?: number | null;
  pendingRevision?: number | null;
}

export interface VisualMemoryVersion {
  id: string;
  version: number;
  capturedAt: number;
  approvedRevision: number;
  activationEpoch: number;
  sessionGeneration: number;
  source: 'panel' | 'chat' | 'restore';
  document: VisualDocument;
  documentHash: string;
  elementIdentities: VisualMemoryElementIdentity[];
  visualIntent: string;
  semanticDescription: string;
  relationships: VisualMemoryRelationship[];
  conversationReferences: VisualMemoryConversationReference[];
  correctionHistory: VisualMemoryCorrectionEntry[];
  parentVersionId: string | null;
}

export interface VisualMemoryDrawing {
  id: string;
  title: string;
  tags: string[];
  productionId: string;
  productionRevision: number;
  createdAt: number;
  updatedAt: number;
  versions: VisualMemoryVersion[];
}

export interface VisualMemoryFile {
  schemaVersion: typeof VISUAL_MEMORY_SCHEMA_VERSION;
  productionId: string;
  activeByScope: Record<string, string>;
  drawings: VisualMemoryDrawing[];
}

export interface VisualMemoryVersionSummary {
  recordId: string;
  version: number;
  capturedAt: number;
  approvedRevision: number;
  semanticDescription: string;
  elementCount: number;
  source: VisualMemoryVersion['source'];
}

export interface VisualMemoryDrawingSummary {
  drawingId: string;
  title: string;
  tags: string[];
  productionId: string;
  productionRevision: number;
  createdAt: number;
  updatedAt: number;
  active: boolean;
  versionCount: number;
  latest: VisualMemoryVersionSummary & { document: VisualDocument };
  versions: VisualMemoryVersionSummary[];
}

export interface VisualMemoryListResult {
  enabled: boolean;
  activeDrawingId: string | null;
  drawings: VisualMemoryDrawingSummary[];
  problems: string[];
}

export interface VisualMemoryStatus {
  enabled: boolean;
  productionId: string;
  productionRevision: number;
  activeDrawingId: string | null;
  drawingCount: number;
  versionCount: number;
  problems: string[];
  message: string;
}

export interface VisualMemoryCaptureInput {
  scope: LiveScope;
  approvedRevision: number;
  document: VisualDocument | null;
  intent?: string;
  title?: string;
  tags?: string[];
  newDrawing?: boolean;
  drawingId?: string;
  source?: VisualMemoryVersion['source'];
  semanticDescription?: string;
  conversationReferences?: VisualMemoryConversationReference[];
  correctionHistory?: VisualMemoryCorrectionEntry[];
}

export interface VisualMemorySaveResult {
  ok: boolean;
  code?: string;
  error?: string;
  findings?: Array<{ code: string; message: string }>;
  drawing?: VisualMemoryDrawing;
  version?: VisualMemoryVersion;
  unchanged?: boolean;
}

export interface VisualMemoryRestoreTarget {
  drawingId: string;
  drawingTitle: string;
  tags: string[];
  recordId: string;
  version: number;
  capturedAt: number;
  approvedRevision: number;
  document: VisualDocument;
  semanticDescription: string;
  visualIntent: string;
}

export interface VisualMemoryRestoreResult {
  ok: boolean;
  code?: string;
  error?: string;
  findings?: Array<{ code: string; message: string }>;
  target?: VisualMemoryRestoreTarget;
}

export interface VisualMemoryCompareResult {
  ok: boolean;
  code?: string;
  error?: string;
  summary?: string;
  diff?: VisualMemoryDiff;
  previous?: { recordId: string; version: number; capturedAt: number; documentHash: string };
  current?: { recordId?: string; version?: number; approvedRevision: number; documentHash: string };
}

export interface VisualMemoryDiff {
  added: string[];
  removed: string[];
  changed: Array<{ id: string; fields: string[] }>;
  unchangedCount: number;
  elementCountBefore: number;
  elementCountAfter: number;
  intentChanged: boolean;
  summary: string;
}

export interface VisualMemoryDeleteResult {
  ok: boolean;
  code?: string;
  error?: string;
  deleted?: boolean;
  removedVersions?: number;
}

export interface VisualMemoryStoreRead {
  file: VisualMemoryFile;
  problem?: string;
}

export interface VisualMemoryStore {
  read(productionId: string): Promise<VisualMemoryStoreRead>;
  write(file: VisualMemoryFile): Promise<void>;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function hashText(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function hashDocument(document: VisualDocument): string {
  return hashText(JSON.stringify(document));
}

function safeIdPart(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 80);
}

function memoryFileFor(dir: string, productionId: string): string {
  const digest = createHash('sha256').update(productionId, 'utf8').digest('hex').slice(0, 16);
  return resolve(dir, `${safeIdPart(productionId)}-${digest}.json`);
}

function emptyFile(productionId: string): VisualMemoryFile {
  return {
    schemaVersion: VISUAL_MEMORY_SCHEMA_VERSION,
    productionId,
    activeByScope: {},
    drawings: [],
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseStoredFile(raw: unknown, productionId: string): VisualMemoryFile | null {
  if (!isRecord(raw)) return null;
  if (raw.schemaVersion !== VISUAL_MEMORY_SCHEMA_VERSION) return null;
  if (typeof raw.productionId !== 'string' || raw.productionId !== productionId) return null;
  if (!Array.isArray(raw.drawings)) return null;
  const activeByScope: Record<string, string> = {};
  if (isRecord(raw.activeByScope)) {
    for (const [key, value] of Object.entries(raw.activeByScope)) {
      if (typeof value === 'string' && value) activeByScope[key] = value;
    }
  }
  const drawings: VisualMemoryDrawing[] = [];
  for (const rawDrawing of raw.drawings.slice(0, MAX_MEMORY_DRAWINGS * 2)) {
    if (!isRecord(rawDrawing)) continue;
    if (typeof rawDrawing.id !== 'string' || !rawDrawing.id) continue;
    if (typeof rawDrawing.productionId !== 'string' || rawDrawing.productionId !== productionId) continue;
    if (!Number.isInteger(rawDrawing.productionRevision) || (rawDrawing.productionRevision as number) < 0) continue;
    if (!Array.isArray(rawDrawing.versions)) continue;
    const versions: VisualMemoryVersion[] = [];
    for (const rawVersion of rawDrawing.versions.slice(0, MAX_MEMORY_VERSIONS * 2)) {
      if (!isRecord(rawVersion)) continue;
      if (typeof rawVersion.id !== 'string' || !rawVersion.id) continue;
      if (!Number.isInteger(rawVersion.version) || (rawVersion.version as number) < 1) continue;
      if (!isRecord(rawVersion.document)) continue;
      versions.push(rawVersion as unknown as VisualMemoryVersion);
    }
    drawings.push({
      id: rawDrawing.id,
      title: typeof rawDrawing.title === 'string' ? rawDrawing.title : 'Untitled drawing',
      tags: Array.isArray(rawDrawing.tags) ? rawDrawing.tags.filter((tag): tag is string => typeof tag === 'string').slice(0, MAX_MEMORY_TAGS) : [],
      productionId: rawDrawing.productionId as string,
      productionRevision: rawDrawing.productionRevision as number,
      createdAt: typeof rawDrawing.createdAt === 'number' ? rawDrawing.createdAt : 0,
      updatedAt: typeof rawDrawing.updatedAt === 'number' ? rawDrawing.updatedAt : 0,
      versions,
    });
  }
  return { schemaVersion: VISUAL_MEMORY_SCHEMA_VERSION, productionId, activeByScope, drawings };
}

export function createMemoryVisualMemoryStore(): VisualMemoryStore {
  const files = new Map<string, VisualMemoryFile>();
  return {
    async read(productionId) {
      const existing = files.get(productionId);
      return { file: existing ? clone(existing) : emptyFile(productionId) };
    },
    async write(file) {
      files.set(file.productionId, clone(file));
    },
  };
}

export function createFileVisualMemoryStore(options: { dir: string; now?: () => number }): VisualMemoryStore {
  const now = options.now ?? Date.now;
  let dirReady: Promise<void> | null = null;
  const ensureDir = (): Promise<void> => {
    dirReady ??= mkdir(options.dir, { recursive: true, mode: 0o700 }).then(() => undefined);
    return dirReady;
  };

  return {
    async read(productionId) {
      await ensureDir();
      const file = memoryFileFor(options.dir, productionId);
      let text: string;
      try {
        text = await readFile(file, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { file: emptyFile(productionId) };
        return {
          file: emptyFile(productionId),
          problem: `Visual memory could not read storage: ${(error as Error).message}`,
        };
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(text) as unknown;
      } catch {
        const quarantine = `${file}.corrupt-${now()}`;
        try {
          await rename(file, quarantine);
        } catch {
          // Quarantine is best effort; the corrupt file is still ignored.
        }
        return {
          file: emptyFile(productionId),
          problem: `Visual memory storage was corrupt and was quarantined as ${quarantine.split('/').pop()}.`,
        };
      }
      const validated = parseStoredFile(parsed, productionId);
      if (!validated) {
        const quarantine = `${file}.corrupt-${now()}`;
        try {
          await rename(file, quarantine);
        } catch {
          // Quarantine is best effort; the invalid file is still ignored.
        }
        return {
          file: emptyFile(productionId),
          problem: `Visual memory storage did not match the current schema and was quarantined as ${quarantine.split('/').pop()}.`,
        };
      }
      return { file: validated };
    },
    async write(file) {
      await ensureDir();
      const target = memoryFileFor(options.dir, file.productionId);
      const temp = `${target}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
      const payload = `${JSON.stringify(file, null, 2)}\n`;
      await writeFile(temp, payload, { encoding: 'utf8', mode: 0o600 });
      try {
        await chmod(temp, 0o600);
      } catch {
        // Mode is already set on creation where supported.
      }
      await rename(temp, target);
    },
  };
}

function clampText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export function normaliseTags(input: unknown): string[] {
  const raw = Array.isArray(input)
    ? input.map((entry) => (typeof entry === 'string' ? entry : ''))
    : typeof input === 'string'
      ? input.split(/[,;]+/)
      : [];
  const tags: string[] = [];
  for (const entry of raw) {
    const tag = entry.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, MAX_MEMORY_TAG_CHARS);
    if (!tag || tags.includes(tag)) continue;
    tags.push(tag);
    if (tags.length >= MAX_MEMORY_TAGS) break;
  }
  return tags;
}

export function tagsFromTitle(title: string): string[] {
  const stop = new Set(['this', 'that', 'the', 'and', 'with', 'from', 'into', 'for', 'drawing', 'diagram', 'version', 'remember', 'earlier', 'previous']);
  return normaliseTags(title.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length >= 3 && !stop.has(word)));
}

function extractBox(element: SketchElement): { x: number; y: number; w: number; h: number } | undefined {
  switch (element.kind) {
    case 'rect': return { x: element.x, y: element.y, w: element.w, h: element.h };
    case 'circle': return { x: element.cx - element.r, y: element.cy - element.r, w: element.r * 2, h: element.r * 2 };
    case 'ellipse': return { x: element.cx - element.rx, y: element.cy - element.ry, w: element.rx * 2, h: element.ry * 2 };
    case 'text': {
      const size = typeof element.size === 'number' ? element.size : 16;
      const width = Math.min(600, Math.max(size, element.text.length * size * 0.55));
      return { x: element.x, y: element.y - size, w: width, h: size * 1.25 };
    }
    default: return undefined;
  }
}

function pathEndpoints(d: string): [{ x: number; y: number }, { x: number; y: number }] | null {
  const numbers = d.match(/-?\d+(?:\.\d+)?/g);
  if (!numbers || numbers.length < 4) return null;
  const pairs: Array<{ x: number; y: number }> = [];
  for (let index = 0; index + 1 < numbers.length; index += 2) {
    pairs.push({ x: Number(numbers[index]), y: Number(numbers[index + 1]) });
  }
  if (pairs.length < 2) return null;
  return [pairs[0]!, pairs[pairs.length - 1]!];
}

function connectorEndpoints(element: SketchElement): [{ x: number; y: number }, { x: number; y: number }] | null {
  if (element.kind === 'line') {
    return [{ x: element.x1, y: element.y1 }, { x: element.x2, y: element.y2 }];
  }
  if (element.kind === 'polyline' && element.points.length >= 2) {
    return [element.points[0]!, element.points[element.points.length - 1]!];
  }
  if (element.kind === 'path') return pathEndpoints(element.d);
  return null;
}

function distanceToBox(point: { x: number; y: number }, box: { x: number; y: number; w: number; h: number }): number {
  const dx = point.x < box.x ? box.x - point.x : point.x > box.x + box.w ? point.x - (box.x + box.w) : 0;
  const dy = point.y < box.y ? box.y - point.y : point.y > box.y + box.h ? point.y - (box.y + box.h) : 0;
  return Math.hypot(dx, dy);
}

export function deriveRelationships(document: VisualDocument | null): VisualMemoryRelationship[] {
  if (!document) return [];
  const component = document.components.find((entry) => entry.kind === 'sketch');
  if (!component || component.kind !== 'sketch') return [];
  const flat: Array<{ element: SketchElement; parentId?: string }> = [];
  const boxes: Array<{ id: string; box: { x: number; y: number; w: number; h: number }; order: number }> = [];
  const connectors: Array<{ element: SketchElement; order: number }> = [];
  const walk = (elements: SketchElement[], parentId?: string): void => {
    for (const element of elements) {
      const order = flat.length;
      flat.push({ element, ...(parentId ? { parentId } : {}) });
      if (element.kind === 'group') {
        walk(element.children, element.id);
        continue;
      }
      if (connectorEndpoints(element)) {
        connectors.push({ element, order });
        continue;
      }
      const box = extractBox(element);
      if (box && element.kind !== 'text') boxes.push({ id: element.id, box, order });
    }
  };
  walk(component.elements);

  const relationships: VisualMemoryRelationship[] = [];
  const seen = new Set<string>();
  const push = (from: string, to: string, kind: VisualMemoryRelationship['kind']): void => {
    if (!from || !to || from === to || relationships.length >= MAX_MEMORY_RELATIONSHIPS) return;
    const key = `${kind}:${from}->${to}`;
    if (seen.has(key)) return;
    seen.add(key);
    relationships.push({ from, to, kind });
  };
  for (const entry of flat) {
    if (entry.parentId) push(entry.parentId, entry.element.id, 'contains');
  }
  for (const connector of connectors) {
    const endpoints = connectorEndpoints(connector.element);
    if (!endpoints) continue;
    const ranked = (point: { x: number; y: number }) =>
      boxes
        .filter((candidate) => candidate.order !== connector.order)
        .map((candidate) => ({ id: candidate.id, distance: distanceToBox(point, candidate.box) }))
        .sort((left, right) => left.distance - right.distance || left.id.localeCompare(right.id));
    const start = ranked(endpoints[0])[0];
    const end = ranked(endpoints[1])[0];
    if (!start || !end) continue;
    if (start.distance <= 180 && end.distance <= 180) push(start.id, end.id, 'connects');
  }
  return relationships;
}

export function describeDrawing(document: VisualDocument | null, intent = ''): string {
  if (!document) return 'No approved drawing.';
  const inspection = inspectDrawing(document);
  const counts = new Map<string, number>();
  for (const element of inspection.elements) counts.set(element.kind, (counts.get(element.kind) ?? 0) + 1);
  const shapeParts = [...counts.entries()].map(([kind, count]) => `${count} ${kind}`);
  const labels = inspection.elements
    .filter((element) => typeof element.text === 'string' && element.text.trim())
    .map((element) => `"${element.text!.slice(0, 60)}"`)
    .slice(0, 12);
  const relationships = deriveRelationships(document);
  const parts = [
    `${inspection.elementCount} element(s): ${shapeParts.join(', ') || 'none'}`,
    labels.length > 0 ? `labels ${labels.join(', ')}` : '',
    relationships.length > 0 ? `${relationships.length} relationship(s)` : '',
    intent.trim() ? `intent: ${intent.trim()}` : '',
  ].filter(Boolean);
  return parts.join('; ').slice(0, MAX_MEMORY_DESCRIPTION_CHARS);
}

function elementIdentityList(document: VisualDocument | null): VisualMemoryElementIdentity[] {
  if (!document) return [];
  return inspectDrawing(document).elements.slice(0, 80).map((element) => ({
    id: element.id,
    kind: element.kind,
    ...(element.parentId ? { parentId: element.parentId } : {}),
    ...(element.text !== undefined ? { text: element.text } : {}),
    ...(element.bounds ? { bounds: { ...element.bounds } } : {}),
  }));
}

function elementMap(document: VisualDocument | null): Map<string, InspectedElement> {
  const map = new Map<string, InspectedElement>();
  if (!document) return map;
  for (const element of inspectDrawing(document).elements) map.set(element.id, element);
  return map;
}

function changedFields(previous: InspectedElement, current: InspectedElement): string[] {
  const keys = new Set([...Object.keys(previous), ...Object.keys(current)]);
  const fields: string[] = [];
  for (const key of [...keys].sort()) {
    if (JSON.stringify((previous as unknown as Record<string, unknown>)[key]) !== JSON.stringify((current as unknown as Record<string, unknown>)[key])) {
      fields.push(key);
    }
  }
  return fields;
}

export function compareVisualDocuments(
  previous: VisualDocument | null,
  current: VisualDocument | null,
  options: { previousIntent?: string; currentIntent?: string } = {},
): VisualMemoryDiff {
  const before = elementMap(previous);
  const after = elementMap(current);
  const added = [...after.keys()].filter((id) => !before.has(id)).sort();
  const removed = [...before.keys()].filter((id) => !after.has(id)).sort();
  const changed: Array<{ id: string; fields: string[] }> = [];
  let unchangedCount = 0;
  for (const id of [...before.keys()].filter((key) => after.has(key)).sort()) {
    const fields = changedFields(before.get(id)!, after.get(id)!);
    if (fields.length > 0) changed.push({ id, fields });
    else unchangedCount += 1;
  }
  const intentChanged = (options.previousIntent ?? '').trim() !== (options.currentIntent ?? '').trim();
  const parts: string[] = [];
  if (added.length > 0) parts.push(`added ${added.join(', ')}`);
  if (removed.length > 0) parts.push(`removed ${removed.join(', ')}`);
  if (changed.length > 0) parts.push(`changed ${changed.map((entry) => `${entry.id} (${entry.fields.join(', ')})`).join('; ')}`);
  if (intentChanged) parts.push('intent changed');
  if (parts.length === 0) parts.push('no element differences');
  return {
    added,
    removed,
    changed,
    unchangedCount,
    elementCountBefore: before.size,
    elementCountAfter: after.size,
    intentChanged,
    summary: parts.join('; ').slice(0, MAX_MEMORY_DESCRIPTION_CHARS),
  };
}

export function validateMemoryDocument(document: unknown): { ok: true; document: VisualDocument } | { ok: false; findings: Array<{ code: string; message: string }> } {
  const validation = validateVisual(document);
  if (!validation.ok) {
    return {
      ok: false,
      findings: validation.findings.map((finding): { code: string; message: string } => ({ code: finding.code, message: finding.message })),
    };
  }
  if (validation.document.id !== LIVE_VISUAL_ID) {
    return {
      ok: false,
      findings: [{ code: 'memory.document_id', message: `Restored snapshots must use the live sketch document id "${LIVE_VISUAL_ID}".` }],
    };
  }
  return { ok: true, document: clone(validation.document) };
}

function scopeKeyFor(productionId: string, productionRevision: number): string {
  return `${productionId}#${productionRevision}`;
}

function normaliseSearch(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase().slice(0, 120) : '';
}

function versionSummary(version: VisualMemoryVersion): VisualMemoryVersionSummary {
  return {
    recordId: version.id,
    version: version.version,
    capturedAt: version.capturedAt,
    approvedRevision: version.approvedRevision,
    semanticDescription: version.semanticDescription,
    elementCount: version.elementIdentities.length,
    source: version.source,
  };
}

function matchesSearch(drawing: VisualMemoryDrawing, version: VisualMemoryVersion, query: string): boolean {
  if (!query) return true;
  const haystack = [
    drawing.title,
    drawing.tags.join(' '),
    version.semanticDescription,
    version.visualIntent,
    version.elementIdentities.map((entry) => `${entry.id} ${entry.kind} ${entry.text ?? ''}`).join(' '),
    version.relationships.map((entry) => `${entry.from} ${entry.to} ${entry.kind}`).join(' '),
    version.conversationReferences.map((entry) => entry.excerpt).join(' '),
    version.correctionHistory.map((entry) => `${entry.action} ${entry.summary}`).join(' '),
  ].join(' ').toLowerCase();
  return query.split(/\s+/).filter(Boolean).every((token) => haystack.includes(token));
}

function createLocks() {
  const tails = new Map<string, Promise<unknown>>();
  return async function withLock<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const previous = tails.get(key) ?? Promise.resolve();
    let release: () => void = () => undefined;
    const current = new Promise<void>((resolveCurrent) => {
      release = resolveCurrent;
    });
    const entry = previous.then(() => current);
    tails.set(key, entry);
    await previous.catch(() => undefined);
    try {
      return await operation();
    } finally {
      release();
      if (tails.get(key) === entry) tails.delete(key);
    }
  };
}

export interface VisualMemoryServiceOptions {
  enabled: boolean;
  store: VisualMemoryStore;
  now?: () => number;
  random?: () => string;
}

export interface VisualMemoryService {
  readonly enabled: boolean;
  status(scope: Pick<LiveScope, 'productionId' | 'productionRevision'>): Promise<VisualMemoryStatus>;
  list(input: { productionId: string; productionRevision: number; search?: string }): Promise<VisualMemoryListResult>;
  save(input: VisualMemoryCaptureInput): Promise<VisualMemorySaveResult>;
  updateMetadata(input: { productionId: string; productionRevision: number; drawingId: string; title?: string; tags?: string[] }): Promise<VisualMemorySaveResult>;
  setActiveDrawing(input: { productionId: string; productionRevision: number; drawingId: string | null }): Promise<{ ok: boolean }>;
  restore(input: { productionId: string; productionRevision: number; recordId?: string; drawingId?: string; version?: number; query?: string }): Promise<VisualMemoryRestoreResult>;
  compare(input: { productionId: string; productionRevision: number; currentDocument: VisualDocument | null; currentApprovedRevision: number; currentIntent?: string; drawingId?: string; recordId?: string }): Promise<VisualMemoryCompareResult>;
  deleteDrawing(input: { productionId: string; productionRevision: number; drawingId: string }): Promise<VisualMemoryDeleteResult>;
  deleteVersion(input: { productionId: string; productionRevision: number; drawingId: string; recordId: string }): Promise<VisualMemoryDeleteResult>;
}

export function visualMemoryEnabledFromEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = (env.VISUAL_MEMORY_ENABLED ?? '').trim().toLowerCase();
  return value === '1' || value === 'true' || value === 'yes';
}

export function visualMemoryDirFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  const configured = (env.VISUAL_MEMORY_DIR ?? '').trim();
  return configured || '.stagemind/visual-memory';
}

export function createVisualMemoryService(options: VisualMemoryServiceOptions): VisualMemoryService {
  const store = options.store;
  const now = options.now ?? Date.now;
  const random = options.random ?? (() => randomBytes(5).toString('hex'));
  const withLock = createLocks();
  const disabledMessage = 'Visual memory is disabled. Set VISUAL_MEMORY_ENABLED=1 to opt in to local visual history.';

  function newId(prefix: string): string {
    return `${prefix}-${random()}`;
  }

  function drawingsInScope(file: VisualMemoryFile, productionId: string, productionRevision: number): VisualMemoryDrawing[] {
    return file.drawings.filter((drawing) => drawing.productionId === productionId && drawing.productionRevision === productionRevision);
  }

  function validVersions(drawing: VisualMemoryDrawing): VisualMemoryVersion[] {
    return drawing.versions
      .filter((version) => validateMemoryDocument(version.document).ok)
      .sort((left, right) => left.version - right.version);
  }

  function findVersion(file: VisualMemoryFile, productionId: string, productionRevision: number, recordId: string): { drawing: VisualMemoryDrawing; version: VisualMemoryVersion; scopeStale: boolean } | null {
    for (const drawing of file.drawings) {
      for (const version of drawing.versions) {
        if (version.id !== recordId) continue;
        const scopeStale = drawing.productionId !== productionId || drawing.productionRevision !== productionRevision;
        return { drawing, version, scopeStale };
      }
    }
    return null;
  }

  return {
    enabled: options.enabled,
    async status(scope) {
      if (!options.enabled) {
        return {
          enabled: false,
          productionId: scope.productionId,
          productionRevision: scope.productionRevision,
          activeDrawingId: null,
          drawingCount: 0,
          versionCount: 0,
          problems: [],
          message: disabledMessage,
        };
      }
      const read = await store.read(scope.productionId);
      const scoped = drawingsInScope(read.file, scope.productionId, scope.productionRevision);
      const validDrawingCount = scoped.filter((drawing) => validVersions(drawing).length > 0).length;
      const versionCount = scoped.reduce((total, drawing) => total + validVersions(drawing).length, 0);
      const activeDrawingId = read.file.activeByScope[scopeKeyFor(scope.productionId, scope.productionRevision)] ?? null;
      return {
        enabled: true,
        productionId: scope.productionId,
        productionRevision: scope.productionRevision,
        activeDrawingId: activeDrawingId && scoped.some((drawing) => drawing.id === activeDrawingId) ? activeDrawingId : null,
        drawingCount: validDrawingCount,
        versionCount,
        problems: read.problem ? [read.problem] : [],
        message: `Local visual memory is enabled (${validDrawingCount} drawing(s), ${versionCount} version(s)).`,
      };
    },
    async list(input) {
      if (!options.enabled) {
        return { enabled: false, activeDrawingId: null, drawings: [], problems: [disabledMessage] };
      }
      const read = await store.read(input.productionId);
      const query = normaliseSearch(input.search);
      const scopeKey = scopeKeyFor(input.productionId, input.productionRevision);
      const activeId = read.file.activeByScope[scopeKey] ?? null;
      const drawings: VisualMemoryDrawingSummary[] = [];
      for (const drawing of drawingsInScope(read.file, input.productionId, input.productionRevision)) {
        const versions = validVersions(drawing);
        if (versions.length === 0) continue;
        const matchingVersions = versions.filter((version) => matchesSearch(drawing, version, query));
        if (query && matchingVersions.length === 0) continue;
        const latest = versions[versions.length - 1]!;
        drawings.push({
          drawingId: drawing.id,
          title: drawing.title,
          tags: [...drawing.tags],
          productionId: drawing.productionId,
          productionRevision: drawing.productionRevision,
          createdAt: drawing.createdAt,
          updatedAt: drawing.updatedAt,
          active: drawing.id === activeId,
          versionCount: versions.length,
          latest: { ...versionSummary(latest), document: clone(latest.document) },
          versions: versions.map(versionSummary),
        });
      }
      drawings.sort((left, right) => right.updatedAt - left.updatedAt || left.title.localeCompare(right.title) || left.drawingId.localeCompare(right.drawingId));
      return {
        enabled: true,
        activeDrawingId: activeId,
        drawings: drawings.slice(0, 80),
        problems: read.problem ? [read.problem] : [],
      };
    },
    async save(input) {
      if (!options.enabled) return { ok: false, code: 'memory.disabled', error: disabledMessage };
      if (!input.document) return { ok: false, code: 'memory.no_approved_drawing', error: 'No approved drawing is available to save. Approve the pending preview first; visual memory never stores private pending drafts.' };
      const validated = validateMemoryDocument(input.document);
      if (!validated.ok) return { ok: false, code: 'memory.invalid_document', error: 'The approved drawing failed current schema validation.', findings: validated.findings };
      const productionId = input.scope.productionId;
      const productionRevision = input.scope.productionRevision;
      if (typeof productionId !== 'string' || !productionId) return { ok: false, code: 'memory.invalid_scope', error: 'A production id is required.' };
      if (!Number.isInteger(productionRevision) || productionRevision < 0) return { ok: false, code: 'memory.invalid_scope', error: 'A valid production revision is required.' };
      const titleInput = clampText(input.title, MAX_MEMORY_TITLE_CHARS);
      const tagsInput = input.tags === undefined ? undefined : normaliseTags(input.tags);
      const intent = clampText(input.intent, MAX_MEMORY_INTENT_CHARS);
      const descriptionOverride = clampText(input.semanticDescription, MAX_MEMORY_DESCRIPTION_CHARS);
      const document = validated.document;
      const documentHash = hashDocument(document);

      return withLock(productionId, async () => {
        const read = await store.read(productionId);
        const file = read.file;
        const scopeKey = scopeKeyFor(productionId, productionRevision);
        let drawing: VisualMemoryDrawing | undefined;
        if (input.drawingId) {
          drawing = file.drawings.find((entry) => entry.id === input.drawingId);
          if (!drawing) return { ok: false, code: 'memory.not_found', error: 'That saved drawing no longer exists.' };
          if (drawing.productionId !== productionId || drawing.productionRevision !== productionRevision) {
            return { ok: false, code: 'memory.stale_scope', error: 'That saved drawing belongs to another production or revision.' };
          }
        } else if (input.newDrawing !== true) {
          const activeId = file.activeByScope[scopeKey];
          const active = activeId ? file.drawings.find((entry) => entry.id === activeId) : undefined;
          if (active && active.productionId === productionId && active.productionRevision === productionRevision) drawing = active;
        }
        const at = now();
        if (!drawing) {
          if (file.drawings.length >= MAX_MEMORY_DRAWINGS) {
            const removableIndex = file.drawings.findIndex((entry) => entry.id !== file.activeByScope[scopeKey]);
            if (removableIndex >= 0) file.drawings.splice(removableIndex, 1);
          }
          drawing = {
            id: newId('vd'),
            title: titleInput || `Untitled drawing ${at}`,
            tags: tagsInput ?? [],
            productionId,
            productionRevision,
            createdAt: at,
            updatedAt: at,
            versions: [],
          };
          file.drawings.push(drawing);
          file.activeByScope[scopeKey] = drawing.id;
        } else {
          if (titleInput) drawing.title = titleInput;
          if (tagsInput !== undefined) drawing.tags = tagsInput;
        }
        const latest = drawing.versions[drawing.versions.length - 1];
        const semanticDescription = descriptionOverride || describeDrawing(document, intent);
        if (
          latest
          && latest.documentHash === documentHash
          && latest.visualIntent === intent
          && latest.semanticDescription === semanticDescription
          && latest.approvedRevision === input.approvedRevision
        ) {
          drawing.updatedAt = at;
          file.activeByScope[scopeKey] = drawing.id;
          await store.write(file);
          return { ok: true, unchanged: true, drawing: clone(drawing), version: clone(latest) };
        }
        const maxVersion = drawing.versions.reduce((highest, entry) => Math.max(highest, entry.version), 0);
        const version: VisualMemoryVersion = {
          id: newId('vv'),
          version: maxVersion + 1,
          capturedAt: at,
          approvedRevision: Number.isInteger(input.approvedRevision) && input.approvedRevision >= 0 ? input.approvedRevision : 0,
          activationEpoch: input.scope.activationEpoch,
          sessionGeneration: input.scope.sessionGeneration,
          source: input.source ?? 'panel',
          document: clone(document),
          documentHash,
          elementIdentities: elementIdentityList(document),
          visualIntent: intent,
          semanticDescription,
          relationships: deriveRelationships(document),
          conversationReferences: (input.conversationReferences ?? []).slice(0, MAX_MEMORY_CONVERSATION_REFS).map((entry) => ({
            ...(entry.messageId ? { messageId: entry.messageId.slice(0, 100) } : {}),
            ...(entry.role ? { role: entry.role.slice(0, 20) } : {}),
            excerpt: clampText(entry.excerpt, 200),
            ...(typeof entry.timestamp === 'number' ? { timestamp: entry.timestamp } : {}),
            ...(entry.turnId ? { turnId: entry.turnId.slice(0, 80) } : {}),
            ...(entry.requestId ? { requestId: entry.requestId.slice(0, 100) } : {}),
          })),
          correctionHistory: (input.correctionHistory ?? []).slice(-MAX_MEMORY_CORRECTIONS).map((entry) => ({
            ...(typeof entry.timestamp === 'number' ? { timestamp: entry.timestamp } : {}),
            action: clampText(entry.action, 160),
            ok: entry.ok === true,
            summary: clampText(entry.summary, 240),
            ...(entry.approvedRevision !== undefined ? { approvedRevision: entry.approvedRevision } : {}),
            ...(entry.pendingRevision !== undefined ? { pendingRevision: entry.pendingRevision } : {}),
          })),
          parentVersionId: latest ? latest.id : null,
        };
        drawing.versions.push(version);
        if (drawing.versions.length > MAX_MEMORY_VERSIONS) drawing.versions.splice(0, drawing.versions.length - MAX_MEMORY_VERSIONS);
        drawing.updatedAt = at;
        file.activeByScope[scopeKey] = drawing.id;
        await store.write(file);
        return { ok: true, drawing: clone(drawing), version: clone(version) };
      });
    },
    async updateMetadata(input) {
      if (!options.enabled) return { ok: false, code: 'memory.disabled', error: disabledMessage };
      const titleInput = input.title === undefined ? undefined : clampText(input.title, MAX_MEMORY_TITLE_CHARS);
      const tagsInput = input.tags === undefined ? undefined : normaliseTags(input.tags);
      return withLock(input.productionId, async () => {
        const read = await store.read(input.productionId);
        const drawing = read.file.drawings.find((entry) => entry.id === input.drawingId);
        if (!drawing) return { ok: false, code: 'memory.not_found', error: 'That saved drawing no longer exists.' };
        if (drawing.productionId !== input.productionId || drawing.productionRevision !== input.productionRevision) {
          return { ok: false, code: 'memory.stale_scope', error: 'That saved drawing belongs to another production or revision.' };
        }
        if (titleInput !== undefined && titleInput) drawing.title = titleInput;
        if (tagsInput !== undefined) drawing.tags = tagsInput;
        drawing.updatedAt = now();
        read.file.activeByScope[scopeKeyFor(input.productionId, input.productionRevision)] = drawing.id;
        await store.write(read.file);
        return { ok: true, drawing: clone(drawing), version: drawing.versions.length > 0 ? clone(drawing.versions[drawing.versions.length - 1]) : undefined };
      });
    },
    async setActiveDrawing(input) {
      if (!options.enabled) return { ok: false };
      return withLock(input.productionId, async () => {
        const read = await store.read(input.productionId);
        const scopeKey = scopeKeyFor(input.productionId, input.productionRevision);
        if (!input.drawingId) {
          delete read.file.activeByScope[scopeKey];
          await store.write(read.file);
          return { ok: true };
        }
        const drawing = read.file.drawings.find((entry) => entry.id === input.drawingId && entry.productionId === input.productionId && entry.productionRevision === input.productionRevision);
        if (!drawing) return { ok: false };
        read.file.activeByScope[scopeKey] = drawing.id;
        await store.write(read.file);
        return { ok: true };
      });
    },
    async restore(input) {
      if (!options.enabled) return { ok: false, code: 'memory.disabled', error: disabledMessage };
      const read = await store.read(input.productionId);
      let drawing: VisualMemoryDrawing | undefined;
      let version: VisualMemoryVersion | undefined;
      if (input.recordId) {
        const found = findVersion(read.file, input.productionId, input.productionRevision, input.recordId);
        if (!found) return { ok: false, code: 'memory.not_found', error: 'That saved drawing snapshot no longer exists.' };
        if (found.scopeStale) return { ok: false, code: 'memory.stale_scope', error: 'That saved drawing snapshot belongs to another production or revision.' };
        drawing = found.drawing;
        version = found.version;
      } else if (input.drawingId) {
        drawing = read.file.drawings.find((entry) => entry.id === input.drawingId);
        if (!drawing) return { ok: false, code: 'memory.not_found', error: 'That saved drawing no longer exists.' };
        if (drawing.productionId !== input.productionId || drawing.productionRevision !== input.productionRevision) {
          return { ok: false, code: 'memory.stale_scope', error: 'That saved drawing belongs to another production or revision.' };
        }
        const versions = validVersions(drawing);
        version = typeof input.version === 'number'
          ? versions.find((entry) => entry.version === input.version)
          : versions[versions.length - 1];
        if (!version) return { ok: false, code: 'memory.invalid_document', error: 'That saved version is missing or failed current schema validation.' };
      } else {
        const scoped = drawingsInScope(read.file, input.productionId, input.productionRevision)
          .filter((entry) => validVersions(entry).length > 0)
          .sort((left, right) => right.updatedAt - left.updatedAt || left.id.localeCompare(right.id));
        const query = normaliseSearch(input.query);
        const candidates = query
          ? scoped.filter((entry) => {
              const versions = validVersions(entry);
              return versions.some((candidate) => matchesSearch(entry, candidate, query));
            })
          : scoped;
        const activeId = read.file.activeByScope[scopeKeyFor(input.productionId, input.productionRevision)];
        drawing = candidates.find((entry) => entry.id === activeId) ?? candidates[0];
        if (!drawing) {
          return query
            ? { ok: false, code: 'memory.not_found', error: `No saved drawing matched "${query}".` }
            : { ok: false, code: 'memory.not_found', error: 'No saved drawing exists for this production revision yet.' };
        }
        const versions = validVersions(drawing);
        const matchingVersions = query ? versions.filter((entry) => matchesSearch(drawing!, entry, query)) : versions;
        version = matchingVersions[matchingVersions.length - 1] ?? versions[versions.length - 1];
        if (!version) return { ok: false, code: 'memory.invalid_document', error: 'That saved version failed current schema validation.' };
      }
      const validated = validateMemoryDocument(version.document);
      if (!validated.ok) {
        return { ok: false, code: 'memory.invalid_document', error: 'The saved snapshot failed current schema validation.', findings: validated.findings };
      }
      return {
        ok: true,
        target: {
          drawingId: drawing.id,
          drawingTitle: drawing.title,
          tags: [...drawing.tags],
          recordId: version.id,
          version: version.version,
          capturedAt: version.capturedAt,
          approvedRevision: version.approvedRevision,
          document: validated.document,
          semanticDescription: version.semanticDescription,
          visualIntent: version.visualIntent,
        },
      };
    },
    async compare(input) {
      if (!options.enabled) return { ok: false, code: 'memory.disabled', error: disabledMessage };
      const read = await store.read(input.productionId);
      const scoped = drawingsInScope(read.file, input.productionId, input.productionRevision);
      let drawing: VisualMemoryDrawing | undefined;
      if (input.recordId) {
        const found = findVersion(read.file, input.productionId, input.productionRevision, input.recordId);
        if (!found || found.scopeStale) return { ok: false, code: 'memory.not_found', error: 'That saved drawing snapshot no longer exists.' };
        drawing = found.drawing;
      } else if (input.drawingId) {
        drawing = scoped.find((entry) => entry.id === input.drawingId);
      } else {
        const activeId = read.file.activeByScope[scopeKeyFor(input.productionId, input.productionRevision)];
        drawing = scoped.find((entry) => entry.id === activeId)
          ?? [...scoped].sort((left, right) => right.updatedAt - left.updatedAt || left.id.localeCompare(right.id))[0];
      }
      if (!drawing) return { ok: false, code: 'memory.not_found', error: 'No saved drawing exists to compare for this production revision.' };
      const versions = validVersions(drawing);
      if (versions.length === 0) return { ok: false, code: 'memory.invalid_document', error: 'No valid saved version exists to compare.' };
      const currentValidated = input.currentDocument ? validateMemoryDocument(input.currentDocument) : null;
      if (input.currentDocument && !currentValidated?.ok) {
        return { ok: false, code: 'memory.invalid_document', error: 'The current approved drawing failed validation.' };
      }
      const currentDocument = currentValidated?.ok ? currentValidated.document : null;
      const currentHash = currentDocument ? hashDocument(currentDocument) : null;
      const latest = versions[versions.length - 1]!;
      let previousVersion: VisualMemoryVersion;
      let currentDocumentForDiff: VisualDocument | null = currentDocument;
      let currentMeta: VisualMemoryCompareResult['current'];
      if (currentDocument && currentHash !== latest.documentHash) {
        previousVersion = latest;
        currentMeta = { approvedRevision: input.currentApprovedRevision, documentHash: currentHash! };
      } else if (versions.length >= 2) {
        previousVersion = versions[versions.length - 2]!;
        const currentVersion = latest;
        currentDocumentForDiff = currentVersion.document;
        currentMeta = { recordId: currentVersion.id, version: currentVersion.version, approvedRevision: currentVersion.approvedRevision, documentHash: currentVersion.documentHash };
      } else {
        return { ok: false, code: 'memory.no_previous', error: 'There is only one saved version; edit and save the drawing or restore a different version before comparing.' };
      }
      const diff = compareVisualDocuments(previousVersion.document, currentDocumentForDiff, {
        previousIntent: previousVersion.visualIntent,
        currentIntent: input.currentIntent ?? (currentDocumentForDiff === currentDocument ? input.currentIntent : latest.visualIntent),
      });
      return {
        ok: true,
        diff,
        summary: `Compared ${previousVersion.documentHash === latest.documentHash ? `current approved r${input.currentApprovedRevision}` : `saved version ${previousVersion.version}`} with ${currentMeta?.version ? `version ${currentMeta.version}` : `current approved r${input.currentApprovedRevision}`}: ${diff.summary}.`,
        previous: {
          recordId: previousVersion.id,
          version: previousVersion.version,
          capturedAt: previousVersion.capturedAt,
          documentHash: previousVersion.documentHash,
        },
        current: currentMeta,
      };
    },
    async deleteDrawing(input) {
      if (!options.enabled) return { ok: false, code: 'memory.disabled', error: disabledMessage };
      return withLock(input.productionId, async () => {
        const read = await store.read(input.productionId);
        const index = read.file.drawings.findIndex((entry) => entry.id === input.drawingId);
        if (index === -1) return { ok: false, code: 'memory.not_found', error: 'That saved drawing does not exist.' };
        const drawing = read.file.drawings[index]!;
        if (drawing.productionId !== input.productionId || drawing.productionRevision !== input.productionRevision) {
          return { ok: false, code: 'memory.stale_scope', error: 'That saved drawing belongs to another production or revision.' };
        }
        read.file.drawings.splice(index, 1);
        const scopeKey = scopeKeyFor(input.productionId, input.productionRevision);
        if (read.file.activeByScope[scopeKey] === input.drawingId) delete read.file.activeByScope[scopeKey];
        await store.write(read.file);
        return { ok: true, deleted: true, removedVersions: drawing.versions.length };
      });
    },
    async deleteVersion(input) {
      if (!options.enabled) return { ok: false, code: 'memory.disabled', error: disabledMessage };
      return withLock(input.productionId, async () => {
        const read = await store.read(input.productionId);
        const drawing = read.file.drawings.find((entry) => entry.id === input.drawingId);
        if (!drawing) return { ok: false, code: 'memory.not_found', error: 'That saved drawing does not exist.' };
        if (drawing.productionId !== input.productionId || drawing.productionRevision !== input.productionRevision) {
          return { ok: false, code: 'memory.stale_scope', error: 'That saved drawing belongs to another production or revision.' };
        }
        const versionIndex = drawing.versions.findIndex((entry) => entry.id === input.recordId);
        if (versionIndex === -1) return { ok: false, code: 'memory.not_found', error: 'That saved snapshot does not exist.' };
        drawing.versions.splice(versionIndex, 1);
        let removedDrawing = false;
        if (drawing.versions.length === 0) {
          const drawingIndex = read.file.drawings.indexOf(drawing);
          if (drawingIndex >= 0) read.file.drawings.splice(drawingIndex, 1);
          const scopeKey = scopeKeyFor(input.productionId, input.productionRevision);
          if (read.file.activeByScope[scopeKey] === input.drawingId) delete read.file.activeByScope[scopeKey];
          removedDrawing = true;
        } else {
          drawing.updatedAt = now();
        }
        await store.write(read.file);
        return { ok: true, deleted: true, removedVersions: 1, ...(removedDrawing ? { removedDrawing: true } : {}) } as VisualMemoryDeleteResult;
      });
    },
  };
}

export function createVisualMemoryServiceFromEnv(options: { dir?: string; enabled?: boolean; now?: () => number } = {}): VisualMemoryService {
  const enabled = options.enabled ?? visualMemoryEnabledFromEnv();
  const dir = options.dir ?? visualMemoryDirFromEnv();
  return createVisualMemoryService({
    enabled,
    store: createFileVisualMemoryStore({ dir, ...(options.now ? { now: options.now } : {}) }),
    ...(options.now ? { now: options.now } : {}),
  });
}

export function extractRememberTitle(message: string): { title: string; tags: string[] } | null {
  const match = /^\s*remember\s+this\s+as\s+(.+?)\s*[.!?]*\s*$/i.exec(message);
  if (!match) return null;
  const raw = match[1]!.replace(/^["']|["']$/g, '').trim();
  if (!raw) return null;
  const title = clampText(raw, MAX_MEMORY_TITLE_CHARS);
  if (!title) return null;
  return { title, tags: tagsFromTitle(title) };
}

export function extractSaveTitle(message: string): string | undefined {
  const match = /^\s*save\s+this(?:\s+drawing)?\s+as\s+(.+?)\s*[.!?]*\s*$/i.exec(message);
  if (!match) return undefined;
  const raw = match[1]!.replace(/^["']|["']$/g, '').trim();
  return raw ? clampText(raw, MAX_MEMORY_TITLE_CHARS) : undefined;
}

export function extractRestoreQuery(message: string): string | undefined {
  const quoted = /["']([^"']{2,120})["']/.exec(message);
  if (quoted) return normaliseSearch(quoted[1]);
  const cleaned = message
    .replace(/^\s*(bring\s+back|restore|open)\s+/i, '')
    .replace(/\binto\s+(the\s+)?pending(\s+preview)?\b/gi, ' ')
    .replace(/\bfrom\s+(earlier|history|visual memory)\b/gi, ' ')
    .replace(/\b(the\s+)?(earlier|previous|saved)\b/gi, ' ')
    .replace(/\bdrawing\b/gi, ' ')
    .replace(/\bdiagram\b/gi, ' ')
    .replace(/[.!?]+$/g, ' ')
    .replace(/^(the|a|an)\s+/i, '')
    .trim();
  const query = normaliseSearch(cleaned);
  if (!query || ['earlier', 'previous', 'saved', 'memory', 'this', 'that'].includes(query)) return undefined;
  return query;
}

export function isVisualMemoryRestoreCommand(message: string): boolean {
  const text = message.trim();
  if (/^bring\s+back\b/i.test(text)) return true;
  if (!/^restore\b/i.test(text)) return false;
  if (/\brestore\s+(the\s+)?previous\b/i.test(text)) return false;
  return /\b(earlier|saved|memory|history|from\s+earlier|pending\s+preview|drawing\s+from)\b/i.test(text)
    || /["']/.test(text)
    || /\brestore\s+(the\s+)?[a-z0-9][^.]{2,}\s+(drawing|diagram)\b/i.test(text);
}
