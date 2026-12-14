import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { settingsFromEnv } from '../server/config.ts';
import { createHandler } from '../server/http.ts';
import { createBus } from '../server/events.ts';
import { createStage, handleStageRoute, loadDeck } from '../server/stage-http.ts';
import { createProductionRuntime } from '../server/production-runtime.ts';
import { createCartridgeService } from '../server/cartridge.ts';
import { handleCartridgeRoute } from '../server/cartridge-http.ts';
import { handleProductionRoute } from '../server/production-http.ts';
import { createShowControl, executeShowTool } from '../server/show-tools.ts';
import type { Deck } from '../server/stage.ts';

const nodeRequire = createRequire(import.meta.url);
const yauzl = nodeRequire('yauzl') as typeof import('yauzl');
const { ZipFile } = nodeRequire('yazl') as typeof import('yazl');
const defaultDeck: Deck = { slides: [{ title: 'Default', body: 'Legacy' }] };

function manifest() {
  return {
    id: 'alpha',
    revision: 1,
    title: 'Alpha show',
    scenes: [
      { id: 'opening', title: 'Opening', body: 'Welcome', notes: 'secret scene note', visual: 'chart' },
      { id: 'problem', title: 'Problem', body: 'The problem' },
    ],
    cues: [{ name: 'Chart', action: { verb: 'canvas-set', documentId: 'chart' } }],
    remoteLayout: { buttons: [{ label: 'Chart', action: { verb: 'canvas-set', documentId: 'chart' }, order: 0 }] },
    briefing: 'secret briefing',
    directorNotes: 'secret notes',
    media: ['media/hero.png'],
    references: [],
    visuals: [
      { version: 1, id: 'chart', width: 1280, components: [{ kind: 'counter', id: 'c', title: 'C', illustrative: true, source: 'illustrative', value: 1 }] },
    ],
  };
}

async function makeSource(root: string) {
  const dir = join(root, 'alpha');
  await mkdir(join(dir, 'media'), { recursive: true });
  await writeFile(join(dir, 'production.json'), JSON.stringify(manifest(), null, 2), 'utf8');
  await writeFile(join(dir, 'media', 'hero.png'), 'PNG', 'utf8');
}

async function startServer(productionsDir: string) {
  const settings = settingsFromEnv({ PORT: '3042', HOST: '127.0.0.1' } as NodeJS.ProcessEnv);
  const bus = createBus();
  const stage = createStage({ settings, bus, deck: defaultDeck });
  const runtime = createProductionRuntime({ directory: productionsDir, stage, bus, defaultDeck });
  const service = createCartridgeService({ productionsDir, runtime });
  const showControl = createShowControl(false);
  const handler = createHandler({
    settings,
    createSession: async () => ({ id: 'sess_c', sdp: 'v=0' }),
    hangupSession: async () => {},
    stage: async (req, res) => {
      const cartridge = await handleCartridgeRoute(req, res, { service, settings });
      if (cartridge.handled) return cartridge;
      const production = await handleProductionRoute(req, res, { runtime, settings, stage, showControl });
      if (production.handled) return production;
      return handleStageRoute(req, res, { stage, bus, settings, runtime });
    },
  });
  const server = createServer(handler);
  const port = await new Promise<number>((ok) => server.listen(0, '127.0.0.1', () => ok((server.address() as { port: number }).port)));
  (settings as { port: number }).port = port;
  (settings as { origin: string }).origin = `http://127.0.0.1:${port}`;
  return {
    base: `http://127.0.0.1:${port}`,
    stage,
    runtime,
    service,
    settings,
    close: () => new Promise<void>((done) => { server.close(() => done()); server.closeAllConnections?.(); }),
  };
}

async function zipEntries(buffer: Buffer): Promise<string[]> {
  const path = join(tmpdir(), `stagemind-http-list-${Date.now()}-${Math.random().toString(16).slice(2)}.zip`);
  await writeFile(path, buffer);
  const zip = await new Promise<import('yauzl').ZipFile>((ok, fail) => {
    yauzl.open(path, { lazyEntries: true }, (error, opened) => (error || !opened ? fail(error ?? new Error('open')) : ok(opened)));
  });
  const names = await new Promise<string[]>((ok, fail) => {
    const out: string[] = [];
    zip.on('entry', (entry: import('yauzl').Entry) => { out.push(entry.fileName); zip.readEntry(); });
    zip.on('end', () => ok(out));
    zip.on('error', fail);
    zip.readEntry();
  });
  await rm(path, { force: true });
  return names;
}

test('the director can download a sanitized or private cartridge over HTTP', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stagemind-cartridge-http-src-'));
  try {
    await makeSource(root);
    const app = await startServer(root);
    try {
      const privateRes = await fetch(app.base + '/api/cartridge/export?id=alpha&includePrivate=1');
      assert.equal(privateRes.status, 200);
      assert.match(privateRes.headers.get('content-type') ?? '', /application\/zip/);
      assert.match(privateRes.headers.get('content-disposition') ?? '', /alpha-r1\.stagemind/);
      const privateBuffer = Buffer.from(await privateRes.arrayBuffer());
      const entries = await zipEntries(privateBuffer);
      assert.ok(entries.includes('production.json'));
      assert.ok(entries.includes('media/hero.png'));
      const zip = await new Promise<import('yauzl').ZipFile>((ok, fail) => {
        yauzl.fromBuffer(privateBuffer, { lazyEntries: true }, (error, opened) => (error || !opened ? fail(error ?? new Error('open')) : ok(opened)));
      });
      const manifestText = await new Promise<string>((ok, fail) => {
        zip.on('entry', (entry: import('yauzl').Entry) => {
          if (entry.fileName !== 'production.json') { zip.readEntry(); return; }
          zip.openReadStream(entry, (error, stream) => {
            if (error || !stream) return fail(error ?? new Error('stream'));
            const chunks: Buffer[] = [];
            stream.on('data', (chunk: Buffer) => chunks.push(chunk));
            stream.on('end', () => ok(Buffer.concat(chunks).toString('utf8')));
            stream.on('error', fail);
          });
        });
        zip.on('error', fail);
        zip.readEntry();
      });
      assert.equal(JSON.parse(manifestText).briefing, 'secret briefing');

      const sanitized = await fetch(app.base + '/api/cartridge/export?id=alpha&includePrivate=0');
      assert.equal(sanitized.status, 200);
      const sanitizedBuffer = Buffer.from(await sanitized.arrayBuffer());
      assert.ok(sanitizedBuffer.length > 0);
    } finally {
      await app.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('HTTP preview and install validate a cartridge without activating it', async () => {
  const sourceRoot = await mkdtemp(join(tmpdir(), 'stagemind-cartridge-http-src-'));
  const destRoot = await mkdtemp(join(tmpdir(), 'stagemind-cartridge-http-dst-'));
  try {
    await makeSource(sourceRoot);
    const source = await startServer(sourceRoot);
    const exported = await fetch(source.base + '/api/cartridge/export?id=alpha&includePrivate=1');
    const buffer = Buffer.from(await exported.arrayBuffer());
    await source.close();

    const dest = await startServer(destRoot);
    try {
      const before = dest.stage.state();
      const previewRes = await fetch(dest.base + '/api/cartridge/preview', {
        method: 'POST',
        headers: { origin: dest.base, 'content-type': 'application/zip' },
        body: buffer,
      });
      const previewText = await previewRes.text();
      assert.equal(previewRes.status, 200, previewText);
      const preview = JSON.parse(previewText);
      assert.equal(preview.ok, true);
      assert.equal(preview.preview.privateMaterial.included, true);
      assert.equal(preview.preview.conflict.exists, false);

      const installRes = await fetch(dest.base + '/api/cartridge/install', {
        method: 'POST',
        headers: { origin: dest.base, 'content-type': 'application/json' },
        body: JSON.stringify({ previewId: preview.preview.previewId }),
      });
      assert.equal(installRes.status, 200);
      const installed = await installRes.json();
      assert.equal(installed.ok, true);
      assert.equal((await stat(join(destRoot, 'alpha', 'production.json'))).isFile(), true);
      assert.equal(dest.runtime.active(), null, 'install must not activate');
      assert.deepEqual(dest.stage.state(), before, 'install must not move the live show');
    } finally {
      await dest.close();
    }
  } finally {
    await rm(sourceRoot, { recursive: true, force: true });
    await rm(destRoot, { recursive: true, force: true });
  }
});

test('cartridge routes require director auth and an exact origin', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stagemind-cartridge-http-auth-'));
  try {
    const app = await startServer(root);
    try {
      const noOrigin = await fetch(app.base + '/api/cartridge/install', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ previewId: 'x' }),
      });
      assert.equal(noOrigin.status, 403);

      let status = 0;
      const req = {
        url: '/api/cartridge/export?id=alpha',
        method: 'GET',
        headers: { host: '10.0.0.9:3042' },
        socket: { remoteAddress: '10.0.0.9' },
      } as unknown as import('node:http').IncomingMessage;
      const res = {
        writeHead(code: number) { status = code; },
        end() {},
      } as unknown as import('node:http').ServerResponse;
      const result = await handleCartridgeRoute(req, res, { service: app.service, settings: app.settings });
      assert.equal(result.handled, true);
      assert.equal(status, 401);
    } finally {
      await app.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('the director UI exposes the preview/install/export workflow', () => {
  const html = readFileSync(resolve('client/director.html'), 'utf8');
  const js = readFileSync(resolve('client/director.js'), 'utf8');
  assert.match(html, /id="cartridge-file"/);
  assert.match(html, /id="cartridge-preview"/);
  assert.match(html, /id="cartridge-install"/);
  assert.match(html, /id="cartridge-export"/);
  assert.match(html, /id="cartridge-include-private"/);
  assert.match(js, /\/api\/cartridge\/preview/);
  assert.match(js, /\/api\/cartridge\/install/);
  assert.match(js, /\/api\/cartridge\/export/);
  assert.match(js, /Nothing was activated|not active/);
  assert.match(js, /XMLHttpRequest/);
  assert.match(js, /cartridge-new-id/);
});
