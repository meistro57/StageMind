import { createHash, randomBytes } from 'node:crypto';

export const CHECKPOINT_SCHEMA_VERSION = 1;
export const MAX_CHECKPOINT_BYTES = 128 * 1024;
export const MAX_TURNS = 60;
export const MAX_TURN_CHARS = 2000;
export const MAX_DECISIONS = 30;
export const MAX_OPEN_QUESTIONS = 30;
export const MAX_STATEMENT_CHARS = 500;
export const MAX_SUMMARY_CHARS = 4000;
export const MAX_NOTES_CHARS = 8000;
export const MAX_PRODUCTION_ID_CHARS = 120;

export type ContextMode = 'private' | 'public';
export type TurnRole = 'user' | 'assistant';

export interface Provenance {
  source: string;
  ref?: string;
  at?: number;
}

export interface TurnRecord {
  id: string;
  seq: number;
  role: TurnRole;
  text: string;
  completed: boolean;
  interrupted: boolean;
  providerRef?: string;
  startedAt: number;
  completedAt?: number;
  generationId?: string;
  provenance?: Provenance[];
}

export interface DecisionRecord {
  id: string;
  text: string;
  at: number;
  provenance?: Provenance[];
}

export interface OpenQuestionRecord {
  id: string;
  text: string;
  at: number;
  provenance?: Provenance[];
}

export interface SceneReference {
  deckId: string;
  slide: number;
  total: number;
  mode: string;
  stopped: boolean;
  muted: boolean;
  revision: number;
  capturedAt: number;
}

export interface Retention {
  enabled: boolean;
  consentedAt?: number;
}

export interface MeetingNotes {
  text: string;
  consent: true;
  updatedAt: number;
}

export interface HandoffRecord {
  reason: string;
  at: number;
  fromGenerationId?: string;
  toGenerationId?: string;
}

export interface Checkpoint {
  schemaVersion: 1;
  scope: string;
  mode: ContextMode;
  productionId: string;
  productionTitle?: string;
  revision: number;
  generationId: string;
  sequence: number;
  createdAt: number;
  updatedAt: number;
  retention: Retention;
  scene: SceneReference | null;
  turns: TurnRecord[];
  summary?: string;
  decisions: DecisionRecord[];
  openQuestions: OpenQuestionRecord[];
  provenance: Provenance[];
  meetingNotes?: MeetingNotes;
  followUpDraft?: string;
  handoff?: HandoffRecord;
}

export interface IncomingTurn {
  role: TurnRole;
  text: string;
  completed?: boolean;
  interrupted?: boolean;
  providerRef?: string;
  startedAt?: number;
  completedAt?: number;
  generationId?: string;
  provenance?: Provenance[];
}

export interface IncomingStatement {
  text: string;
  provenance?: Provenance[];
}

export interface IdOptions {
  random?: (size: number) => Buffer;
}

export function createId(prefix: string, options: IdOptions = {}): string {
  const bytes = (options.random ?? randomBytes)(12).toString('base64url');
  return `${prefix}_${bytes}`;
}

export function sanitiseText(value: unknown, limit: number): string {
  if (typeof value !== 'string') return '';
  const clean = value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return clean.length > limit ? `${clean.slice(0, Math.max(0, limit - 1))}…` : clean;
}

export function normaliseProductionId(value: string): string {
  const digest = createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 8);
  const readable = value
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_PRODUCTION_ID_CHARS - 9);
  return `${readable || 'default'}-${digest}`;
}

export function scopeKey(mode: ContextMode, productionId: string): string {
  return `${mode}:${productionId}`;
}

export function emptyCheckpoint(input: {
  mode: ContextMode;
  productionId: string;
  productionTitle?: string;
  generationId: string;
  now: number;
  retention?: Retention;
}): Checkpoint {
  return {
    schemaVersion: CHECKPOINT_SCHEMA_VERSION,
    scope: scopeKey(input.mode, input.productionId),
    mode: input.mode,
    productionId: input.productionId,
    ...(input.productionTitle ? { productionTitle: sanitiseText(input.productionTitle, 160) } : {}),
    revision: 0,
    generationId: input.generationId,
    sequence: 0,
    createdAt: input.now,
    updatedAt: input.now,
    retention: input.retention ?? { enabled: false },
    scene: null,
    turns: [],
    decisions: [],
    openQuestions: [],
    provenance: [],
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function boundedText(value: unknown, limit: number): string {
  return sanitiseText(value, limit);
}

function normaliseProvenance(raw: unknown): Provenance[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const items = raw
    .filter(isRecord)
    .map((entry) => ({
      source: boundedText(entry.source, 80) || 'unrecorded',
      ...(typeof entry.ref === 'string' ? { ref: boundedText(entry.ref, 200) } : {}),
      ...(Number.isFinite(entry.at) ? { at: Number(entry.at) } : {}),
    }))
    .slice(0, 8);
  return items.length > 0 ? items : undefined;
}

function normaliseTurn(raw: unknown, seqFallback: number): TurnRecord | null {
  if (!isRecord(raw)) return null;
  const role = raw.role === 'assistant' ? 'assistant' : raw.role === 'user' ? 'user' : null;
  if (!role) return null;
  const text = boundedText(raw.text, MAX_TURN_CHARS);
  if (!text) return null;
  const providerRef =
    typeof raw.providerRef === 'string' && /^[A-Za-z0-9_.:-]{1,200}$/.test(raw.providerRef)
      ? raw.providerRef
      : undefined;
  return {
    id: typeof raw.id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(raw.id) ? raw.id : createId('turn'),
    seq: Number.isInteger(raw.seq) && Number(raw.seq) > 0 ? Number(raw.seq) : seqFallback,
    role,
    text,
    completed: raw.completed !== false,
    interrupted: raw.interrupted === true,
    ...(providerRef ? { providerRef } : {}),
    startedAt: Number.isFinite(raw.startedAt) ? Number(raw.startedAt) : 0,
    ...(Number.isFinite(raw.completedAt) ? { completedAt: Number(raw.completedAt) } : {}),
    ...(typeof raw.generationId === 'string' ? { generationId: boundedText(raw.generationId, 80) } : {}),
    ...(normaliseProvenance(raw.provenance) ? { provenance: normaliseProvenance(raw.provenance) } : {}),
  };
}

function normaliseStatement(raw: unknown, kind: 'decision' | 'question', now: number): DecisionRecord | OpenQuestionRecord | null {
  if (typeof raw === 'string') {
    const text = boundedText(raw, MAX_STATEMENT_CHARS);
    return text ? { id: createId(kind), text, at: now } : null;
  }
  if (!isRecord(raw)) return null;
  const text = boundedText(raw.text, MAX_STATEMENT_CHARS);
  if (!text) return null;
  return {
    id: typeof raw.id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(raw.id) ? raw.id : createId(kind),
    text,
    at: Number.isFinite(raw.at) ? Number(raw.at) : now,
    ...(normaliseProvenance(raw.provenance) ? { provenance: normaliseProvenance(raw.provenance) } : {}),
  };
}

function normaliseScene(raw: unknown): SceneReference | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.deckId !== 'string') return null;
  if (!Number.isInteger(raw.slide) || !Number.isInteger(raw.total)) return null;
  return {
    deckId: boundedText(raw.deckId, 160),
    slide: Math.max(0, Number(raw.slide)),
    total: Math.max(1, Number(raw.total)),
    mode: boundedText(raw.mode, 40) || 'slides',
    stopped: raw.stopped === true,
    muted: raw.muted === true,
    revision: Number.isInteger(raw.revision) ? Number(raw.revision) : 0,
    capturedAt: Number.isFinite(raw.capturedAt) ? Number(raw.capturedAt) : 0,
  };
}

function normaliseRetention(raw: unknown): Retention {
  if (!isRecord(raw)) return { enabled: false };
  return {
    enabled: raw.enabled === true,
    ...(Number.isFinite(raw.consentedAt) ? { consentedAt: Number(raw.consentedAt) } : {}),
  };
}

function migrateV0(raw: Record<string, unknown>, expected?: { mode: ContextMode; productionId: string }): unknown {
  const mode: ContextMode = raw.mode === 'private' ? 'private' : expected?.mode ?? 'public';
  const productionId = typeof raw.productionId === 'string' ? raw.productionId : expected?.productionId;
  if (!productionId) return raw;
  const messages = Array.isArray(raw.messages) ? raw.messages : [];
  return {
    ...raw,
    schemaVersion: 1,
    scope: scopeKey(mode, productionId),
    mode,
    productionId,
    revision: Number.isInteger(raw.revision) ? raw.revision : 0,
    generationId: typeof raw.generationId === 'string' ? raw.generationId : createId('gen'),
    sequence: Number.isInteger(raw.sequence) ? raw.sequence : 0,
    createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : 0,
    updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
    retention: normaliseRetention(raw.retention),
    scene: raw.scene ?? null,
    turns: Array.isArray(raw.turns)
      ? raw.turns
      : messages.map((message) =>
          isRecord(message)
            ? {
                role: message.role === 'assistant' || message.role === 'stagemind' ? 'assistant' : 'user',
                text: message.text,
                completed: true,
                interrupted: message.interrupted === true,
              }
            : message,
        ),
    decisions: Array.isArray(raw.decisions) ? raw.decisions : [],
    openQuestions: Array.isArray(raw.openQuestions) ? raw.openQuestions : [],
    provenance: Array.isArray(raw.provenance) ? raw.provenance : [],
  };
}

export type CheckpointParse =
  | { ok: true; checkpoint: Checkpoint; migrated: boolean }
  | { ok: false; error: string; future: boolean };

export function parseCheckpoint(
  raw: unknown,
  expected?: { mode: ContextMode; productionId: string },
): CheckpointParse {
  if (!isRecord(raw)) return { ok: false, error: 'Checkpoint is not an object.', future: false };
  const version = Number.isInteger(raw.schemaVersion) ? Number(raw.schemaVersion) : 0;
  if (version > CHECKPOINT_SCHEMA_VERSION)
    return { ok: false, error: `Checkpoint schema ${version} is newer than this server supports.`, future: true };
  const migrated = version < CHECKPOINT_SCHEMA_VERSION;
  const candidate = migrated ? migrateV0(raw, expected) : raw;
  if (!isRecord(candidate)) return { ok: false, error: 'Checkpoint could not be migrated.', future: false };

  const mode: ContextMode | null =
    candidate.mode === 'private' ? 'private' : candidate.mode === 'public' ? 'public' : null;
  if (!mode) return { ok: false, error: 'Checkpoint mode is missing.', future: false };
  if (expected && expected.mode !== mode)
    return { ok: false, error: 'Checkpoint mode does not match this server.', future: false };
  const productionId =
    typeof candidate.productionId === 'string' ? boundedText(candidate.productionId, MAX_PRODUCTION_ID_CHARS) : '';
  if (!productionId) return { ok: false, error: 'Checkpoint production is missing.', future: false };
  if (expected && expected.productionId !== productionId)
    return { ok: false, error: 'Checkpoint belongs to another production.', future: false };

  const now = Number.isFinite(candidate.updatedAt) ? Number(candidate.updatedAt) : 0;
  const turns = (Array.isArray(candidate.turns) ? candidate.turns : [])
    .map((turn, index) => normaliseTurn(turn, index + 1))
    .filter((turn): turn is TurnRecord => turn !== null)
    .slice(-MAX_TURNS);
  const decisions = (Array.isArray(candidate.decisions) ? candidate.decisions : [])
    .map((item) => normaliseStatement(item, 'decision', now))
    .filter((item): item is DecisionRecord => item !== null)
    .slice(-MAX_DECISIONS);
  const openQuestions = (Array.isArray(candidate.openQuestions) ? candidate.openQuestions : [])
    .map((item) => normaliseStatement(item, 'question', now))
    .filter((item): item is OpenQuestionRecord => item !== null)
    .slice(-MAX_OPEN_QUESTIONS);
  const provenance = Array.isArray(candidate.provenance)
    ? candidate.provenance
        .map((entry) => normaliseProvenance([entry]))
        .filter((entry): entry is Provenance[] => entry !== undefined)
        .map((entry) => entry[0]!)
        .slice(0, 20)
    : [];

  const meetingNotes = isRecord(candidate.meetingNotes) && candidate.meetingNotes.consent === true
    ? {
        text: boundedText(candidate.meetingNotes.text, MAX_NOTES_CHARS),
        consent: true as const,
        updatedAt: Number.isFinite(candidate.meetingNotes.updatedAt) ? Number(candidate.meetingNotes.updatedAt) : now,
      }
    : undefined;

  const checkpoint: Checkpoint = {
    schemaVersion: 1,
    scope: scopeKey(mode, productionId),
    mode,
    productionId,
    ...(typeof candidate.productionTitle === 'string'
      ? { productionTitle: boundedText(candidate.productionTitle, 160) }
      : {}),
    revision: Number.isInteger(candidate.revision) ? Math.max(0, Number(candidate.revision)) : 0,
    generationId:
      typeof candidate.generationId === 'string' && candidate.generationId
        ? boundedText(candidate.generationId, 80)
        : createId('gen'),
    sequence: Number.isInteger(candidate.sequence) ? Math.max(0, Number(candidate.sequence)) : 0,
    createdAt: Number.isFinite(candidate.createdAt) ? Number(candidate.createdAt) : now,
    updatedAt: now,
    retention: normaliseRetention(candidate.retention),
    scene: normaliseScene(candidate.scene),
    turns,
    ...(typeof candidate.summary === 'string'
      ? { summary: boundedText(candidate.summary, MAX_SUMMARY_CHARS) }
      : {}),
    decisions,
    openQuestions,
    provenance,
    ...(meetingNotes ? { meetingNotes } : {}),
    ...(typeof candidate.followUpDraft === 'string'
      ? { followUpDraft: boundedText(candidate.followUpDraft, MAX_NOTES_CHARS) }
      : {}),
    ...(isRecord(candidate.handoff)
      ? {
          handoff: {
            reason: boundedText(candidate.handoff.reason, 200) || 'unspecified',
            at: Number.isFinite(candidate.handoff.at) ? Number(candidate.handoff.at) : now,
            ...(typeof candidate.handoff.fromGenerationId === 'string'
              ? { fromGenerationId: boundedText(candidate.handoff.fromGenerationId, 80) }
              : {}),
            ...(typeof candidate.handoff.toGenerationId === 'string'
              ? { toGenerationId: boundedText(candidate.handoff.toGenerationId, 80) }
              : {}),
          },
        }
      : {}),
  };
  return { ok: true, checkpoint: enforceCheckpointBounds(checkpoint), migrated };
}

function turnKey(turn: TurnRecord): string {
  return turn.providerRef
    ? `ref:${turn.providerRef}:${turn.role}:${turn.text}`
    : `${turn.role}:${turn.text}`;
}

function statementKey(kind: string, text: string): string {
  return `${kind}:${text.toLowerCase()}`;
}

export function mergeTurns(
  checkpoint: Checkpoint,
  incoming: IncomingTurn[],
  options: { now: number; generationId?: string; idOptions?: IdOptions } = { now: Date.now() },
): { turns: TurnRecord[]; sequence: number; added: number; updated: number } {
  const turns = [...checkpoint.turns];
  const known = new Set(turns.map(turnKey));
  let sequence = checkpoint.sequence;
  let added = 0;
  let updated = 0;

  for (const raw of incoming) {
    const text = boundedText(raw.text, MAX_TURN_CHARS);
    if (!text) continue;
    const role: TurnRole = raw.role === 'assistant' ? 'assistant' : 'user';
    const providerRef =
      typeof raw.providerRef === 'string' && /^[A-Za-z0-9_.:-]{1,200}$/.test(raw.providerRef)
        ? raw.providerRef
        : undefined;
    const candidate: TurnRecord = {
      id: createId('turn', options.idOptions),
      seq: 0,
      role,
      text,
      completed: raw.completed !== false,
      interrupted: raw.interrupted === true,
      ...(providerRef ? { providerRef } : {}),
      startedAt: Number.isFinite(raw.startedAt) ? Number(raw.startedAt) : options.now,
      ...(Number.isFinite(raw.completedAt) ? { completedAt: Number(raw.completedAt) } : {}),
      ...(raw.generationId ?? options.generationId
        ? { generationId: boundedText(raw.generationId ?? options.generationId, 80) }
        : {}),
      ...(normaliseProvenance(raw.provenance) ? { provenance: normaliseProvenance(raw.provenance) } : {}),
    };
    const key = turnKey(candidate);
    if (known.has(key)) {
      if (candidate.interrupted) {
        const existing = turns.find((turn) => turnKey(turn) === key);
        if (existing && !existing.interrupted) {
          existing.interrupted = true;
          existing.completed = true;
          existing.completedAt = candidate.completedAt ?? options.now;
          updated += 1;
        }
      }
      continue;
    }
    sequence += 1;
    candidate.seq = sequence;
    turns.push(candidate);
    known.add(key);
    added += 1;
  }

  return { turns: turns.slice(-MAX_TURNS), sequence, added, updated };
}

export function mergeStatements<T extends DecisionRecord | OpenQuestionRecord>(
  existing: T[],
  incoming: IncomingStatement[],
  kind: 'decision' | 'question',
  options: { now: number; limit: number; idOptions?: IdOptions },
): { records: T[]; added: number } {
  const records = [...existing];
  const known = new Set(records.map((record) => statementKey(kind, record.text)));
  let added = 0;
  for (const raw of incoming) {
    const text = boundedText(raw.text, MAX_STATEMENT_CHARS);
    if (!text) continue;
    const key = statementKey(kind, text);
    if (known.has(key)) continue;
    records.push({
      id: createId(kind, options.idOptions),
      text,
      at: options.now,
      ...(normaliseProvenance(raw.provenance) ? { provenance: normaliseProvenance(raw.provenance) } : {}),
    } as T);
    known.add(key);
    added += 1;
  }
  return { records: records.slice(-options.limit) as T[], added };
}

export function enforceCheckpointBounds(checkpoint: Checkpoint): Checkpoint {
  let next: Checkpoint = {
    ...checkpoint,
    turns: checkpoint.turns.slice(-MAX_TURNS),
    decisions: checkpoint.decisions.slice(-MAX_DECISIONS),
    openQuestions: checkpoint.openQuestions.slice(-MAX_OPEN_QUESTIONS),
    ...(checkpoint.summary ? { summary: boundedText(checkpoint.summary, MAX_SUMMARY_CHARS) } : {}),
    ...(checkpoint.meetingNotes
      ? {
          meetingNotes: {
            ...checkpoint.meetingNotes,
            text: boundedText(checkpoint.meetingNotes.text, MAX_NOTES_CHARS),
          },
        }
      : {}),
    ...(checkpoint.followUpDraft ? { followUpDraft: boundedText(checkpoint.followUpDraft, MAX_NOTES_CHARS) } : {}),
  };
  while (byteSize(next) > MAX_CHECKPOINT_BYTES && next.turns.length > 0)
    next = { ...next, turns: next.turns.slice(1) };
  if (byteSize(next) > MAX_CHECKPOINT_BYTES && next.summary)
    next = { ...next, summary: boundedText(next.summary, 500) };
  if (byteSize(next) > MAX_CHECKPOINT_BYTES && next.meetingNotes)
    next = { ...next, meetingNotes: { ...next.meetingNotes, text: boundedText(next.meetingNotes.text, 1000) } };
  if (byteSize(next) > MAX_CHECKPOINT_BYTES && next.followUpDraft)
    next = { ...next, followUpDraft: boundedText(next.followUpDraft, 1000) };
  return next;
}

export function byteSize(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

export function composeFollowUpDraft(checkpoint: Checkpoint): string {
  const lines: string[] = ['Follow-up draft (local, unsent):'];
  if (checkpoint.decisions.length > 0) {
    lines.push('Decisions:');
    for (const decision of checkpoint.decisions) lines.push(`- ${decision.text}`);
  }
  if (checkpoint.openQuestions.length > 0) {
    lines.push('Open questions:');
    for (const question of checkpoint.openQuestions) lines.push(`- ${question.text}`);
  }
  if (lines.length === 1) lines.push('- No retained decisions or open questions.');
  return boundedText(lines.join('\n'), MAX_NOTES_CHARS);
}
