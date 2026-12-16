import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { createHash, randomBytes } from 'node:crypto';
import { createContinuity } from '../server/continuity.ts';
import { createMemoryCheckpointStore } from '../server/checkpoint-store.ts';
import { settingsFromEnv } from '../server/config.ts';
import { createBus } from '../server/events.ts';
import { createStage } from '../server/stage-http.ts';
import { createProductionRuntime } from '../server/production-runtime.ts';
import { createCartridgeService, isSafeCartridgeEntryPath } from '../server/cartridge.ts';
import type { Deck } from '../server/stage.ts';

const nodeRequire = createRequire(import.meta.url);
const yauzl = nodeRequire('yauzl') as typeof import('yauzl');
const { ZipFile } = nodeRequire('yazl') as typeof import('yazl');

const defaultDeck: Deck = { slides: [{ title: 'Default', body: 'Legacy' }] };

function manifest(id = 'alpha', revision = 1, extra: Record<string, unknown> = {}) {
  return {
    id,
    revision,
    title: `${id} show`,
    scenes: [
      { id: 'opening', title: 'Opening', body: 'Welcome', notes: 'secret scene note', visual: 'chart' },
      { id: 'problem', title: 'Problem', body: 'The problem' },
    ],
    cues: [{ name: 'Chart', action: { verb: 'canvas-set', documentId: 'chart' } }],
    remoteLayout: {
      buttons: [
        { label: 'Chart', action: { verb: 'canvas-set', documentId: 'chart' }, order: 0 },
        { label: 'Problem', action: { verb: 'goto', sceneId: 'problem' }, order: 1 },
      ],
    },
    briefing: 'secret briefing',
    directorNotes: 'secret director notes',
    media: ['media/hero.png'],
    references: ['references/notes.md'],
    visuals: [
      {
        version: 1,
        id: 'chart',
        width: 1280,
        components: [
          { kind: 'counter', id: 'count', title: 'Count', illustrative: true, source: 'illustrative', value: 3 },
        ],
      },
    ],
    ...extra,
  };
}

async function makeSource(root: string, id = 'alpha', revision = 1, extra: Record<string, unknown> = {}) {
  const dir = join(root, id);
  await mkdir(join(dir, 'media'), { recursive: true });
  await mkdir(join(dir, 'references'), { recursive: true });
  await writeFile(join(dir, 'production.json'), JSON.stringify(manifest(id, revision, extra), null, 2), 'utf8');
  await writeFile(join(dir, 'media', 'hero.png'), Buffer.from('PNG-DATA'), { mode: 0o600 });
  await writeFile(join(dir, 'references', 'notes.md'), Buffer.from('# notes'), { mode: 0o600 });
  return dir;
}

function makeRuntime(root: string) {
  const settings = settingsFromEnv({ PORT: '3040', HOST: '127.0.0.1' } as NodeJS.ProcessEnv);
  const bus = createBus();
  const stage = createStage({ settings, bus, deck: defaultDeck });
  const runtime = createProductionRuntime({ directory: root, stage, bus, defaultDeck });
  return { runtime, stage, bus };
}

function makeZip(entries: Array<{ name: string; data: Buffer; mode?: number }>): Promise<Buffer> {
  return new Promise((resolveZip, reject) => {
    const zip = new ZipFile();
    const chunks: Buffer[] = [];
    zip.outputStream.on('data', (chunk: Buffer) => chunks.push(chunk));
    zip.outputStream.on('error', reject);
    zip.outputStream.on('end', () => resolveZip(Buffer.concat(chunks)));
    for (const entry of entries) zip.addBuffer(entry.data, entry.name, entry.mode === undefined ? undefined : { mode: entry.mode });
    zip.end();
  });
}

async function listZip(buffer: Buffer): Promise<string[]> {
  const path = join(tmpdir(), `stagemind-list-${Date.now()}-${Math.random().toString(16).slice(2)}.zip`);
  await writeFile(path, buffer);
  const zip = await new Promise<import('yauzl').ZipFile>((resolveZip, reject) => {
    yauzl.open(path, { lazyEntries: true }, (error, opened) => {
      if (error || !opened) reject(error ?? new Error('zip open failed'));
      else resolveZip(opened);
    });
  });
  const names = await new Promise<string[]>((resolveList, reject) => {
    const entries: string[] = [];
    zip.on('entry', (entry: import('yauzl').Entry) => {
      entries.push(entry.fileName);
      zip.readEntry();
    });
    zip.on('end', () => resolveList(entries));
    zip.on('error', reject);
    zip.readEntry();
  });
  await rm(path, { force: true }).catch(() => undefined);
  return names;
}

async function exportBuffer(root: string, id = 'alpha', includePrivate = true): Promise<Buffer> {
  const { runtime } = makeRuntime(root);
  const service = createCartridgeService({ productionsDir: root, runtime });
  const result = await service.exportProduction(id, includePrivate);
  assert.equal(result.ok, true);
  if (!result.ok) throw new Error('export failed');
  try {
    return await readFile(result.path);
  } finally {
    await result.cleanup();
  }
}

test('a directory production exports a self-contained cartridge and imports into a fresh installation', async () => {
  const sourceRoot = await mkdtemp(join(tmpdir(), 'stagemind-cartridge-src-'));
  const destRoot = await mkdtemp(join(tmpdir(), 'stagemind-cartridge-dst-'));
  try {
    await makeSource(sourceRoot);
    const buffer = await exportBuffer(sourceRoot);
    const entries = await listZip(buffer);
    assert.deepEqual(entries.sort(), ['cartridge.json', 'media/hero.png', 'production.json', 'references/notes.md']);

    const { runtime } = makeRuntime(destRoot);
    const service = createCartridgeService({ productionsDir: destRoot, runtime });
    const preview = await service.previewBuffer(buffer);
    assert.equal(preview.ok, true);
    if (!preview.ok) return;
    assert.equal(preview.preview.summary.id, 'alpha');
    assert.equal(preview.preview.summary.sceneCount, 2);
    assert.equal(preview.preview.privateMaterial.briefing, true);
    assert.equal(preview.preview.conflict.exists, false);
    const installed = await service.install(preview.preview.previewId, {});
    assert.equal(installed.ok, true);
    if (!installed.ok) return;
    assert.equal(installed.installed.id, 'alpha');
    assert.equal((await stat(join(destRoot, 'alpha', 'media', 'hero.png'))).isFile(), true);

    const activated = await runtime.activate('alpha');
    assert.equal(activated.ok, true);
    assert.equal(runtime.summary()?.id, 'alpha');
    assert.equal(runtime.layout().buttons.length, 2);
    assert.ok(runtime.visual('chart'));
  } finally {
    await rm(sourceRoot, { recursive: true, force: true });
    await rm(destRoot, { recursive: true, force: true });
  }
});

test('sanitized export excludes private material and can be installed as a new id', async () => {
  const sourceRoot = await mkdtemp(join(tmpdir(), 'stagemind-cartridge-src-'));
  const destRoot = await mkdtemp(join(tmpdir(), 'stagemind-cartridge-dst-'));
  try {
    await makeSource(sourceRoot);
    const buffer = await exportBuffer(sourceRoot, 'alpha', false);
      const { runtime } = makeRuntime(destRoot);
    const service = createCartridgeService({ productionsDir: destRoot, runtime });
    const preview = await service.previewBuffer(buffer);
    assert.equal(preview.ok, true);
    if (!preview.ok) return;
    assert.equal(preview.preview.privateMaterial.included, false);
    assert.equal(preview.preview.privateMaterial.briefing, false);
    assert.equal(preview.preview.privateMaterial.sceneNotes, 0);
    const installed = await service.install(preview.preview.previewId, { conflict: 'new-id', newId: 'alpha-clone' });
    assert.equal(installed.ok, true);
    if (!installed.ok) return;
    assert.equal(installed.installed.id, 'alpha-clone');
    const installedManifest = JSON.parse(await readFile(join(destRoot, 'alpha-clone', 'production.json'), 'utf8'));
    assert.equal(installedManifest.id, 'alpha-clone');
    assert.equal(installedManifest.briefing, undefined);
    assert.equal(installedManifest.directorNotes, undefined);
    assert.equal(installedManifest.scenes[0].notes, undefined);
    assert.equal(runtime.active(), null, 'import must not activate');
  } finally {
    await rm(sourceRoot, { recursive: true, force: true });
    await rm(destRoot, { recursive: true, force: true });
  }
});

test('runtime data, credentials and caches are not exported', async () => {
  const sourceRoot = await mkdtemp(join(tmpdir(), 'stagemind-cartridge-src-'));
  try {
    await makeSource(sourceRoot);
    await mkdir(join(sourceRoot, 'alpha', '.stagemind', 'checkpoints'), { recursive: true });
    await writeFile(join(sourceRoot, 'alpha', '.stagemind', 'checkpoints', 'x.json'), '{}', 'utf8');
    await writeFile(join(sourceRoot, 'alpha', '.env'), 'OPENAI_API_KEY=secret', 'utf8');
    await writeFile(join(sourceRoot, 'alpha', 'transcript.jsonl'), '{}', 'utf8');
    const buffer = await exportBuffer(sourceRoot);
    const entries = await listZip(buffer);
    assert.ok(!entries.some((entry) => entry.includes('.stagemind') || entry.includes('.env') || entry.includes('transcript')));
  } finally {
    await rm(sourceRoot, { recursive: true, force: true });
  }
});

test('invalid archives, traversal, symlinks, nested archives and size bounds are refused', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stagemind-cartridge-bad-'));
  try {
    const { runtime } = makeRuntime(root);
    const service = createCartridgeService({ productionsDir: root, runtime });
    const notZip = await service.previewBuffer(Buffer.from('not a zip'));
    assert.equal(notZip.ok, false);
    if (!notZip.ok) assert.equal(notZip.findings[0]!.code, 'archive.invalid');

    assert.equal(isSafeCartridgeEntryPath('../evil.txt'), false);
    assert.equal(isSafeCartridgeEntryPath('media/../../evil.txt'), false);
    assert.equal(isSafeCartridgeEntryPath('/etc/passwd'), false);
    assert.equal(isSafeCartridgeEntryPath(`C:${String.fromCharCode(92)}evil.txt`), false);
    assert.equal(isSafeCartridgeEntryPath('media/hero.png'), true);

    const symlink = await makeZip([
      { name: 'production.json', data: Buffer.from(JSON.stringify(manifest())) },
      { name: 'media/link.png', data: Buffer.from('x'), mode: 0o120777 },
    ]);
    const symlinkPreview = await service.previewBuffer(symlink);
    assert.equal(symlinkPreview.ok, false);
    if (!symlinkPreview.ok) assert.ok(symlinkPreview.findings.some((finding) => finding.code === 'archive.symlink'));

    const nested = await makeZip([
      { name: 'production.json', data: Buffer.from(JSON.stringify(manifest())) },
      { name: 'media/evil.zip', data: Buffer.from('x') },
    ]);
    const nestedPreview = await service.previewBuffer(nested);
    assert.equal(nestedPreview.ok, false);
    if (!nestedPreview.ok) assert.ok(nestedPreview.findings.some((finding) => finding.code === 'archive.nested_archive'));

    const tooLargeService = createCartridgeService({ productionsDir: root, runtime, limits: { maxFileBytes: 4 } });
    // Use a tiny source to prove the per-file limit without depending on export.
    const large = await makeZip([
      { name: 'production.json', data: Buffer.from(JSON.stringify(manifest())) },
      { name: 'media/hero.png', data: Buffer.from('0123456789') },
    ]);
    const tooLarge = await tooLargeService.previewBuffer(large);
    assert.equal(tooLarge.ok, false);
    if (!tooLarge.ok) assert.ok(tooLarge.findings.some((finding) => finding.code === 'archive.entry_too_large'));

    const manifestBuffer = Buffer.from(JSON.stringify(manifest()));
    const noMetadata = await makeZip([{ name: 'production.json', data: manifestBuffer }]);
    const noMetadataPreview = await service.previewBuffer(noMetadata);
    assert.equal(noMetadataPreview.ok, false);
    if (!noMetadataPreview.ok) assert.ok(noMetadataPreview.findings.some((finding) => finding.code === 'archive.missing_metadata'));

    const goodChecksum = createHash('sha256').update(manifestBuffer).digest('hex');
    const badMetadata = Buffer.from(JSON.stringify({
      format: 'stagemind.cartridge',
      version: 1,
      exportedAt: new Date().toISOString(),
      productionId: 'alpha',
      productionRevision: 1,
      privateContent: 'included',
      checksums: { 'production.json': '0'.repeat(64) },
    }));
    const badChecksum = await makeZip([
      { name: 'production.json', data: manifestBuffer },
      { name: 'cartridge.json', data: badMetadata },
    ]);
    const badChecksumPreview = await service.previewBuffer(badChecksum);
    assert.equal(badChecksumPreview.ok, false);
    if (!badChecksumPreview.ok) assert.ok(badChecksumPreview.findings.some((finding) => finding.code === 'metadata.checksum_mismatch'));

    const caseDuplicate = await makeZip([
      { name: 'production.json', data: manifestBuffer },
      { name: 'cartridge.json', data: Buffer.from(JSON.stringify({
        format: 'stagemind.cartridge', version: 1, exportedAt: new Date().toISOString(),
        productionId: 'alpha', productionRevision: 1, privateContent: 'included',
        checksums: { 'production.json': goodChecksum },
      })) },
      { name: 'media/Hero.png', data: Buffer.from('a') },
      { name: 'media/hero.png', data: Buffer.from('b') },
    ]);
    const caseDuplicatePreview = await service.previewBuffer(caseDuplicate);
    assert.equal(caseDuplicatePreview.ok, false);
    if (!caseDuplicatePreview.ok) assert.ok(caseDuplicatePreview.findings.some((finding) => finding.code === 'archive.duplicate_entry'));

    const entryLimited = createCartridgeService({ productionsDir: root, runtime, limits: { maxEntries: 2 } });
    const tooManyEntries = await makeZip([
      { name: 'production.json', data: manifestBuffer },
      { name: 'cartridge.json', data: badMetadata },
      { name: 'media/hero.png', data: Buffer.from('x') },
    ]);
    const entryLimitPreview = await entryLimited.previewBuffer(tooManyEntries);
    assert.equal(entryLimitPreview.ok, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('conflicts require an explicit choice; replacement is backed up and active replacement is refused', async () => {
  const sourceRoot = await mkdtemp(join(tmpdir(), 'stagemind-cartridge-src-'));
  const destRoot = await mkdtemp(join(tmpdir(), 'stagemind-cartridge-dst-'));
  try {
    await makeSource(sourceRoot, 'alpha', 1);
    const bufferV1 = await exportBuffer(sourceRoot, 'alpha', true);
    await makeSource(sourceRoot, 'alpha', 2);
    const bufferV2 = await exportBuffer(sourceRoot, 'alpha', true);
    const { runtime } = makeRuntime(destRoot);
    const service = createCartridgeService({ productionsDir: destRoot, runtime });
    const first = await service.previewBuffer(bufferV1);
    assert.equal(first.ok, true);
    if (!first.ok) return;
    assert.equal((await service.install(first.preview.previewId, {})).ok, true);

    const conflict = await service.previewBuffer(bufferV2);
    assert.equal(conflict.ok, true);
    if (!conflict.ok) return;
    assert.equal(conflict.preview.conflict.exists, true);
    const rejected = await service.install(conflict.preview.previewId, {});
    assert.equal(rejected.ok, false);
    if (!rejected.ok) assert.equal(rejected.findings[0]!.code, 'conflict.exists');
    const noConfirm = await service.install(conflict.preview.previewId, { conflict: 'replace' });
    assert.equal(noConfirm.ok, false);
    const replaced = await service.install(conflict.preview.previewId, { conflict: 'replace', confirmReplace: true });
    assert.equal(replaced.ok, true);
    if (!replaced.ok) return;
    assert.ok(replaced.backup);
    assert.equal((await stat(replaced.backup!)).isDirectory(), true);
    await runtime.activate('alpha');
    assert.equal(runtime.layout().revision, 2);
    runtime.deactivate();

    const staleRevision = await service.previewBuffer(bufferV1);
    assert.equal(staleRevision.ok, true);
    if (!staleRevision.ok) return;
    const downgrade = await service.install(staleRevision.preview.previewId, { conflict: 'replace', confirmReplace: true });
    assert.equal(downgrade.ok, false);
    if (!downgrade.ok) assert.equal(downgrade.findings[0]!.code, 'conflict.revision');

    await runtime.activate('alpha');
    const activeConflict = await service.previewBuffer(bufferV2);
    assert.equal(activeConflict.ok, true);
    if (!activeConflict.ok) return;
    const activeReplace = await service.install(activeConflict.preview.previewId, { conflict: 'replace', confirmReplace: true });
    assert.equal(activeReplace.ok, false);
    if (!activeReplace.ok) assert.equal(activeReplace.findings[0]!.code, 'conflict.active');
  } finally {
    await rm(sourceRoot, { recursive: true, force: true });
    await rm(destRoot, { recursive: true, force: true });
  }
});

test('a truncated upload fails cleanly and leaves no installed production', async () => {
  const sourceRoot = await mkdtemp(join(tmpdir(), 'stagemind-cartridge-src-'));
  const destRoot = await mkdtemp(join(tmpdir(), 'stagemind-cartridge-dst-'));
  try {
    await makeSource(sourceRoot);
    const buffer = await exportBuffer(sourceRoot);
    const { runtime } = makeRuntime(destRoot);
    const service = createCartridgeService({ productionsDir: destRoot, runtime });
    const result = await service.previewBuffer(buffer.subarray(0, Math.floor(buffer.length / 2)));
    assert.equal(result.ok, false);
    assert.deepEqual(await service.listPreviews(), []);
    await assert.rejects(stat(join(destRoot, 'alpha', 'production.json')));
  } finally {
    await rm(sourceRoot, { recursive: true, force: true });
    await rm(destRoot, { recursive: true, force: true });
  }
});


test('a cartridge clone as a new id does not inherit the original production checkpoint', async () => {
  const sourceRoot = await mkdtemp(join(tmpdir(), 'stagemind-cartridge-src-'));
  const destRoot = await mkdtemp(join(tmpdir(), 'stagemind-cartridge-dst-'));
  try {
    await makeSource(sourceRoot, 'alpha', 1);
    const buffer = await exportBuffer(sourceRoot, 'alpha', false);
    const settings = settingsFromEnv({ PORT: '3041', HOST: '127.0.0.1' } as NodeJS.ProcessEnv);
    const bus = createBus();
    const stage = createStage({ settings, bus, deck: defaultDeck });
    const store = createMemoryCheckpointStore();
    const continuity = createContinuity({
      store,
      mode: 'private',
      production: { id: 'default' },
      retentionDefault: true,
    });
    const runtime = createProductionRuntime({
      directory: destRoot,
      stage,
      bus,
      defaultDeck,
      onActivate: async (summary) => {
        await continuity.setProduction({ id: summary ? `${summary.id}#${summary.revision}` : 'default' });
      },
    });
    const service = createCartridgeService({ productionsDir: destRoot, runtime });
    const preview = await service.previewBuffer(buffer);
    assert.equal(preview.ok, true);
    if (!preview.ok) return;
    await service.install(preview.preview.previewId, { conflict: 'new-id', newId: 'alpha-clone' });

    await runtime.activate('alpha');
    await continuity.checkpoint({ turns: [{ role: 'user', text: 'ALPHA-CARTRIDGE-FACT', completed: true }] });
    assert.equal((await continuity.status()).checkpoint.exists, true);
    await runtime.activate('alpha-clone');
    assert.equal((await continuity.status()).checkpoint.exists, false, 'the clone must not inherit the original checkpoint');
  } finally {
    await rm(sourceRoot, { recursive: true, force: true });
    await rm(destRoot, { recursive: true, force: true });
  }
});


test('a failed replacement restores the previous production and cleans staging', async () => {
  const sourceRoot = await mkdtemp(join(tmpdir(), 'stagemind-cartridge-src-'));
  const destRoot = await mkdtemp(join(tmpdir(), 'stagemind-cartridge-dst-'));
  try {
    await makeSource(sourceRoot, 'alpha', 1);
    const bufferV1 = await exportBuffer(sourceRoot, 'alpha', true);
    await makeSource(sourceRoot, 'alpha', 2);
    const bufferV2 = await exportBuffer(sourceRoot, 'alpha', true);
    const { runtime } = makeRuntime(destRoot);
    const firstService = createCartridgeService({ productionsDir: destRoot, runtime });
    const firstPreview = await firstService.previewBuffer(bufferV1);
    assert.equal(firstPreview.ok, true);
    if (!firstPreview.ok) return;
    assert.equal((await firstService.install(firstPreview.preview.previewId, {})).ok, true);

    let renames = 0;
    const flaky = createCartridgeService({
      productionsDir: destRoot,
      runtime,
      renameImpl: async (from, to) => {
        renames += 1;
        if (renames === 2) throw new Error('simulated rename failure');
        return rename(from, to);
      },
    });
    const nextPreview = await flaky.previewBuffer(bufferV2);
    assert.equal(nextPreview.ok, true);
    if (!nextPreview.ok) return;
    const failed = await flaky.install(nextPreview.preview.previewId, { conflict: 'replace', confirmReplace: true });
    assert.equal(failed.ok, false);
    if (!failed.ok) assert.equal(failed.findings[0]!.code, 'install.failed');
    const installed = JSON.parse(await readFile(join(destRoot, 'alpha', 'production.json'), 'utf8'));
    assert.equal(installed.revision, 1, 'the previous production must be restored');
    assert.deepEqual(await flaky.listPreviews(), [], 'failed install staging is cleaned');
  } finally {
    await rm(sourceRoot, { recursive: true, force: true });
    await rm(destRoot, { recursive: true, force: true });
  }
});

test('yauzl.fromBuffer extracts multi-chunk (>600 KiB) media cleanly and enforces archive/file/total/ratio memory bounds', async () => {
  const sourceRoot = await mkdtemp(join(tmpdir(), 'stagemind-cartridge-mem-src-'));
  const destRoot = await mkdtemp(join(tmpdir(), 'stagemind-cartridge-mem-dst-'));
  try {
    // 1. Regression for Node 24 yauzl.open fd-slicer stall: >600 KiB incompressible asset
    const prodDir = join(sourceRoot, 'bigmedia');
    await mkdir(join(prodDir, 'media'), { recursive: true });
    const bigPayload = randomBytes(640 * 1024);
    await writeFile(join(prodDir, 'media', 'large-frame.png'), bigPayload);
    await writeFile(
      join(prodDir, 'production.json'),
      JSON.stringify({
        id: 'bigmedia',
        revision: 1,
        title: 'Large Media Regression',
        scenes: [{ id: 's1', title: 'Scene 1', body: 'Body 1' }],
        cues: [],
        remoteLayout: { buttons: [] },
        visuals: [],
        media: ['media/large-frame.png'],
        references: [],
      }),
    );
    const bigZip = await exportBuffer(sourceRoot, 'bigmedia', false);
    const { runtime } = makeRuntime(destRoot);
    const service = createCartridgeService({ productionsDir: destRoot, runtime });
    const okPreview = await service.previewBuffer(bigZip);
    assert.equal(okPreview.ok, true, `640 KiB archive must extract cleanly: ${JSON.stringify(okPreview)}`);
    if (okPreview.ok) await service.cancel(okPreview.preview.previewId);

    // 2. maxArchiveBytes refuses oversized upload buffer immediately before ZIP parsing
    const tightArchive = createCartridgeService({ productionsDir: destRoot, runtime, limits: { maxArchiveBytes: 32 * 1024 } });
    const tooLargeArchive = await tightArchive.previewBuffer(bigZip);
    assert.equal(tooLargeArchive.ok, false);
    if (!tooLargeArchive.ok) assert.equal(tooLargeArchive.findings[0]!.code, 'archive.too_large');

    // 3. maxFileBytes refuses individual entry exceeding per-file bound
    const tightFile = createCartridgeService({ productionsDir: destRoot, runtime, limits: { maxFileBytes: 128 * 1024 } });
    const tooLargeEntry = await tightFile.previewBuffer(bigZip);
    assert.equal(tooLargeEntry.ok, false);
    if (!tooLargeEntry.ok) assert.equal(tooLargeEntry.findings[0]!.code, 'archive.entry_too_large');

    // 4. maxUncompressedBytes refuses cumulative multi-entry archive exceeding total budget
    const twoEntryZip = await makeZip([
      { name: 'media/a.png', data: Buffer.alloc(60 * 1024, 0x41) },
      { name: 'media/b.png', data: Buffer.alloc(60 * 1024, 0x42) },
    ]);
    const tightTotal = createCartridgeService({
      productionsDir: destRoot,
      runtime,
      limits: { maxFileBytes: 80 * 1024, maxUncompressedBytes: 100 * 1024, maxCompressionRatio: 10000 },
    });
    const tooLargeTotal = await tightTotal.previewBuffer(twoEntryZip);
    assert.equal(tooLargeTotal.ok, false);
    if (!tooLargeTotal.ok) assert.equal(tooLargeTotal.findings[0]!.code, 'archive.total_too_large');

    // 5. maxCompressionRatio refuses highly compressible zip-bomb payload before full inflation
    const bombZip = await makeZip([
      { name: 'media/bomb.txt', data: Buffer.alloc(256 * 1024, 0x30) },
    ]);
    const ratioGuarded = createCartridgeService({
      productionsDir: destRoot,
      runtime,
      limits: { maxCompressionRatio: 20 },
    });
    const bombRes = await ratioGuarded.previewBuffer(bombZip);
    assert.equal(bombRes.ok, false);
    if (!bombRes.ok) assert.equal(bombRes.findings[0]!.code, 'archive.compression_ratio');
  } finally {
    await rm(sourceRoot, { recursive: true, force: true });
    await rm(destRoot, { recursive: true, force: true });
  }
});
