import { mkdir, open, readFile, rename, unlink, chmod, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomBytes } from 'node:crypto';
import {
  parseCheckpoint,
  scopeKey,
  type Checkpoint,
  type ContextMode,
  type IdOptions,
} from './context-contract.ts';

export interface StoreProblem {
  kind: 'corrupt' | 'future' | 'mismatch' | 'io';
  message: string;
  recovered?: boolean;
}

export interface ReadResult {
  checkpoint: Checkpoint | null;
  problem?: StoreProblem;
}

export type WriteResult =
  | { ok: true; checkpoint: Checkpoint }
  | { ok: false; reason: 'conflict' | 'invalid' | 'io'; message: string; currentRevision?: number };

export interface DeleteResult {
  deleted: boolean;
  error?: string;
}

export interface CheckpointStore {
  readonly kind: 'memory' | 'file' | 'redis';
  read(mode: ContextMode, productionId: string): Promise<ReadResult>;
  write(checkpoint: Checkpoint, expectedRevision: number | null): Promise<WriteResult>;
  delete(mode: ContextMode, productionId: string): Promise<DeleteResult>;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

interface LockEntry {
  tail: Promise<unknown>;
}

function createLocks() {
  const locks = new Map<string, LockEntry>();
  return async function withLock<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const previous = locks.get(key)?.tail ?? Promise.resolve();
    let release: () => void = () => undefined;
    const current = new Promise<void>((resolveCurrent) => {
      release = resolveCurrent;
    });
    const entry: LockEntry = { tail: previous.then(() => current) };
    locks.set(key, entry);
    await previous.catch(() => undefined);
    try {
      return await operation();
    } finally {
      release();
      if (locks.get(key) === entry) locks.delete(key);
    }
  };
}

export function createMemoryCheckpointStore(options: { seed?: Checkpoint[] } = {}): CheckpointStore & {
  snapshot(): Checkpoint[];
} {
  const records = new Map<string, Checkpoint>();
  for (const checkpoint of options.seed ?? []) records.set(checkpoint.scope, clone(checkpoint));
  const withLock = createLocks();
  return {
    kind: 'memory',
    async read(mode, productionId) {
      const stored = records.get(scopeKey(mode, productionId));
      return { checkpoint: stored ? clone(stored) : null };
    },
    async write(checkpoint, expectedRevision) {
      return withLock(checkpoint.scope, async () => {
        const current = records.get(checkpoint.scope) ?? null;
        const currentRevision = current?.revision ?? 0;
        if (expectedRevision !== null && expectedRevision !== currentRevision)
          return {
            ok: false as const,
            reason: 'conflict' as const,
            message: `Checkpoint revision is ${currentRevision}, not ${expectedRevision}.`,
            currentRevision,
          };
        const next = { ...clone(checkpoint), revision: currentRevision + 1 };
        records.set(next.scope, next);
        return { ok: true as const, checkpoint: clone(next) };
      });
    },
    async delete(mode, productionId) {
      return { deleted: records.delete(scopeKey(mode, productionId)) };
    },
    snapshot() {
      return [...records.values()].map(clone);
    },
  };
}

export interface StoreIO {
  mkdir: typeof mkdir;
  readFile: typeof readFile;
  writeFile: typeof import('node:fs/promises').writeFile;
  rename: typeof rename;
  unlink: typeof unlink;
  chmod: typeof chmod;
  open: typeof open;
}

const defaultIO: StoreIO = { mkdir, readFile, writeFile, rename, unlink, chmod, open };

function fileFor(dir: string, scope: string): string {
  const digest = createHash('sha256').update(scope, 'utf8').digest('hex').slice(0, 16);
  const safe = scope.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 80);
  return resolve(dir, `${safe}-${digest}.json`);
}

function corruptName(file: string, now: number): string {
  return `${file}.corrupt-${now}`;
}

export function createFileCheckpointStore(options: {
  dir: string;
  io?: Partial<StoreIO>;
  now?: () => number;
  random?: IdOptions['random'];
}): CheckpointStore {
  const io: StoreIO = { ...defaultIO, ...options.io };
  const now = options.now ?? Date.now;
  const withLock = createLocks();
  let dirReady: Promise<void> | null = null;

  const ensureDir = async () => {
    dirReady ??= io.mkdir(options.dir, { recursive: true, mode: 0o700 }).then(() => undefined);
    await dirReady;
  };

  return {
    kind: 'file',
    async read(mode, productionId) {
      const scope = scopeKey(mode, productionId);
      return withLock(scope, async () => {
        const file = fileFor(options.dir, scope);
        let text: string;
        try {
          text = await io.readFile(file, 'utf8');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { checkpoint: null };
          return {
            checkpoint: null,
            problem: { kind: 'io', message: `Could not read the checkpoint: ${(error as Error).message}` },
          };
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          try {
            await io.rename(file, corruptName(file, now()));
          } catch {
            // Preserve the original failure even if the evidence move fails.
          }
          return {
            checkpoint: null,
            problem: { kind: 'corrupt', message: 'Checkpoint was not valid JSON and was quarantined.', recovered: true },
          };
        }
        const result = parseCheckpoint(parsed, { mode, productionId });
        if (!result.ok) {
          if (!result.future) {
            try {
              await io.rename(file, corruptName(file, now()));
            } catch {
              // Keep the parse failure as the reported problem.
            }
          }
          return {
            checkpoint: null,
            problem: {
              kind: result.future ? 'future' : 'corrupt',
              message: result.error,
              recovered: !result.future,
            },
          };
        }
        return { checkpoint: result.checkpoint };
      });
    },
    async write(checkpoint, expectedRevision) {
      return withLock(checkpoint.scope, async () => {
        await ensureDir();
        const file = fileFor(options.dir, checkpoint.scope);
        let current: Checkpoint | null = null;
        try {
          const text = await io.readFile(file, 'utf8');
          const parsed = parseCheckpoint(JSON.parse(text), {
            mode: checkpoint.mode,
            productionId: checkpoint.productionId,
          });
          if (parsed.ok) current = parsed.checkpoint;
          else if (parsed.future)
            return { ok: false as const, reason: 'invalid' as const, message: parsed.error };
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
            return { ok: false as const, reason: 'io' as const, message: (error as Error).message };
        }
        const currentRevision = current?.revision ?? 0;
        if (expectedRevision !== null && expectedRevision !== currentRevision)
          return {
            ok: false as const,
            reason: 'conflict' as const,
            message: `Checkpoint revision is ${currentRevision}, not ${expectedRevision}.`,
            currentRevision,
          };
        const next = { ...clone(checkpoint), revision: currentRevision + 1 };
        const temp = `${file}.tmp-${process.pid}-${(options.random ?? randomBytes)(6).toString('hex')}`;
        try {
          const handle = await io.open(temp, 'wx', 0o600);
          try {
            await handle.writeFile(JSON.stringify(next), 'utf8');
            await handle.sync();
          } finally {
            await handle.close();
          }
          await io.rename(temp, file);
          await io.chmod(file, 0o600).catch(() => undefined);
          return { ok: true as const, checkpoint: clone(next) };
        } catch (error) {
          await io.unlink(temp).catch(() => undefined);
          return { ok: false as const, reason: 'io' as const, message: (error as Error).message };
        }
      });
    },
    async delete(mode, productionId) {
      const scope = scopeKey(mode, productionId);
      return withLock(scope, async () => {
        const file = fileFor(options.dir, scope);
        try {
          await io.unlink(file);
          return { deleted: true };
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { deleted: false };
          return { deleted: false, error: (error as Error).message };
        }
      });
    },
  };
}

export interface RedisLike {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, options?: { nx?: boolean; px?: number }): Promise<unknown>;
  del(key: string): Promise<unknown>;
  eval?(script: string, keys: string[], args: string[]): Promise<unknown>;
}

const CAS_SCRIPT = `
local current = redis.call('GET', KEYS[1])
local revision = 0
if current then
  local ok, decoded = pcall(cjson.decode, current)
  if ok and decoded['revision'] then revision = tonumber(decoded['revision']) end
end
if revision ~= tonumber(ARGV[1]) then return {0, revision} end
redis.call('SET', KEYS[1], ARGV[2])
return {1, revision + 1}
`;

export function createRedisCheckpointStore(
  client: RedisLike,
  options: { prefix?: string; now?: () => number; random?: IdOptions['random'] } = {},
): CheckpointStore {
  const prefix = options.prefix ?? 'stagemind:checkpoint:';
  const now = options.now ?? Date.now;
  const withLock = createLocks();
  const keyFor = (scope: string) => `${prefix}${scope}`;

  return {
    kind: 'redis',
    async read(mode, productionId) {
      const scope = scopeKey(mode, productionId);
      return withLock(scope, async () => {
        let text: string | null;
        try {
          text = await client.get(keyFor(scope));
        } catch (error) {
          return {
            checkpoint: null,
            problem: { kind: 'io' as const, message: `Could not read the checkpoint: ${(error as Error).message}` },
          };
        }
        if (text === null) return { checkpoint: null };
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          return {
            checkpoint: null,
            problem: { kind: 'corrupt' as const, message: 'Checkpoint was not valid JSON.', recovered: false },
          };
        }
        const result = parseCheckpoint(parsed, { mode, productionId });
        if (!result.ok)
          return {
            checkpoint: null,
            problem: {
              kind: result.future ? 'future' : 'corrupt',
              message: result.error,
              recovered: false,
            },
          };
        return { checkpoint: result.checkpoint };
      });
    },
    async write(checkpoint, expectedRevision) {
      return withLock(checkpoint.scope, async () => {
        const key = keyFor(checkpoint.scope);
        let currentRevision = 0;
        try {
          const text = await client.get(key);
          if (text !== null) {
            const parsed = JSON.parse(text) as { revision?: unknown };
            currentRevision = Number.isInteger(parsed.revision) ? Number(parsed.revision) : 0;
          }
        } catch (error) {
          return { ok: false as const, reason: 'io' as const, message: (error as Error).message };
        }
        if (expectedRevision !== null && currentRevision !== expectedRevision)
          return {
            ok: false as const,
            reason: 'conflict' as const,
            message: `Checkpoint revision is ${currentRevision}, not ${expectedRevision}.`,
            currentRevision,
          };
        const next = {
          ...clone(checkpoint),
          revision: currentRevision + 1,
          updatedAt: Number.isFinite(checkpoint.updatedAt) ? checkpoint.updatedAt : now(),
        };
        try {
          if (client.eval) {
            const outcome = await client.eval(CAS_SCRIPT, [key], [String(currentRevision), JSON.stringify(next)]);
            if (Array.isArray(outcome) && Number(outcome[0]) === 0) {
              const actual = Number(outcome[1]) || 0;
              return {
                ok: false as const,
                reason: 'conflict' as const,
                message: `Checkpoint revision is ${actual}, not ${currentRevision}.`,
                currentRevision: actual,
              };
            }
          } else {
            await client.set(key, JSON.stringify(next));
          }
          return { ok: true as const, checkpoint: next };
        } catch (error) {
          return { ok: false as const, reason: 'io' as const, message: (error as Error).message };
        }
      });
    },
    async delete(mode, productionId) {
      const scope = scopeKey(mode, productionId);
      return withLock(scope, async () => {
        try {
          await client.del(keyFor(scope));
          return { deleted: true };
        } catch (error) {
          return { deleted: false, error: (error as Error).message };
        }
      });
    },
  };
}

export function defaultCheckpointDir(): string {
  return resolve(fileURLToPath(new URL('../', import.meta.url)), '.stagemind', 'checkpoints');
}

export function checkpointFilePath(dir: string, mode: ContextMode, productionId: string): string {
  return fileFor(dir, scopeKey(mode, productionId));
}
