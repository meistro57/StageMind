// Scripted narration: a per-slide audio asset map, and nothing more.
//
// What this is NOT, deliberately:
//   - not GPT-Live conversation. That is the live voice bench, a different
//     feature with a different failure mode.
//   - not autonomous control. Playing a clip never advances a slide. The
//     director moves the deck; audio follows. If narration could drive
//     navigation, a corrupted manifest would be a runaway presentation.
//
// Security shape, because a manifest is a file that can name other files:
//   - assets are resolved against ONE configured directory, never a URL
//   - the resolved path must stay inside that directory (traversal refused)
//   - only an explicit extension allowlist is served
//   - a missing or malformed manifest is an empty map, not a crash: slides
//     must keep working when the audio pack is absent, which is the normal
//     state on a machine where no clips have been rendered yet.

import { readFile, stat } from 'node:fs/promises';
import { resolve, sep, extname, basename } from 'node:path';

/** Extensions the browser can actually play, and that we are willing to serve. */
const ALLOWED_EXTENSIONS = new Set(['.wav', '.mp3', '.m4a', '.ogg', '.opus']);

export interface NarrationTrack {
  /** Manifest-relative filename. Never an absolute path or a URL. */
  file: string;
  /** Optional human label shown on the director console. */
  label?: string;
}

export interface NarrationManifest {
  /** Keyed by slide index as a string, because JSON objects have string keys. */
  slides: Record<string, NarrationTrack>;
}

export type NarrationLoad =
  | { ok: true; manifest: NarrationManifest; dir: string }
  | { ok: false; reason: 'absent' | 'malformed' | 'not_a_directory'; detail: string; dir: string };

/**
 * Read the manifest. Absence is a normal outcome, not an error worth shouting
 * about: Mark's laptop will usually have no clips until someone renders them.
 */
export async function loadNarration(dir: string): Promise<NarrationLoad> {
  const manifestPath = resolve(dir, 'narration.json');
  let raw: string;
  try {
    raw = await readFile(manifestPath, 'utf8');
  } catch {
    return { ok: false, reason: 'absent', detail: 'No narration.json in the narration directory.', dir };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, reason: 'malformed', detail: 'narration.json is not valid JSON.', dir };
  }
  const slides = (parsed as { slides?: unknown })?.slides;
  if (!slides || typeof slides !== 'object' || Array.isArray(slides)) {
    return { ok: false, reason: 'malformed', detail: 'narration.json must have a "slides" object.', dir };
  }

  const clean: Record<string, NarrationTrack> = {};
  for (const [key, value] of Object.entries(slides as Record<string, unknown>)) {
    if (!/^\d+$/.test(key)) continue; // not a slide index; ignore rather than guess
    const file = (value as { file?: unknown })?.file;
    if (typeof file !== 'string' || file.length === 0) continue;
    const track: NarrationTrack = { file };
    const label = (value as { label?: unknown })?.label;
    if (typeof label === 'string' && label.length > 0) track.label = label.slice(0, 80);
    clean[key] = track;
  }
  return { ok: true, manifest: { slides: clean }, dir };
}

/**
 * Resolve a manifest filename to a safe absolute path, or explain why not.
 *
 * The check is done on the RESOLVED path and compared with the directory plus a
 * separator, so `/audio/../../etc/passwd` and an absolute `/etc/passwd` are both
 * refused rather than merely discouraged. Symlinks are not followed for the
 * containment decision; the caller serves by opening this exact path.
 */
export function resolveTrack(
  dir: string,
  file: string,
): { ok: true; path: string } | { ok: false; reason: 'traversal' | 'extension' | 'absolute' } {
  if (file.includes('\0')) return { ok: false, reason: 'traversal' };
  // A backslash is a path separator on Windows and a legal filename character
  // on POSIX. Refusing it outright keeps the rule the same on every serving
  // host instead of silently depending on which OS is running -- a pack that
  // is safe on Linux must not become an escape when served from Windows.
  if (file.includes('\\')) {
    return { ok: false, reason: 'traversal' };
  }
  if (file.startsWith('/') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(file)) {
    // Absolute path, or anything that looks like a URL scheme (http:, data:).
    return { ok: false, reason: 'absolute' };
  }
  const ext = extname(file).toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(ext)) return { ok: false, reason: 'extension' };

  const base = resolve(dir);
  const target = resolve(base, file);
  if (target !== base && !target.startsWith(base + sep)) {
    return { ok: false, reason: 'traversal' };
  }
  return { ok: true, path: target };
}

/** What the director and the audience client are told about narration. */
export interface NarrationInfo {
  enabled: boolean;
  /** Slide index -> public URL the audience laptop may fetch. */
  slides: Record<string, { url: string; label?: string }>;
  /** Set when enabled but something is wrong; the director UI shows this. */
  problem?: string;
}

/**
 * Build the client-facing view. `audioUrl` maps a slide index to its served URL,
 * which the HTTP layer owns -- this module must not invent routes.
 */
export async function narrateInfo(
  dir: string,
  audioUrl: (slide: string) => string,
): Promise<NarrationInfo> {
  const loaded = await loadNarration(dir);
  if (!loaded.ok) {
    return { enabled: false, slides: {}, problem: loaded.detail };
  }

  const slides: Record<string, { url: string; label?: string }> = {};
  const problems: string[] = [];
  for (const [index, track] of Object.entries(loaded.manifest.slides)) {
    const safe = resolveTrack(loaded.dir, track.file);
    if (!safe.ok) {
      // A bad entry is reported, never silently served or silently dropped.
      problems.push(`slide ${index}: ${track.file} (${safe.reason})`);
      continue;
    }
    try {
      const info = await stat(safe.path);
      if (!info.isFile()) {
        problems.push(`slide ${index}: ${track.file} is not a file`);
        continue;
      }
    } catch {
      problems.push(`slide ${index}: ${track.file} is listed but not present`);
      continue;
    }
    slides[index] = track.label ? { url: audioUrl(index), label: track.label } : { url: audioUrl(index) };
  }

  const info: NarrationInfo = { enabled: Object.keys(slides).length > 0, slides };
  if (problems.length > 0) info.problem = problems.join('; ');
  return info;
}

/** Exported for tests: the name a served file must have, with no directory part. */
export function servedName(path: string): string {
  return basename(path);
}
