// StageMind Context Manager — the deterministic local checkpoint store.
//
// WHAT THIS IS
//   Local-first durable storage for one production's conversational working
//   state. Atomic writes (tmp + rename), a per-(scope,production) generation
//   counter so a late writer cannot clobber a newer checkpoint, retention that is
//   OFF unless the operator explicitly enables it, and explicit clear/forget.
//
// WHAT THIS DELIBERATELY IS NOT
//   - Not a network dependency. Redis/Qdrant adapters are explicitly out of scope
//     for this slice; basic offline continuity needs the filesystem only.
//   - Not a silent persister. `save` REFUSES when retention is disabled, so a
//     checkpoint is never written behind the operator's back. Default is off.
//   - Not a cross-production leak. The path is namespaced by scope AND production
//     id; a private file can never be loaded as public (the scope is validated on
//     read and mismatches are refused).
//   - Not credential-bearing. Every text field is passed through `redact` before
//     it reaches the disk.
//
// Filesystem only, no clock of its own (callers pass `now`), so it is fully
// testable offline with a temp directory.

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type Checkpoint,
  type CheckpointScope,
  redact,
  supersedes,
  validateCheckpoint,
} from './checkpoint.ts';

/** What a load tells the caller, including why it may be unusable. */
export interface LoadResult {
  checkpoint: Checkpoint | null;
  /** Honest reason when checkpoint is null but something went wrong. */
  reason?: 'absent' | 'corrupt' | 'scope-mismatch';
}

/** Options for the store. Retention defaults OFF. */
export interface StoreOptions {
  /** Directory root for this store. One production lives under it. */
  root: string;
  /** Whether checkpoints may be written at all. Default false. */
  retentionEnabled?: boolean;
}

/**
 * A single-production checkpoint store. Safe for one process; the atomic rename
 * makes reads never see a half-written file, and the generation check makes a
 * stale writer a no-op rather than a corruption.
 */
export class CheckpointStore {
  private readonly root: string;
  private retentionEnabled: boolean;

  constructor(options: StoreOptions) {
    this.root = options.root;
    this.retentionEnabled = options.retentionEnabled ?? false;
  }

  /** Toggle retention at runtime (operator consent). Off means saves are refused. */
  setRetention(enabled: boolean): void {
    this.retentionEnabled = enabled;
  }

  isRetentionEnabled(): boolean {
    return this.retentionEnabled;
  }

  private filePath(scope: CheckpointScope, productionId: string): string {
    // Namespace by scope so a private and a public checkpoint never share a file.
    // productionId is sanitised to a safe filename token.
    const safe = productionId.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64) || 'default';
    return join(this.root, scope, `${safe}.json`);
  }

  /**
   * Persist a checkpoint atomically. Refuses when retention is off, or when the
   * incoming checkpoint is stale relative to what is on disk (a late writer).
   * Returns whether a write actually happened.
   */
  save(checkpoint: Checkpoint): boolean {
    if (!this.retentionEnabled) return false; // never persist without consent

    // Redact every text field once more at the boundary (defence in depth).
    const redacted: Checkpoint = {
      ...checkpoint,
      turns: checkpoint.turns.map((t) => ({ ...t, text: redact(t.text) })),
      notes: checkpoint.notes.map((n) => ({ ...n, text: redact(n.text) })),
      summary: checkpoint.summary
        ? { ...checkpoint.summary, text: redact(checkpoint.summary.text) }
        : undefined,
    };

    // Compare against the SAME file's current contents so a late writer with an
    // older generation/lastSeq is dropped rather than clobbering a newer file.
    const existingRaw = this.load(checkpoint.scope, checkpoint.productionId).checkpoint;
    if (!supersedes(redacted, existingRaw)) return false; // stale / cross-scope

    const target = this.filePath(checkpoint.scope, checkpoint.productionId);
    mkdirSync(join(this.root, checkpoint.scope), { recursive: true });
    const tmp = `${target}.tmp`;
    writeFileSync(tmp, JSON.stringify(redacted, null, 2));
    renameSync(tmp, target); // atomic replace
    return true;
  }

  /**
   * Load a checkpoint for a scope + production. Returns a typed result so the
   * caller can distinguish "absent" from "corrupt" from "wrong scope" — a
   * corrupt file must not silently become live context, and must not be ignored
   * as if it never existed.
   */
  load(scope: CheckpointScope, productionId: string): LoadResult {
    const path = this.filePath(scope, productionId);
    if (!existsSync(path)) return { checkpoint: null, reason: 'absent' };
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      return { checkpoint: null, reason: 'corrupt' };
    }
    let checkpoint: Checkpoint;
    try {
      checkpoint = validateCheckpoint(parsed);
    } catch {
      return { checkpoint: null, reason: 'corrupt' };
    }
    if (checkpoint.scope !== scope) {
      return { checkpoint: null, reason: 'scope-mismatch' };
    }
    return { checkpoint };
  }

  /** Everything currently stored for a production, newest-first by generation. */
  history(scope: CheckpointScope, productionId: string): Checkpoint[] {
    const res = this.load(scope, productionId);
    return res.checkpoint ? [res.checkpoint] : [];
  }

  /** Delete a single production's checkpoint for a scope (operator "forget"). */
  clear(scope: CheckpointScope, productionId: string): boolean {
    const path = this.filePath(scope, productionId);
    if (!existsSync(path)) return false;
    rmSync(path, { force: true });
    const tmp = `${path}.tmp`;
    if (existsSync(tmp)) rmSync(tmp, { force: true });
    return true;
  }

  /** Delete ALL checkpoints for a scope (operator "clear private data"). */
  clearScope(scope: CheckpointScope): number {
    const dir = join(this.root, scope);
    if (!existsSync(dir)) return 0;
    let count = 0;
    for (const name of readdirSync(dir)) {
      if (name.endsWith('.json')) count += 1;
    }
    rmSync(dir, { recursive: true, force: true });
    return count;
  }
}
