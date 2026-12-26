import { createHash, randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, isAbsolute, join, normalize, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { finished } from 'node:stream/promises';
import { preflightProduction, resolveProductionAsset, type Production, type PreflightResult } from './production.ts';
import { sanitizeStudioForExport, type StudioConfig } from './studio-schema.ts';
import { sanitizeNodeGraphForExport } from './node-composer.ts';
import type { ProductionRuntime } from './production-runtime.ts';

const nodeRequire = createRequire(import.meta.url);
const yauzl = nodeRequire('yauzl') as typeof import('yauzl');
const yazl = nodeRequire('yazl') as typeof import('yazl');

export const CARTRIDGE_FORMAT = 'stagemind.cartridge';
export const CARTRIDGE_VERSION = 1;

export interface CartridgeLimits {
  maxArchiveBytes: number;
  maxUncompressedBytes: number;
  maxFileBytes: number;
  maxEntries: number;
  maxPathLength: number;
  maxCompressionRatio: number;
}

export const DEFAULT_CARTRIDGE_LIMITS: CartridgeLimits = {
  maxArchiveBytes: 64 * 1024 * 1024,
  maxUncompressedBytes: 128 * 1024 * 1024,
  maxFileBytes: 32 * 1024 * 1024,
  maxEntries: 500,
  maxPathLength: 200,
  maxCompressionRatio: 100,
};

export type CartridgeFindingCode =
  | 'archive.too_large'
  | 'archive.invalid'
  | 'archive.encrypted'
  | 'archive.unsupported_compression'
  | 'archive.duplicate_entry'
  | 'archive.unsafe_path'
  | 'archive.symlink'
  | 'archive.special_file'
  | 'archive.nested_archive'
  | 'archive.unsupported_entry'
  | 'archive.entry_too_large'
  | 'archive.total_too_large'
  | 'archive.compression_ratio'
  | 'archive.missing_manifest'
  | 'archive.missing_metadata'
  | 'metadata.invalid'
  | 'metadata.checksum_missing'
  | 'metadata.checksum_mismatch'
  | 'metadata.extra_entry'
  | 'production.invalid'
  | 'asset.missing'
  | 'conflict.exists'
  | 'conflict.active'
  | 'conflict.revision'
  | 'install.failed'
  | 'export.failed';

export interface CartridgeFinding {
  code: CartridgeFindingCode;
  message: string;
}

export interface CartridgeMetadata {
  format: typeof CARTRIDGE_FORMAT;
  version: typeof CARTRIDGE_VERSION;
  exportedAt: string;
  productionId: string;
  productionRevision: number;
  privateContent: 'included' | 'excluded';
  checksums: Record<string, string>;
}

export interface CartridgePreview {
  previewId: string;
  summary: {
    id: string;
    revision: number;
    title: string;
    sceneCount: number;
    mediaCount: number;
    referenceCount: number;
    visualCount: number;
    cueCount: number;
    remoteButtonCount: number;
    bytes: number;
  };
  privateMaterial: {
    briefing: boolean;
    directorNotes: boolean;
    sceneNotes: number;
    included: boolean;
  };
  warnings: string[];
  conflict: {
    exists: boolean;
    active: boolean;
    installedRevision: number | null;
  };
}

export type PreviewResult =
  | { ok: true; preview: CartridgePreview }
  | { ok: false; findings: CartridgeFinding[] };

export interface InstallChoices {
  conflict?: 'reject' | 'new-id' | 'replace';
  newId?: string;
  confirmReplace?: boolean;
}

export type InstallResult =
  | {
      ok: true;
      installed: { id: string; revision: number; directory: string };
      backup?: string;
    }
  | { ok: false; findings: CartridgeFinding[] };

export interface ExportResult {
  ok: true;
  path: string;
  filename: string;
  cleanup: () => Promise<void>;
}

export interface CartridgeService {
  previewBuffer(buffer: Buffer): Promise<PreviewResult>;
  install(previewId: string, choices: InstallChoices): Promise<InstallResult>;
  cancel(previewId: string): Promise<void>;
  exportProduction(id: string, includePrivate: boolean): Promise<ExportResult | { ok: false; findings: CartridgeFinding[] }>;
  listPreviews(): string[];
}

interface PreviewRecord {
  id: string;
  stagingDir: string;
  zipPath: string;
  production: Production;
  manifest: Record<string, unknown>;
  metadata: CartridgeMetadata;
  createdAt: number;
  bytes: number;
}

const RESERVED = new Set(['production.json', 'cartridge.json']);
const ALLOWED_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif',
  '.mp3', '.wav', '.ogg', '.m4a', '.aac', '.flac', '.opus',
  '.mp4', '.webm', '.mov',
  '.json', '.md', '.txt', '.csv', '.pdf',
]);
const NESTED_ARCHIVE_EXTENSIONS = ['.zip', '.stagemind', '.tar', '.gz', '.tgz', '.bz2', '.xz', '.7z', '.rar'];

function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

export function isSafeCartridgeEntryPath(name: string, limits: CartridgeLimits = DEFAULT_CARTRIDGE_LIMITS): boolean {
  return isSafeEntryPath(name, limits);
}

function isSafeEntryPath(name: string, limits: CartridgeLimits): boolean {
  if (typeof name !== 'string' || name.length === 0 || name.length > limits.maxPathLength) return false;
  if (name.includes(String.fromCharCode(0)) || name.includes(String.fromCharCode(92)) || name.startsWith('/') || isAbsolute(name)) return false;
  if (normalize(name).split('/').some((part) => part === '..')) return false;
  if (normalize(name) !== name) return false;
  return true;
}

function extensionOf(name: string): string {
  const base = basename(name).toLowerCase();
  const index = base.lastIndexOf('.');
  return index === -1 ? '' : base.slice(index);
}

function entryAllowed(name: string): boolean {
  if (RESERVED.has(name)) return true;
  const extension = extensionOf(name);
  if (NESTED_ARCHIVE_EXTENSIONS.includes(extension)) return false;
  return ALLOWED_EXTENSIONS.has(extension);
}

function samePathInside(root: string, candidate: string): boolean {
  const base = resolve(root);
  const target = resolve(candidate);
  return target === base || target.startsWith(base + sep);
}

function modeIsRegular(mode: number): boolean {
  const type = mode & 0o170000;
  return type === 0 || type === 0o100000 || type === 0o040000;
}

function modeIsSymlink(mode: number): boolean {
  return (mode & 0o170000) === 0o120000;
}

async function readEntryBuffer(zip: import('yauzl').ZipFile, entry: import('yauzl').Entry, maxFileBytes: number): Promise<Buffer> {
  return new Promise((resolveBuffer, reject) => {
    zip.openReadStream(entry, (error, stream) => {
      if (error || !stream) {
        reject(error ?? new Error('entry stream unavailable'));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      stream.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxFileBytes) {
          stream.destroy();
          reject(new Error('entry exceeds per-file limit'));
          return;
        }
        chunks.push(chunk);
      });
      stream.on('error', reject);
      stream.on('end', () => resolveBuffer(Buffer.concat(chunks)));
    });
  });
}

function openZip(buffer: Buffer, options: import('yauzl').Options): Promise<import('yauzl').ZipFile> {
  return new Promise((resolveZip, reject) => {
    yauzl.fromBuffer(buffer, options, (error, zip) => {
      if (error || !zip) reject(error ?? new Error('zip could not be opened'));
      else resolveZip(zip);
    });
  });
}

async function extractCartridge(
  zipBuffer: Buffer,
  stagingDir: string,
  limits: CartridgeLimits,
): Promise<{ ok: true; files: Map<string, string> } | { ok: false; findings: CartridgeFinding[] }> {
  const findings: CartridgeFinding[] = [];
  const files = new Map<string, string>();
  let total = 0;
  let entries = 0;
  const seen = new Set<string>();

  let zip: import('yauzl').ZipFile;
  try {
    zip = await openZip(zipBuffer, { lazyEntries: true, validateEntrySizes: true, strictFileNames: true });
  } catch {
    return { ok: false, findings: [{ code: 'archive.invalid', message: 'The upload is not a readable ZIP archive.' }] };
  }

  try {
    await new Promise<void>((resolveDone, rejectDone) => {
      let pending = Promise.resolve();
      zip.on('entry', (entry: import('yauzl').Entry) => {
        pending = pending
          .then(async () => {
            entries += 1;
            if (entries > limits.maxEntries) throw new Error('too many entries');
            const name = entry.fileName;
            if (name.endsWith('/')) {
              if (entry.uncompressedSize !== 0) throw new Error('directory entry has content');
              zip.readEntry();
              return;
            }
            if (!isSafeEntryPath(name, limits)) {
              findings.push({ code: 'archive.unsafe_path', message: `Unsafe archive path: ${name}` });
              throw new Error('unsafe path');
            }
            const lower = name.toLowerCase();
            if (seen.has(lower)) {
              findings.push({ code: 'archive.duplicate_entry', message: `Duplicate archive entry: ${name}` });
              throw new Error('duplicate entry');
            }
            seen.add(lower);
            if (!entryAllowed(name)) {
              const extension = extensionOf(name);
              findings.push({
                code: NESTED_ARCHIVE_EXTENSIONS.includes(extension) ? 'archive.nested_archive' : 'archive.unsupported_entry',
                message: `Unsupported archive entry: ${name}`,
              });
              throw new Error('unsupported entry');
            }
            if ((entry.generalPurposeBitFlag & 0x1) !== 0) {
              findings.push({ code: 'archive.encrypted', message: `Encrypted entry is not allowed: ${name}` });
              throw new Error('encrypted entry');
            }
            if (entry.compressionMethod !== 0 && entry.compressionMethod !== 8) {
              findings.push({ code: 'archive.unsupported_compression', message: `Unsupported compression method for ${name}` });
              throw new Error('unsupported compression');
            }
            const mode = (entry.externalFileAttributes >>> 16) & 0xffff;
            if (modeIsSymlink(mode)) {
              findings.push({ code: 'archive.symlink', message: `Symlink entry is not allowed: ${name}` });
              throw new Error('symlink entry');
            }
            if (mode !== 0 && !modeIsRegular(mode)) {
              findings.push({ code: 'archive.special_file', message: `Special file entry is not allowed: ${name}` });
              throw new Error('special file entry');
            }
            if (entry.uncompressedSize > limits.maxFileBytes) {
              findings.push({ code: 'archive.entry_too_large', message: `${name} exceeds the per-file limit.` });
              throw new Error('entry too large');
            }
            total += entry.uncompressedSize;
            if (total > limits.maxUncompressedBytes) {
              findings.push({ code: 'archive.total_too_large', message: 'The archive exceeds the uncompressed size limit.' });
              throw new Error('total too large');
            }
            if (entry.compressedSize > 0 && entry.uncompressedSize / entry.compressedSize > limits.maxCompressionRatio) {
              findings.push({ code: 'archive.compression_ratio', message: `${name} exceeds the compression ratio limit.` });
              throw new Error('compression ratio');
            }
            const buffer = await readEntryBuffer(zip, entry, limits.maxFileBytes);
            if (buffer.length !== entry.uncompressedSize) throw new Error('entry size mismatch');
            const target = resolve(stagingDir, name);
            if (!samePathInside(stagingDir, target)) {
              findings.push({ code: 'archive.unsafe_path', message: `Unsafe archive path: ${name}` });
              throw new Error('unsafe path');
            }
            await mkdir(dirname(target), { recursive: true, mode: 0o700 });
            await writeFile(target, buffer, { mode: 0o600 });
            files.set(name, sha256(buffer));
            zip.readEntry();
          })
          .catch(rejectDone);
      });
      zip.on('end', () => pending.then(resolveDone).catch(rejectDone));
      zip.on('error', rejectDone);
      zip.readEntry();
    });
  } catch (error) {
    if (findings.length === 0) {
      const message = (error as Error).message;
      const code: CartridgeFindingCode =
        message === 'too many entries'
          ? 'archive.invalid'
          : message === 'entry exceeds per-file limit'
            ? 'archive.entry_too_large'
            : 'archive.invalid';
      findings.push({ code, message: `The archive could not be read: ${message}` });
    }
  }
  if (findings.length > 0) return { ok: false, findings };
  return { ok: true, files };
}

function parseMetadata(raw: unknown): CartridgeMetadata | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (record.format !== CARTRIDGE_FORMAT || record.version !== CARTRIDGE_VERSION) return null;
  if (typeof record.productionId !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(record.productionId)) return null;
  if (!Number.isInteger(record.productionRevision) || Number(record.productionRevision) < 1) return null;
  if (record.privateContent !== 'included' && record.privateContent !== 'excluded') return null;
  if (typeof record.checksums !== 'object' || record.checksums === null || Array.isArray(record.checksums)) return null;
  const checksums: Record<string, string> = {};
  for (const [key, value] of Object.entries(record.checksums as Record<string, unknown>)) {
    if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) return null;
    checksums[key] = value;
  }
  return {
    format: CARTRIDGE_FORMAT,
    version: CARTRIDGE_VERSION,
    exportedAt: typeof record.exportedAt === 'string' ? record.exportedAt : '',
    productionId: record.productionId,
    productionRevision: Number(record.productionRevision),
    privateContent: record.privateContent,
    checksums,
  };
}

function privateMaterialOf(manifest: Record<string, unknown>): CartridgePreview['privateMaterial'] {
  const scenes = Array.isArray(manifest.scenes) ? manifest.scenes : [];
  const sceneNotes = scenes.filter((scene) => typeof scene === 'object' && scene !== null && typeof (scene as { notes?: unknown }).notes === 'string' && (scene as { notes: string }).notes.trim() !== '').length;
  return {
    briefing: typeof manifest.briefing === 'string' && manifest.briefing.trim() !== '',
    directorNotes: typeof manifest.directorNotes === 'string' && manifest.directorNotes.trim() !== '',
    sceneNotes,
    included: true,
  };
}

function sanitiseManifest(manifest: Record<string, unknown>): Record<string, unknown> {
  const next = JSON.parse(JSON.stringify(manifest)) as Record<string, unknown>;
  delete next.briefing;
  delete next.directorNotes;
  if (Array.isArray(next.scenes)) {
    next.scenes = next.scenes.map((scene) => {
      if (typeof scene !== 'object' || scene === null) return scene;
      const copy = { ...(scene as Record<string, unknown>) };
      delete copy.notes;
      return copy;
    });
  }
  if (next.studio && typeof next.studio === 'object' && !Array.isArray(next.studio)) {
    const sanitized = sanitizeStudioForExport(next.studio as StudioConfig);
    if (sanitized) next.studio = sanitized as unknown as Record<string, unknown>;
  }
  if (next.nodeGraph !== undefined) {
    next.nodeGraph = sanitizeNodeGraphForExport(next.nodeGraph);
  }
  return next;
}

function manifestAssets(manifest: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const key of ['media', 'references']) {
    const value = manifest[key];
    if (!Array.isArray(value)) continue;
    for (const entry of value) if (typeof entry === 'string' && entry) out.push(entry);
  }
  // Mission 025 audio assets live in audio.assets[].file. Package them even
  // when a manifest omitted the duplicate media entry; older cartridges with
  // no audio block produce the exact same file list as before.
  const audio = manifest.audio;
  if (audio && typeof audio === 'object' && !Array.isArray(audio)) {
    const assets = (audio as { assets?: unknown }).assets;
    if (Array.isArray(assets)) {
      for (const entry of assets) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
        const file = (entry as { file?: unknown }).file;
        if (typeof file === 'string' && file) out.push(file);
      }
    }
  }
  if (Array.isArray(manifest.scenes)) {
    for (const scene of manifest.scenes) {
      const narrationAudio = scene && typeof scene === 'object' ? (scene as { narration?: { audio?: unknown } }).narration?.audio : null;
      if (typeof narrationAudio === 'string' && narrationAudio) out.push(narrationAudio);
    }
  }
  return [...new Set(out)];
}

async function exists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

export function createCartridgeService(options: {
  productionsDir: string;
  runtime: ProductionRuntime;
  limits?: Partial<CartridgeLimits>;
  now?: () => number;
  random?: (size: number) => Buffer;
  renameImpl?: typeof rename;
}): CartridgeService {
  const limits = { ...DEFAULT_CARTRIDGE_LIMITS, ...options.limits };
  const now = options.now ?? Date.now;
  const random = options.random ?? randomBytes;
  const renameImpl = options.renameImpl ?? rename;
  const stagingRoot = join(options.productionsDir, '.staging');
  const previews = new Map<string, PreviewRecord>();

  const prune = async () => {
    const cutoff = now() - 10 * 60 * 1000;
    for (const [id, record] of previews) {
      if (record.createdAt >= cutoff) continue;
      previews.delete(id);
      await rm(record.stagingDir, { recursive: true, force: true }).catch(() => undefined);
      await rm(record.zipPath, { force: true }).catch(() => undefined);
    }
    while (previews.size >= 3) {
      const oldest = [...previews.values()].sort((a, b) => a.createdAt - b.createdAt)[0];
      if (!oldest) break;
      previews.delete(oldest.id);
      await rm(oldest.stagingDir, { recursive: true, force: true }).catch(() => undefined);
      await rm(oldest.zipPath, { force: true }).catch(() => undefined);
    }
  };

  const previewBuffer = async (buffer: Buffer): Promise<PreviewResult> => {
    await prune();
    if (buffer.length > limits.maxArchiveBytes) {
      return { ok: false, findings: [{ code: 'archive.too_large', message: 'The upload exceeds the archive size limit.' }] };
    }
    const previewId = random(12).toString('hex');
    const zipPath = join(stagingRoot, `${previewId}.zip`);
    const stagingDir = join(stagingRoot, previewId);
    await mkdir(stagingRoot, { recursive: true, mode: 0o700 });
    await writeFile(zipPath, buffer, { mode: 0o600 });
    let keep = false;
    try {
      const extracted = await extractCartridge(buffer, stagingDir, limits);
      if (!extracted.ok) {
        await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
        await rm(zipPath, { force: true }).catch(() => undefined);
        return extracted;
      }
      const productionPath = join(stagingDir, 'production.json');
      const metadataPath = join(stagingDir, 'cartridge.json');
      if (!(await exists(productionPath))) {
        return { ok: false, findings: [{ code: 'archive.missing_manifest', message: 'The cartridge has no production.json.' }] };
      }
      if (!(await exists(metadataPath))) {
        return { ok: false, findings: [{ code: 'archive.missing_metadata', message: 'The cartridge has no cartridge.json.' }] };
      }
      let manifest: Record<string, unknown>;
      try {
        const parsed = JSON.parse(await readFile(productionPath, 'utf8')) as unknown;
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('manifest is not an object');
        manifest = parsed as Record<string, unknown>;
      } catch {
        return { ok: false, findings: [{ code: 'metadata.invalid', message: 'production.json is not a JSON object.' }] };
      }
      let metadata: CartridgeMetadata | null;
      try {
        metadata = parseMetadata(JSON.parse(await readFile(metadataPath, 'utf8')));
      } catch {
        metadata = null;
      }
      if (!metadata) {
        return { ok: false, findings: [{ code: 'metadata.invalid', message: 'cartridge.json is not valid cartridge metadata.' }] };
      }
      const findings: CartridgeFinding[] = [];
      if (metadata.productionId !== manifest.id) {
        findings.push({ code: 'metadata.invalid', message: 'cartridge.json productionId does not match production.json id.' });
      }
      if (metadata.productionRevision !== manifest.revision) {
        findings.push({ code: 'metadata.invalid', message: 'cartridge.json productionRevision does not match production.json revision.' });
      }
      const assets = manifestAssets(manifest);
      const requiredChecksums = new Set(['production.json', ...assets]);
      for (const file of requiredChecksums) {
        if (!metadata.checksums[file]) {
          findings.push({ code: 'metadata.checksum_missing', message: `Missing checksum for ${file}.` });
          continue;
        }
        const actual = extracted.files.get(file);
        if (!actual) {
          findings.push({ code: 'asset.missing', message: `Packaged file is missing: ${file}` });
          continue;
        }
        if (actual !== metadata.checksums[file]) {
          findings.push({ code: 'metadata.checksum_mismatch', message: `Checksum mismatch for ${file}.` });
        }
      }
      for (const file of extracted.files.keys()) {
        if (file === 'cartridge.json' || file === 'production.json') continue;
        if (!requiredChecksums.has(file)) {
          findings.push({ code: 'metadata.extra_entry', message: `Unlisted package entry: ${file}` });
        }
      }
      const privateMaterial = privateMaterialOf(manifest);
      if (metadata.privateContent === 'excluded') {
        privateMaterial.included = false;
        if (privateMaterial.briefing || privateMaterial.directorNotes || privateMaterial.sceneNotes > 0) {
          findings.push({ code: 'metadata.invalid', message: 'Private material is present but marked excluded.' });
        }
      }
      if (findings.length > 0) return { ok: false, findings };
      const preflight: PreflightResult = await preflightProduction(manifest, stagingDir, {
        exists: (file) => exists(resolveProductionAsset(stagingDir, file) ?? join(stagingDir, '__missing__')),
      });
      if (!preflight.ok || !preflight.production) {
        return {
          ok: false,
          findings: preflight.findings.map((finding) => ({
            code: 'production.invalid' as const,
            message: `${finding.code}: ${finding.message}`,
          })),
        };
      }
      const installedPath = join(options.productionsDir, preflight.production.id);
      const installed = await exists(join(installedPath, 'production.json'));
      let installedRevision: number | null = null;
      if (installed) {
        try {
          const existing = JSON.parse(await readFile(join(installedPath, 'production.json'), 'utf8')) as { revision?: unknown };
          installedRevision = Number.isInteger(existing.revision) ? Number(existing.revision) : null;
        } catch {
          installedRevision = null;
        }
      }
      const active = options.runtime.active()?.id === preflight.production.id;
      const activeRevision = options.runtime.active()?.revision ?? null;
      const summary = {
        id: preflight.production.id,
        revision: preflight.production.revision,
        title: preflight.production.title,
        sceneCount: preflight.production.scenes.length,
        mediaCount: manifestAssets(manifest).filter((file) => !Array.isArray(manifest.references) || !(manifest.references as unknown[]).includes(file)).length,
        referenceCount: (manifest.references as unknown[] | undefined)?.length ?? 0,
        visualCount: preflight.production.visuals.length,
        cueCount: preflight.production.cues.length,
        remoteButtonCount: preflight.production.remoteLayout.buttons.length,
        bytes: buffer.length,
      };
      const preview: CartridgePreview = {
        previewId,
        summary,
        privateMaterial,
        warnings: [
          ...(privateMaterial.briefing || privateMaterial.directorNotes || privateMaterial.sceneNotes > 0
            ? ['This cartridge contains authored private material (briefing, director notes or scene notes).']
            : []),
          ...(installed ? [`Production ${preflight.production.id} already exists at revision ${installedRevision ?? 'unknown'}.`] : []),
          ...(active ? ['The matching production is currently active; replacement is refused until it is deactivated.'] : []),
        ],
        conflict: {
          exists: installed,
          active,
          installedRevision: active ? activeRevision : installedRevision,
        },
      };
      previews.set(previewId, {
        id: previewId,
        stagingDir,
        zipPath,
        production: preflight.production,
        manifest,
        metadata,
        createdAt: now(),
        bytes: buffer.length,
      });
      await rm(zipPath, { force: true }).catch(() => undefined);
      keep = true;
      return { ok: true, preview };
    } catch {
      await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
      await rm(zipPath, { force: true }).catch(() => undefined);
      return { ok: false, findings: [{ code: 'archive.invalid', message: 'The cartridge could not be read.' }] };
    } finally {
      if (!keep) {
        await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
        await rm(zipPath, { force: true }).catch(() => undefined);
      }
    }
  };

  const updateManifestForId = async (record: PreviewRecord, newId: string): Promise<{ ok: true } | { ok: false; findings: CartridgeFinding[] }> => {
    const next = { ...record.manifest, id: newId };
    const buffer = Buffer.from(JSON.stringify(next, null, 2));
    await writeFile(join(record.stagingDir, 'production.json'), buffer, { mode: 0o600 });
    const metadata: CartridgeMetadata = {
      ...record.metadata,
      productionId: newId,
      checksums: { ...record.metadata.checksums, 'production.json': sha256(buffer) },
    };
    await writeFile(join(record.stagingDir, 'cartridge.json'), Buffer.from(JSON.stringify(metadata, null, 2)), { mode: 0o600 });
    const preflight = await preflightProduction(next, record.stagingDir, {
      exists: (file) => exists(resolveProductionAsset(record.stagingDir, file) ?? join(record.stagingDir, '__missing__')),
    });
    if (!preflight.ok) {
      return {
        ok: false,
        findings: preflight.findings.map((finding) => ({ code: 'production.invalid' as const, message: `${finding.code}: ${finding.message}` })),
      };
    }
    record.manifest = next;
    record.metadata = metadata;
    record.production = preflight.production!;
    return { ok: true };
  };

  const install = async (previewId: string, choices: InstallChoices): Promise<InstallResult> => {
    const record = previews.get(previewId);
    if (!record) return { ok: false, findings: [{ code: 'install.failed', message: 'That preview is missing or expired.' }] };
    const targetId = choices.conflict === 'new-id' ? (choices.newId ?? '') : record.production.id;
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(targetId)) {
      return { ok: false, findings: [{ code: 'install.failed', message: 'A new production id is required and must be path-safe.' }] };
    }
    const target = join(options.productionsDir, targetId);
    const targetExists = await exists(join(target, 'production.json'));
    if (targetExists && (choices.conflict ?? 'reject') === 'reject') {
      return { ok: false, findings: [{ code: 'conflict.exists', message: `Production ${targetId} already exists. Choose a new id or confirm replacement.` }] };
    }
    if (targetExists && choices.conflict === 'replace') {
      if (choices.confirmReplace !== true) {
        return { ok: false, findings: [{ code: 'install.failed', message: 'Replacement requires explicit confirmation.' }] };
      }
      if (options.runtime.active()?.id === targetId) {
        return { ok: false, findings: [{ code: 'conflict.active', message: 'The active production cannot be replaced. Deactivate it first.' }] };
      }
      let installedRevision: number | null;
      try {
        const existing = JSON.parse(await readFile(join(target, 'production.json'), 'utf8')) as { revision?: unknown };
        installedRevision = Number.isInteger(existing.revision) ? Number(existing.revision) : null;
      } catch {
        installedRevision = null;
      }
      if (installedRevision !== null && record.production.revision <= installedRevision) {
        return {
          ok: false,
          findings: [{ code: 'conflict.revision', message: `The package revision ${record.production.revision} must be newer than installed revision ${installedRevision}.` }],
        };
      }
    }
    if (choices.conflict === 'new-id') {
      if (targetExists) {
        return { ok: false, findings: [{ code: 'conflict.exists', message: `Production ${targetId} already exists.` }] };
      }
      const rewritten = await updateManifestForId(record, targetId);
      if (!rewritten.ok) return rewritten;
    }
    const backup = join(options.productionsDir, '.backups', `${targetId}-${now()}-${random(4).toString('hex')}`);
    let movedExisting = false;
    try {
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      if (targetExists) {
        await mkdir(dirname(backup), { recursive: true, mode: 0o700 });
        await renameImpl(target, backup);
        movedExisting = true;
      }
      await renameImpl(record.stagingDir, target);
      previews.delete(previewId);
      return {
        ok: true,
        installed: { id: targetId, revision: record.production.revision, directory: target },
        ...(movedExisting ? { backup } : {}),
      };
    } catch (error) {
      if (movedExisting) await renameImpl(backup, target).catch(() => undefined);
      previews.delete(previewId);
      await rm(record.stagingDir, { recursive: true, force: true }).catch(() => undefined);
      await rm(record.zipPath, { force: true }).catch(() => undefined);
      return { ok: false, findings: [{ code: 'install.failed', message: `Install failed: ${(error as Error).message}` }] };
    }
  };

  const cancel = async (previewId: string) => {
    const record = previews.get(previewId);
    if (!record) return;
    previews.delete(previewId);
    await rm(record.stagingDir, { recursive: true, force: true }).catch(() => undefined);
    await rm(record.zipPath, { force: true }).catch(() => undefined);
  };

  const exportProduction = async (id: string, includePrivate: boolean): Promise<ExportResult | { ok: false; findings: CartridgeFinding[] }> => {
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(id)) {
      return { ok: false, findings: [{ code: 'export.failed', message: 'Invalid production id.' }] };
    }
    const root = join(options.productionsDir, id);
    let manifest: Record<string, unknown>;
    try {
      const parsed = JSON.parse(await readFile(join(root, 'production.json'), 'utf8')) as unknown;
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('not an object');
      manifest = parsed as Record<string, unknown>;
    } catch {
      return { ok: false, findings: [{ code: 'export.failed', message: 'The production manifest could not be read.' }] };
    }
    const preflight = await preflightProduction(manifest, root, {
      exists: async (file) => {
        const target = resolveProductionAsset(root, file);
        return target ? exists(target) : false;
      },
    });
    if (!preflight.ok || !preflight.production) {
      return {
        ok: false,
        findings: preflight.findings.map((finding) => ({ code: 'production.invalid' as const, message: `${finding.code}: ${finding.message}` })),
      };
    }
    const assets = manifestAssets(manifest);
    const files: Array<{ name: string; path: string }> = [];
    for (const asset of assets) {
      const target = resolveProductionAsset(root, asset);
      if (!target || !(await exists(target))) {
        return { ok: false, findings: [{ code: 'asset.missing', message: `Production asset is missing: ${asset}` }] };
      }
      files.push({ name: asset, path: target });
    }
    const outputManifest = includePrivate ? manifest : sanitiseManifest(manifest);
    if (!includePrivate) {
      const sanitized = await preflightProduction(outputManifest, root, {
        exists: async (file) => {
          const target = resolveProductionAsset(root, file);
          return target ? exists(target) : false;
        },
      });
      if (!sanitized.ok) {
        return {
          ok: false,
          findings: sanitized.findings.map((finding) => ({ code: 'production.invalid' as const, message: `${finding.code}: ${finding.message}` })),
        };
      }
    }
    const manifestBuffer = Buffer.from(JSON.stringify(outputManifest, null, 2));
    const checksums: Record<string, string> = { 'production.json': sha256(manifestBuffer) };
    const buffers: Array<{ name: string; buffer: Buffer }> = [{ name: 'production.json', buffer: manifestBuffer }];
    let totalBytes = manifestBuffer.length;
    for (const file of files) {
      const buffer = await readFile(file.path);
      if (buffer.length > limits.maxFileBytes) {
        return { ok: false, findings: [{ code: 'export.failed', message: `${file.name} exceeds the package file limit.` }] };
      }
      totalBytes += buffer.length;
      if (totalBytes > limits.maxUncompressedBytes) {
        return { ok: false, findings: [{ code: 'export.failed', message: 'The package exceeds the uncompressed size limit.' }] };
      }
      checksums[file.name] = sha256(buffer);
      buffers.push({ name: file.name, buffer });
    }
    const metadata: CartridgeMetadata = {
      format: CARTRIDGE_FORMAT,
      version: CARTRIDGE_VERSION,
      exportedAt: new Date(now()).toISOString(),
      productionId: String(outputManifest.id),
      productionRevision: Number(outputManifest.revision),
      privateContent: includePrivate ? 'included' : 'excluded',
      checksums,
    };
    const metadataBuffer = Buffer.from(JSON.stringify(metadata, null, 2));
    const zip = new yazl.ZipFile();
    for (const file of buffers) zip.addBuffer(file.buffer, file.name);
    zip.addBuffer(metadataBuffer, 'cartridge.json');
    const outputPath = join(tmpdir(), `stagemind-export-${random(8).toString('hex')}.stagemind`);
    const output = createWriteStream(outputPath, { mode: 0o600 });
    zip.outputStream.pipe(output);
    zip.end();
    try {
      await finished(output);
    } catch (error) {
      await rm(outputPath, { force: true }).catch(() => undefined);
      return { ok: false, findings: [{ code: 'export.failed', message: `Export failed: ${(error as Error).message}` }] };
    }
    const filename = `${metadata.productionId}-r${metadata.productionRevision}.stagemind`;
    return { ok: true, path: outputPath, filename, cleanup: () => rm(outputPath, { force: true }).catch(() => undefined) };
  };

  return {
    previewBuffer,
    install,
    cancel,
    exportProduction,
    listPreviews: () => [...previews.keys()],
  };
}
