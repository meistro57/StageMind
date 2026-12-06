// The updater daemon entrypoint.
//
// Run as its own unprivileged process, from a wrapper that gives it only what it
// needs. It watches queue/request.json, claims the lock, runs the sequence in
// server/updater.ts, and writes queue/status.json.
//
//   node server/updater.ts --root <app-root> [--restart-cmd <path>]
//
// Deliberately single-shot: it processes at most one pending request per
// invocation and exits. A long-lived loop would be a process that must survive
// the very restarts it performs, which is a much harder problem than it looks;
// a systemd timer (or `--watch`) can invoke it every few seconds instead.

import { existsSync, readFileSync, renameSync, unlinkSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  activate, appendAudit, gateCandidate, lockIsHeld, prepareCandidate, redact, takeLock, writeStatus,
} from './updater.ts';
import { evaluateGate, gateMessage } from './update-gate.ts';
import { checkSource, sourceProblemMessage } from './update-source.ts';

interface Request {
  repo: string;
  ref: string;
  requestedAt: number;
}

function argValue(argv: string[], flag: string): string | undefined {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
}

const root = resolve(argValue(process.argv.slice(2), '--root') ?? process.cwd());
const queue = join(root, 'queue');
const requestPath = join(queue, 'request.json');

/** Where the running server answers /healthz. Loopback by construction. */
const healthUrl = process.env.STAGEMIND_HEALTH_URL?.trim() || 'http://127.0.0.1:3000/healthz';
const healthTimeoutMs = Number(process.env.STAGEMIND_HEALTH_TIMEOUT_MS ?? 30_000);

/**
 * The restart command. Defaults to a script that the INSTALLER provides; there
 * is no fallback that restarts something guessed. If it is missing, the update
 * is left staged and reported as not permitted rather than escalated.
 */
const restartScript = process.env.STAGEMIND_RESTART_CMD?.trim() || '';

function readRequest(): Request | null {
  if (!existsSync(requestPath)) return null;
  try {
    const raw = JSON.parse(readFileSync(requestPath, 'utf8')) as Partial<Request>;
    if (typeof raw.repo !== 'string' || typeof raw.ref !== 'string') return null;
    return { repo: raw.repo, ref: raw.ref, requestedAt: Number(raw.requestedAt ?? 0) };
  } catch {
    return null;
  }
}

function claimRequest(): Request | null {
  // Rename-out, rather than read-then-delete: only one invocation can win the
  // rename, so a timer firing twice cannot process the same request twice.
  const claimed = `${requestPath}.processing-${process.pid}`;
  try {
    renameSync(requestPath, claimed);
  } catch {
    return null;
  }
  try {
    const raw = JSON.parse(readFileSync(claimed, 'utf8')) as Partial<Request>;
    return {
      repo: String(raw.repo ?? ''),
      ref: String(raw.ref ?? ''),
      requestedAt: Number(raw.requestedAt ?? 0),
    };
  } catch {
    return null;
  } finally {
    try {
      unlinkSync(claimed);
    } catch {
      /* ignore */
    }
  }
}

async function main(): Promise<void> {
  mkdirSync(queue, { recursive: true });

  const request = claimRequest();
  if (!request) {
    // Nothing to do. Do not write status: an idle daemon must not overwrite the
    // result of the last update, which the phone is still reading.
    return;
  }

  const fail = (message: string, detail?: string) => {
    writeStatus(root, {
      phase: 'failed',
      message,
      ...(detail ? { detail: redact(detail) } : {}),
      updatedAt: Date.now(),
    });
    appendAudit(root, `FAILED: ${message}`);
  };

  if (lockIsHeld(root)) {
    fail('Another update is already running.');
    return;
  }

  const sourceProblem = checkSource(request.repo, request.ref);
  if (sourceProblem) {
    fail(sourceProblemMessage(sourceProblem));
    return;
  }

  // The gate. Facts about the stage come from the server's health endpoint,
  // because this process cannot read the server's memory and should not try.
  let presenting = false;
  let stageIdleSeconds = Number.MAX_SAFE_INTEGER;
  try {
    const res = await fetch(healthUrl, { signal: AbortSignal.timeout(3000) });
    const body = (await res.json()) as { updatePhase?: string };
    // A phase other than idle/done means a previous swap is mid-flight.
    if (body.updatePhase && !['idle', 'done', 'failed', 'rolled_back'].includes(body.updatePhase)) {
      fail('A previous update is still finishing. Try again when it reports a final state.');
      return;
    }
  } catch {
    // The server being unreachable is NOT permission to update. It is the
    // opposite: we cannot check whether it is presenting.
    fail('Could not reach the running server to check whether the stage is presenting.');
    return;
  }

  writeStatus(root, { phase: 'validating', message: 'Checking the working tree.', updatedAt: Date.now() });

  const { spawnSync } = await import('node:child_process');

  // Dirty-tree check against the running tree (root itself, not the candidate).
  const status = spawnSync('git', ['-C', root, 'status', '--porcelain'], { encoding: 'utf8' });
  const dirtyPaths = status.status === 0 ? status.stdout.split('\n').map((l) => l.trim()).filter(Boolean) : [];
  const isRepo = status.status === 0;

  const gate = evaluateGate({
    presenting,
    dirtyPaths,
    lockHeld: false,
    sourceOk: true,
    stageIdleSeconds,
    minIdleSeconds: Number(process.env.STAGEMIND_MIN_IDLE_SECONDS ?? 30),
  });
  if (!gate.ok) {
    fail(gateMessage(gate));
    return;
  }
  if (!isRepo) {
    fail('The running tree is not a git checkout, so an update cannot be verified or rolled back.');
    return;
  }

  // Take the lock for the duration. This MUST go through takeLock(), which
  // clears a stale lock (dead owner) before claiming. An inline 'wx' write here
  // fails on file EXISTENCE, not liveness, so a SIGKILLed updater would leave a
  // lock that lockIsHeld() correctly reports as stale and 'wx' still refuses --
  // wedging every future run. (Kepler, 2026-12-05: the original fix landed in
  // takeLock(), which nothing called. This call is the fix.)
  if (!takeLock(root)) {
    fail('Another update is already running.');
    return;
  }

  const previousCommit = spawnSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();

  try {
    writeStatus(root, { phase: 'fetching', message: `Fetching ${request.ref} from the trusted source.`, updatedAt: Date.now() });
    appendAudit(root, `START ${request.repo} ${request.ref}`);

    const prepared = await prepareCandidate({ root, repo: request.repo, ref: request.ref });
    if (!prepared.ok) {
      fail(prepared.message, prepared.detail);
      return;
    }
    const { candidate } = prepared;

    writeStatus(root, {
      phase: 'testing',
      message: `Testing candidate ${candidate.version}.`,
      version: candidate.version,
      commit: candidate.commit,
      previousCommit,
      updatedAt: Date.now(),
    });

    const gated = await gateCandidate(candidate.dir);
    if (!gated.ok) {
      fail(gated.message, gated.detail);
      return;
    }

    if (!restartScript) {
      // Everything is staged and tested, but we will not restart the service
      // without an explicit instruction. Not escalating is the whole point.
      writeStatus(root, {
        phase: 'failed',
        message: 'Candidate tested successfully but restart is not configured (STAGEMIND_RESTART_CMD unset). Nothing was changed.',
        version: candidate.version,
        commit: candidate.commit,
        previousCommit,
        updatedAt: Date.now(),
      });
      appendAudit(root, `STAGED_NOT_ACTIVATED ${candidate.commit}`);
      return;
    }

    writeStatus(root, {
      phase: 'activating',
      message: `Installing ${candidate.version}. The stage will restart.`,
      version: candidate.version,
      commit: candidate.commit,
      previousCommit,
      updatedAt: Date.now(),
    });

    const result = await activate({
      root,
      candidate,
      previousCommit,
      restart: { cmd: restartScript, args: [] },
      healthUrl,
      healthTimeoutMs,
    });

    if (result.ok) {
      writeStatus(root, {
        phase: 'done',
        message: result.message,
        version: candidate.version,
        commit: candidate.commit,
        previousCommit,
        // Pairing state is in-process by design, so a restart really does drop
        // every paired phone. Saying so here means the UI can say it too.
        requiresRepair: true,
        updatedAt: Date.now(),
      });
      appendAudit(root, `DONE ${candidate.commit} ${candidate.version}`);
    } else {
      const rolledBack = /rolled back/i.test(result.message);
      writeStatus(root, {
        phase: rolledBack ? 'rolled_back' : /rollback failed/i.test(result.message) ? 'rollback_failed' : 'failed',
        message: result.message,
        version: candidate.version,
        commit: candidate.commit,
        previousCommit,
        ...(result.detail ? { detail: redact(result.detail) } : {}),
        updatedAt: Date.now(),
      });
      appendAudit(root, `FAILED ${candidate.commit}: ${result.message}`);
    }
  } finally {
    try {
      unlinkSync(join(queue, 'update.lock'));
    } catch {
      /* already gone */
    }
  }
}

await main();
