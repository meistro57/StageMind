// Ambient score: a single looping bed asset, and nothing more.
//
// What this is NOT, deliberately:
//   - not a second playback owner. Both streams are played by the audience
//     client that already owns narration; the server only names a file.
//   - not narration. It does not advance slides, duck by index, or respond to
//     per-slide commands. It is a continuous bed for the whole show.
//
// The security shape is copied deliberately from narration.ts, because the
// threat is identical: a manifest is a file that can name other files.
//   - resolved against ONE configured directory, never a URL
//   - the resolved path must stay inside that directory (traversal refused)
//   - only an explicit extension allowlist is served
//   - a missing manifest is "unavailable", not a crash: slides and narration
//     must keep working on a machine with no score installed, which is the
//     normal state before someone copies the pack across.

import { readFile, stat } from 'node:fs/promises';
import { resolve, sep, extname } from 'node:path';

const ALLOWED_EXTENSIONS = new Set(['.wav', '.mp3', '.m4a', '.ogg', '.opus']);

export interface MusicManifest {
  /** Manifest-relative filename of the looping bed. */
  file?: string;
  /** Initial operator volume 0..1. The client clamps regardless. */
  volume?: number;
  /** Optional human label shown on the director console. */
  label?: string;
}

export type MusicLoad =
  | { ok: true; manifest: MusicManifest; dir: string }
  | { ok: false; reason: 'absent' | 'malformed' | 'not_a_directory'; detail: string; dir: string };

/**
 * Read `music.json` from the narration directory.
 *
 * The score lives beside the clips because both are private show assets with
 * the same gitignore posture; keeping them in one operator-installed directory
 * means there is one path to copy onto the audience machine, not two.
 */
export async function loadMusic(dir: string): Promise<MusicLoad> {
  const manifestPath = resolve(dir, 'music.json');
  let raw: string;
  try {
    raw = await readFile(manifestPath, 'utf8');
  } catch {
    return { ok: false, reason: 'absent', detail: 'No music.json in the narration directory.', dir };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, reason: 'malformed', detail: 'music.json is not valid JSON.', dir };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, reason: 'malformed', detail: 'music.json must be an object.', dir };
  }
  const obj = parsed as Record<string, unknown>;
  const manifest: MusicManifest = {};
  if (typeof obj.file === 'string' && obj.file.length > 0) manifest.file = obj.file;
  if (typeof obj.volume === 'number' && Number.isFinite(obj.volume)) {
    manifest.volume = Math.min(1, Math.max(0, obj.volume));
  }
  if (typeof obj.label === 'string' && obj.label.length > 0) manifest.label = obj.label.slice(0, 80);
  if (!manifest.file) {
    return { ok: false, reason: 'malformed', detail: 'music.json must name a "file".', dir };
  }
  return { ok: true, manifest, dir };
}

/**
 * Resolve a manifest filename to a safe absolute path, or explain why not.
 * Same contract as narration: the check is on the RESOLVED path.
 */
export function resolveMusic(dir: string, file: string): { ok: true; path: string } | { ok: false; reason: string } {
  if (typeof file !== 'string' || file.length === 0) return { ok: false, reason: 'empty filename' };
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(file)) return { ok: false, reason: 'URL is not a filename' };
  const ext = extname(file).toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(ext)) return { ok: false, reason: `extension ${ext || '(none)'} is not served` };
  const root = resolve(dir);
  const target = resolve(root, file);
  if (target !== root && !target.startsWith(root + sep)) return { ok: false, reason: 'outside the music directory' };
  return { ok: true, path: target };
}

/** Confirm the resolved bed is a readable regular file. */
export async function musicExists(path: string): Promise<boolean> {
  try {
    const info = await stat(path);
    return info.isFile() && info.size > 0;
  } catch {
    return false;
  }
}

/** MIME type for the bed. The pack ships WAV; the others are accepted for flexibility. */
export function musicContentType(file: string): string {
  switch (extname(file).toLowerCase()) {
    case '.wav': return 'audio/wav';
    case '.mp3': return 'audio/mpeg';
    case '.m4a': return 'audio/mp4';
    case '.ogg': case '.opus': return 'audio/ogg';
    default: return 'application/octet-stream';
  }
}
