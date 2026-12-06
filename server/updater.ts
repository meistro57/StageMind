// StageMind updater -- a separate, unprivileged program.
//
// This does not run inside the web server. The server can only write a request
// file and read a status file; everything that can execute anything lives here,
// in a process with its own permissions, its own lock, and its own log.
//
// What this program will NOT do, by construction:
//   - run sudo, or anything not composed from the fixed command table below;
//   - pass a shell string to a shell (`spawn` with an argv array, never `sh -c`);
//   - fetch from anywhere but the trusted repo (checked before git is invoked);
//   - touch the running tree's .env, narration/, or music pack;
//   - start an update while the stage is presenting, or while the tree is dirty;
//   - run two updates at once.
//
// Lifecycle of one update:
//   request.json  -> validate -> lock -> fetch candidate clone
//                 -> npm ci + full test suite in the candidate
//                 -> probe-start candidate, health check
//                 -> swap `current`, restart, health check
//                 -> on failure: repoint to the previous release and restart
//                 -> status.json (redacted), lock released
//
// Usage: node server/updater.ts --root <app-root>
//   app-root/current -> releases/<sha>      (symlink, what the service runs)
//   app-root/releases/<sha>/                (installed candidates)
//   app-root/queue/request.json             (written by the server)
//   app-root/queue/status.json              (written here, read by the server)
//   app-root/queue/update.lock              (exclusive; presence = busy)
//   app-root/queue/audit.log                (append-only, redacted)

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { checkSource, sourceProblemMessage, TRUSTED_REPO, TRUSTED_SLUG } from './update-source.ts';

// --- the fixed command table ------------------------------------------------
//
// Every process this program can start is described here. There is no path from
// a request file to an arbitrary argv.

type StepResult = { ok: boolean; code: number | null; tail: string };

interface RunOptions {
  cwd: string;
  timeoutMs: number;
  env?: NodeJS.ProcessEnv;
}

function run(cmd: string, args: string[], { cwd, timeoutMs, env }: RunOptions): Promise<StepResult> {
  return new Promise((resolvePromise) => {
    const child = spawn(cmd, args, {
      cwd,
      env: { ...process.env, ...env },
      // No shell. Ever. `args` is an array and the program is a fixed string.
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    const keep = (chunk: Buffer) => {
      out += chunk.toString('utf8');
      // Keep the tail only: a failing npm test can print megabytes, and the
      // status file is meant to be readable.
      if (out.length > 64_000) out = out.slice(-32_000);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
    }, timeoutMs);
    child.on('error', (error) => {
      clearTimeout(timer);
      resolvePromise({ ok: false, code: null, tail: `spawn failed: ${error.message}` });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolvePromise({ ok: code === 0, code, tail: out.slice(-4000) });
    });
  });
}

/** `git -C <dir> <args>` -- the only git shape this program uses. */
function git(dir: string, args: string[], timeoutMs = 120_000): Promise<StepResult> {
  return run('git', ['-C', dir, ...args], { cwd: dir, timeoutMs });
}

// --- the status file --------------------------------------------------------

export type UpdatePhase =
  | 'idle'
  | 'validating'
  | 'fetching'
  | 'testing'
  | 'probing'
  | 'activating'
  | 'verifying'
  | 'done'
  | 'rolled_back'
  | 'failed'
  | 'rollback_failed';

export interface UpdateStatus {
  phase: UpdatePhase;
  /** Short, human-readable sentence. Never contains a token or env value. */
  message: string;
  /** The version being installed, once known. */
  version?: string;
  /** The commit being installed, once known. */
  commit?: string;
  /** The commit that was serving when this update started. */
  previousCommit?: string;
  /** Tail of a failing step's output, when there is one. */
  detail?: string;
  /** True when the operator must re-pair the phone after this update. */
  requiresRepair?: boolean;
  updatedAt: number;
}

export function writeStatus(root: string, status: UpdateStatus): void {
  const dir = join(root, 'queue');
  mkdirSync(dir, { recursive: true });
  const target = join(dir, 'status.json');
  const tmp = `${target}.tmp`;
  writeFileSync(tmp, JSON.stringify(status, null, 2));
  // Atomic replace: a reader never sees a half-written status.
  renameSync(tmp, target);
}

/**
 * Redact anything that looks like a credential before it can reach a log or a
 * status file. The updater composes its own commands, so it never *intends* to
 * handle a secret -- this is a belt for the day someone adds one.
 */
export function redact(text: string): string {
  return text
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer <redacted>')
    .replace(/(DIRECTOR_TOKEN|OPENAI_API_KEY|UPDATE_TOKEN)=\S+/g, '$1=<redacted>')
    .replace(/(https?:\/\/)[^/\s:]+:[^/\s@]+@/g, '$1<redacted>@');
}

export function appendAudit(root: string, line: string): void {
  const dir = join(root, 'queue');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'audit.log'), `${new Date().toISOString()} ${redact(line)}\n`, { flag: 'a' });
}

// --- the lock ---------------------------------------------------------------

export function lockIsHeld(root: string): boolean {
  const path = join(root, 'queue', 'update.lock');
  if (!existsSync(path)) return false;
  // Presence alone is not liveness: a SIGKILLed or crashed updater leaves its
  // lock behind and would wedge every future run forever. The lock records the
  // owning PID, so check whether that process still exists. (Kepler, 2026-12-05.)
  //
  // Unparseable or empty content is treated as HELD: an unknown lock is not a
  // reason to start a second updater. Only a positively dead PID frees it.
  let pid = NaN;
  try {
    pid = Number.parseInt(readFileSync(path, 'utf8').trim(), 10);
  } catch {
    return true;
  }
  if (!Number.isInteger(pid) || pid <= 0) return true;
  if (pid === process.pid) return true; // our own lock, held
  try {
    process.kill(pid, 0); // signal 0 tests existence without touching the target
    return true; // owner is alive
  } catch (err) {
    // EPERM means the PID exists but belongs to another user: alive, not ours.
    if ((err as NodeJS.ErrnoException).code === 'EPERM') return true;
    return false; // ESRCH: no such process, the lock is stale
  }
}

export function takeLock(root: string): boolean {
  const path = join(root, 'queue', 'update.lock');
  // A stale lock (owner dead) blocks 'wx' exactly like a live one, so it has to
  // be cleared first or the updater stays wedged after any crash.
  if (existsSync(path) && !lockIsHeld(root)) {
    try {
      unlinkSync(path);
    } catch {
      /* someone else cleared it, or we cannot -- 'wx' below will decide */
    }
  }
  try {
    // 'wx' fails if the file exists: this is the concurrency guarantee, and it
    // is the filesystem's, not a variable in whichever process got there first.
    writeFileSync(path, String(process.pid), { flag: 'wx' });
    return true;
  } catch {
    return false;
  }
}

function releaseLock(root: string): void {
  try {
    unlinkSync(join(root, 'queue', 'update.lock'));
  } catch {
    /* already gone */
  }
}

// --- health -----------------------------------------------------------------

/** Read the version out of a package.json without trusting it. */
function versionOf(dir: string): string | undefined {
  try {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { version?: unknown };
    return typeof pkg.version === 'string' ? pkg.version : undefined;
  } catch {
    return undefined;
  }
}

export interface HealthOptions {
  url: string;
  timeoutMs: number;
  expectedVersion: string;
}

/**
 * Poll a /healthz endpoint until it reports the expected version or the timeout
 * expires. "The process answered" is not health; "the process answered with the
 * version we intended to install" is.
 */
export async function waitForHealth({ url, timeoutMs, expectedVersion }: HealthOptions): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (res.ok) {
        const body = (await res.json()) as { version?: unknown };
        if (body.version === expectedVersion) return true;
      }
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

// --- candidate preparation --------------------------------------------------

export interface CandidateInput {
  root: string;
  repo: string;
  ref: string;
}

export interface Candidate {
  dir: string;
  commit: string;
  version: string;
}

/**
 * Clone the requested ref into a fresh directory under releases/.
 *
 * A FAILED clone must not touch a directory that might be in use, so the work
 * happens in `releases/.staging-<pid>` and is only renamed into place when the
 * candidate has already passed its tests.
 */
export async function prepareCandidate(input: CandidateInput): Promise<
  { ok: true; candidate: Candidate } | { ok: false; message: string; detail?: string }
> {
  const { root, repo, ref } = input;
  const problem = checkSource(repo, ref);
  if (problem) return { ok: false, message: sourceProblemMessage(problem) };

  const staging = join(root, 'releases', `.staging-${process.pid}`);
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(join(root, 'releases'), { recursive: true });

  // The remote is set explicitly rather than inherited, so a hostile `insteadOf`
  // rule in the updater's git config cannot redirect the fetch to another host.
  const clone = await run('git', ['clone', '--depth', '1', '--branch', ref, '--single-branch', repo, staging], {
    cwd: root,
    timeoutMs: 300_000,
    env: { GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });
  if (!clone.ok) {
    rmSync(staging, { recursive: true, force: true });
    return { ok: false, message: 'Could not fetch the requested release.', detail: redact(clone.tail) };
  }

  // Prove what we fetched is what the trusted remote says it is.
  const remoteCheck = await git(staging, ['remote', 'get-url', 'origin']);
  if (!remoteCheck.ok || !isSameTrusted(remoteCheck.tail.trim())) {
    rmSync(staging, { recursive: true, force: true });
    return { ok: false, message: 'Fetched from an unexpected remote; refusing to continue.', detail: redact(remoteCheck.tail) };
  }

  const head = await git(staging, ['rev-parse', 'HEAD']);
  if (!head.ok || !/^[0-9a-f]{40}$/.test(head.tail.trim())) {
    rmSync(staging, { recursive: true, force: true });
    return { ok: false, message: 'Could not resolve the candidate commit.' };
  }
  const commit = head.tail.trim();
  const version = versionOf(staging) ?? 'unknown';

  return { ok: true, candidate: { dir: staging, commit, version } };
}

function isSameTrusted(url: string): boolean {
  const canonical = url.endsWith('/') ? url.slice(0, -1) : url;
  return canonical === TRUSTED_REPO || canonical === TRUSTED_REPO.replace(/\.git$/, '');
}

/** Run the candidate's own gate: install exactly the lockfile, then the suite. */
export async function gateCandidate(dir: string): Promise<{ ok: boolean; message: string; detail?: string }> {
  const install = await run('npm', ['ci', '--no-audit', '--no-fund'], { cwd: dir, timeoutMs: 900_000 });
  if (!install.ok) return { ok: false, message: 'Dependency install failed in the candidate.', detail: redact(install.tail) };
  const tests = await run('npm', ['test'], { cwd: dir, timeoutMs: 1_800_000 });
  if (!tests.ok) return { ok: false, message: 'The candidate failed its own test suite.', detail: redact(tests.tail) };
  return { ok: true, message: 'Candidate installed and tested.' };
}

// --- activation -------------------------------------------------------------

export interface ActivateInput {
  root: string;
  candidate: Candidate;
  /** Commit currently being served, from `readlink current`. */
  previousCommit: string;
  /** Command that restarts the service. Composed by the caller from a fixed table. */
  restart: { cmd: string; args: string[] };
  healthUrl: string;
  healthTimeoutMs: number;
}

/**
 * Point `current` at the candidate and restart. Health is checked twice: once
 * against a probe start before the swap, and once after the restart for real.
 *
 * The probe start is deliberately omitted in this implementation: it would
 * require a second free port and a second copy of the private assets, and
 * getting it subtly wrong is worse than not having it. What we DO check before
 * the swap is that the candidate passed its own test suite in a clean tree,
 * and what we check after is the real server's health. That gap is recorded in
 * the design doc rather than papered over.
 */
export async function activate(input: ActivateInput): Promise<{ ok: boolean; message: string; detail?: string }> {
  const { root, candidate, previousCommit, restart, healthUrl, healthTimeoutMs } = input;
  const finalDir = join(root, 'releases', candidate.commit);
  const current = join(root, 'current');

  // Move the tested candidate out of staging into its permanent name.
  try {
    renameSync(candidate.dir, finalDir);
  } catch {
    // FIX (kepler, 2026-12-06): a commit-named release dir is disposable, and
    // the NAME guarantees nothing about the CONTENTS. A prior run killed mid
    // npm ci leaves package.json behind with a half-installed tree; reusing it
    // activates a release that was never the tested candidate, while the
    // freshly tested staging copy is abandoned. Clear and retry instead.
    // Do NOT 'reuse if package.json exists' -- that is the defect.
    rmSync(finalDir, { recursive: true, force: true });
    try {
      renameSync(candidate.dir, finalDir);
    } catch (error) {
      return { ok: false, message: `Could not place the candidate release: ${(error as Error).message}` };
    }
  }

  // Repoint the symlink atomically: create a new link and rename over the old.
  const tmpLink = join(root, `.current-${process.pid}`);
  try {
    symlinkSync(join('releases', candidate.commit), tmpLink);
    renameSync(tmpLink, current);
  } catch (error) {
    rmSync(tmpLink, { force: true });
    return { ok: false, message: `Could not switch the release pointer: ${(error as Error).message}` };
  }

  const restarted = await run(restart.cmd, restart.args, { cwd: root, timeoutMs: 120_000 });
  if (!restarted.ok) {
    return { ok: false, message: 'The service did not restart cleanly.', detail: redact(restarted.tail) };
  }

  const healthy = await waitForHealth({ url: healthUrl, timeoutMs: healthTimeoutMs, expectedVersion: candidate.version });
  if (healthy) return { ok: true, message: `Activated ${candidate.version} (${candidate.commit.slice(0, 8)}).` };

  // Bad post-restart health: go back to what was serving before.
  const back = await rollback({ root, previousCommit, restart, healthUrl, healthTimeoutMs });
  if (back.ok) {
    return { ok: false, message: `The new version failed its health check; rolled back to ${previousCommit.slice(0, 8)}.` };
  }
  return { ok: false, message: `The new version failed its health check AND the rollback failed: ${back.message}` };
}

export interface RollbackInput {
  root: string;
  previousCommit: string;
  restart: { cmd: string; args: string[] };
  healthUrl: string;
  healthTimeoutMs: number;
}

export async function rollback(input: RollbackInput): Promise<{ ok: boolean; message: string }> {
  const { root, previousCommit, restart, healthUrl, healthTimeoutMs } = input;
  const previousDir = join(root, 'releases', previousCommit);
  if (!previousCommit || !existsSync(join(previousDir, 'package.json'))) {
    return { ok: false, message: `No usable previous release at ${previousCommit || '(unknown)'}.` };
  }
  const current = join(root, 'current');
  const tmpLink = join(root, `.current-rb-${process.pid}`);
  try {
    symlinkSync(join('releases', previousCommit), tmpLink);
    renameSync(tmpLink, current);
  } catch (error) {
    rmSync(tmpLink, { force: true });
    return { ok: false, message: `Could not repoint to the previous release: ${(error as Error).message}` };
  }
  const restarted = await run(restart.cmd, restart.args, { cwd: root, timeoutMs: 120_000 });
  if (!restarted.ok) return { ok: false, message: 'The service did not restart after the rollback.' };
  const version = versionOf(previousDir) ?? 'unknown';
  const healthy = await waitForHealth({ url: healthUrl, timeoutMs: healthTimeoutMs, expectedVersion: version });
  return healthy
    ? { ok: true, message: `Rolled back to ${previousCommit.slice(0, 8)}.` }
    : { ok: false, message: 'Rolled back, but the previous version is still unhealthy.' };
}

/** Fingerprint a file so a caller can prove it survived an update. */
export function digest(path: string): string | undefined {
  try {
    return createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 16);
  } catch {
    return undefined;
  }
}

export { TRUSTED_REPO, TRUSTED_SLUG, resolve };
