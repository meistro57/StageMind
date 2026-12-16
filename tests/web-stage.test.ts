// Offline unit tests for Live Web Stage Slice 1 (#45 / Epic #44):
//   - Versioned page/block contract validation & trust boundaries
//   - Forbidden HTML/JS/iframe/style/notes/remote-media rejection
//   - Atomic transactions, rollback, optimistic revision & 4-part scope fencing
//   - Client fencing (stale epoch/revision, duplicates, sequence gaps, resync)
//   - Prototype 3-page cartridge preflight & safe fallback

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  WEB_STAGE_SCHEMA_VERSION,
  createWebStageController,
  isSafeWebMediaPath,
  validateWebStageDocument,
  type WebStageDocument,
  type WebStageEventPayload,
} from '../server/web-stage.ts';
import { preflightProduction, resolveProductionAsset } from '../server/production.ts';
import { createWebStageClient, isSafeWebStageAssetPath, webStageAssetUrl } from '../client/web-stage.js';

function sampleDoc(): WebStageDocument {
  return {
    version: WEB_STAGE_SCHEMA_VERSION,
    theme: { preset: 'midnight-prism', accent: 'cyan', density: 'comfortable' },
    initialPageId: 'landing',
    pages: [
      {
        id: 'landing',
        sceneId: 'landing',
        title: 'Landing',
        eyebrow: 'CHAPTER 01',
        layout: 'hero-landing',
        blocks: [
          {
            id: 'hero-main',
            kind: 'hero',
            region: 'main',
            props: {
              headline: 'Welcome to Live Web Stage',
              lead: 'Declarative blocks with one authority.',
              highlights: [{ label: 'Authority', value: 'Server' }],
            },
          },
          {
            id: 'hero-media',
            kind: 'media',
            region: 'aside',
            props: {
              src: 'media/hero.png',
              alt: 'Hero artwork',
              caption: 'Local asset',
            },
          },
        ],
      },
      {
        id: 'details',
        sceneId: 'details',
        title: 'Details',
        layout: 'split-feature',
        blocks: [
          {
            id: 'details-head',
            kind: 'heading',
            region: 'header',
            props: { text: 'Details Page', level: 1 },
          },
          {
            id: 'details-metrics',
            kind: 'metrics',
            region: 'main',
            props: {
              illustrative: true,
              source: 'unit fixture',
              items: [{ label: 'Pages', value: '2', tone: 'accent' }],
            },
          },
        ],
      },
    ],
  };
}

test('validates a well-formed versioned Web Stage document with stable page and block IDs', () => {
  const result = validateWebStageDocument(sampleDoc(), {
    sceneIds: new Set(['landing', 'details']),
    declaredMedia: new Set(['media/hero.png']),
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.document.version, 1);
  assert.equal(result.document.pages.length, 2);
  assert.equal(result.document.initialPageId, 'landing');
});

test('rejects unsupported schema versions, duplicate page IDs and duplicate block IDs across pages', () => {
  const badVersion = validateWebStageDocument({ ...sampleDoc(), version: 99 });
  assert.equal(badVersion.ok, false);
  if (!badVersion.ok) assert.ok(badVersion.findings.some((f) => f.code === 'webstage.unsupported_version'));

  const dupPages = sampleDoc();
  dupPages.pages[1]!.id = 'landing';
  const rDupPage = validateWebStageDocument(dupPages);
  assert.equal(rDupPage.ok, false);
  if (!rDupPage.ok) assert.ok(rDupPage.findings.some((f) => f.code === 'webstage.duplicate_page_id'));

  const dupBlocks = sampleDoc();
  dupBlocks.pages[1]!.blocks[0]!.id = 'hero-main';
  const rDupBlock = validateWebStageDocument(dupBlocks);
  assert.equal(rDupBlock.ok, false);
  if (!rDupBlock.ok) assert.ok(rDupBlock.findings.some((f) => f.code === 'webstage.duplicate_block_id'));
});

test('rejects arbitrary HTML, script, iframe, custom-code blocks and forbidden fields (fail-closed)', () => {
  for (const forbiddenKind of ['html', 'raw-html', 'script', 'iframe', 'custom-code', 'svg-raw']) {
    const doc = sampleDoc();
    (doc.pages[0]!.blocks as unknown[]).push({
      id: 'evil-block',
      kind: forbiddenKind,
      props: { body: '<script>alert(1)</script>' },
    });
    const r = validateWebStageDocument(doc);
    assert.equal(r.ok, false, `forbidden kind ${forbiddenKind} must be refused`);
    if (!r.ok) assert.ok(r.findings.some((f) => f.code === 'webstage.block_kind_forbidden'));
  }

  // Forbidden keys: notes, html, style, onclick, briefing
  for (const key of ['notes', 'briefing', 'directorNotes', 'html', 'rawHtml', 'style', 'onclick']) {
    const doc = sampleDoc();
    (doc.pages[0]!.blocks[0]!.props as unknown as Record<string, unknown>)[key] = 'injected';
    const r = validateWebStageDocument(doc);
    assert.equal(r.ok, false, `forbidden prop key ${key} must be refused`);
    if (!r.ok) assert.ok(r.findings.some((f) => f.code === 'webstage.forbidden_field'));
  }
});

test('confines media.src to declared local raster assets (blocks remote URLs, data:, traversal and SVG)', () => {
  const badPaths = [
    'https://evil.example/a.png',
    'http://127.0.0.1/a.png',
    'data:image/png;base64,AAAA',
    'javascript:alert(1)',
    '../secret.png',
    '/etc/passwd.png',
    'media\\hero.png',
    'media/vector.svg',
    'media/payload.html',
    'media/hero.png?x=1',
  ];
  for (const bad of badPaths) {
    assert.equal(isSafeWebMediaPath(bad), false, `server media path guard must reject ${bad}`);
    assert.equal(isSafeWebStageAssetPath(bad), false, `client media path guard must reject ${bad}`);
    assert.equal(webStageAssetUrl(bad), null);
  }
  assert.equal(isSafeWebMediaPath('media/stage-prism.png'), true);
  assert.equal(webStageAssetUrl('media/stage-prism.png'), '/api/stage/web/asset/media/stage-prism.png');

  // Undeclared local media must be refused when preflight passes declaredMedia
  const undeclared = validateWebStageDocument(sampleDoc(), { declaredMedia: new Set(['media/other.png']) });
  assert.equal(undeclared.ok, false);
  if (!undeclared.ok) assert.ok(undeclared.findings.some((f) => f.code === 'webstage.media_undeclared'));
});

test('enforces provenance on non-illustrative metrics blocks', () => {
  const doc = sampleDoc();
  const metricsBlock = doc.pages[1]!.blocks[1]!;
  assert.equal(metricsBlock.kind, 'metrics');
  metricsBlock.props.illustrative = false;
  delete metricsBlock.props.source;
  const r = validateWebStageDocument(doc);
  assert.equal(r.ok, false);
  if (!r.ok) assert.ok(r.findings.some((f) => f.code === 'webstage.metrics_missing_source'));
});

test('controller enforces atomic transactions, rollback, revision/scope fencing, idempotency and STOP', () => {
  const events: WebStageEventPayload[] = [];
  const scope = { productionId: 'demo', productionRevision: 1, activationEpoch: 1, sessionGeneration: 2 };
  const ctrl = createWebStageController({
    enabled: true,
    initialScope: { productionId: 'default', productionRevision: 0, activationEpoch: 0, sessionGeneration: 0 },
    onPublish: (ev) => events.push(ev),
  });

  const activated = ctrl.loadProduction({
    scope,
    document: sampleDoc(),
    declaredMedia: ['media/hero.png'],
    activeSceneId: 'landing',
  });
  assert.equal(activated.active, true);
  assert.equal(activated.activePageId, 'landing');
  assert.equal(activated.webRevision, 1);
  assert.equal(activated.seq, 1);

  const safe = { stopped: false, muted: false, mode: 'slides' };

  // 1. Atomic multi-op commit: update headline + add callout + navigate to details
  const committed = ctrl.applyTransaction(
    {
      transactionId: 'tx-001',
      baseRevision: 1,
      scope,
      ops: [
        { op: 'update-block', pageId: 'landing', blockId: 'hero-main', props: { headline: 'Updated Live Headline' } },
        {
          op: 'add-block',
          pageId: 'details',
          block: {
            id: 'details-note',
            kind: 'callout',
            region: 'footer',
            props: { title: 'Added Atomically', body: 'Committed in one transaction.', tone: 'ok' },
          },
        },
        { op: 'navigate', pageId: 'details' },
      ],
    },
    safe,
  );
  assert.equal(committed.ok, true);
  if (!committed.ok) return;
  assert.equal(committed.webRevision, 2);
  assert.equal(committed.seq, 2);
  assert.equal(committed.activePageId, 'details');
  assert.equal(committed.snapshot.activePage?.blocks.length, 3);

  // 2. Duplicate transactionId rejected idempotently
  const dup = ctrl.applyTransaction(
    {
      transactionId: 'tx-001',
      baseRevision: 2,
      scope,
      ops: [{ op: 'navigate', pageId: 'landing' }],
    },
    safe,
  );
  assert.equal(dup.ok, false);
  if (!dup.ok) assert.equal(dup.code, 'duplicate_transaction');

  // 3. Stale baseRevision rejected
  const staleRev = ctrl.applyTransaction(
    {
      transactionId: 'tx-002',
      baseRevision: 1,
      scope,
      ops: [{ op: 'navigate', pageId: 'landing' }],
    },
    safe,
  );
  assert.equal(staleRev.ok, false);
  if (!staleRev.ok) assert.equal(staleRev.code, 'stale_revision');

  // 4. Stale scope (epoch or sessionGeneration mismatch) rejected
  const staleEpoch = ctrl.applyTransaction(
    {
      transactionId: 'tx-003',
      baseRevision: 2,
      scope: { ...scope, activationEpoch: 0 },
      ops: [{ op: 'navigate', pageId: 'landing' }],
    },
    safe,
  );
  assert.equal(staleEpoch.ok, false);
  if (!staleEpoch.ok) assert.equal(staleEpoch.code, 'stale_scope');

  ctrl.setSessionGeneration(3);
  const staleGen = ctrl.applyTransaction(
    {
      transactionId: 'tx-004',
      baseRevision: 2,
      scope, // still generation 2
      ops: [{ op: 'navigate', pageId: 'landing' }],
    },
    safe,
  );
  assert.equal(staleGen.ok, false);
  if (!staleGen.ok) assert.equal(staleGen.code, 'stale_scope');

  const scopeGen3 = { ...scope, sessionGeneration: 3 };

  // 5. Partial failure rolls back ALL ops and preserves last-good snapshot
  const partialFail = ctrl.applyTransaction(
    {
      transactionId: 'tx-005',
      baseRevision: 2,
      scope: scopeGen3,
      ops: [
        { op: 'navigate', pageId: 'landing' },
        {
          op: 'add-block',
          pageId: 'landing',
          block: {
            id: 'bad-block',
            kind: 'script' as never,
            props: { body: 'evil' } as never,
          },
        },
      ],
    },
    safe,
  );
  assert.equal(partialFail.ok, false);
  if (!partialFail.ok) assert.equal(partialFail.code, 'validation_failed');
  assert.equal(ctrl.publicState().webRevision, 2, 'failed transaction must not bump revision');
  assert.equal(ctrl.publicState().activePageId, 'details', 'failed transaction must roll back navigation too');

  // 6. STOP blocks navigation and transactions
  const stoppedNav = ctrl.navigate('landing', { stopped: true, muted: true, mode: 'blackout' });
  assert.equal(stoppedNav.ok, false);
  if (!stoppedNav.ok) assert.equal(stoppedNav.code, 'stopped');

  const stoppedTx = ctrl.applyTransaction(
    {
      transactionId: 'tx-006',
      baseRevision: 2,
      scope: scopeGen3,
      ops: [{ op: 'navigate', pageId: 'landing' }],
    },
    { stopped: true, muted: true, mode: 'blackout' },
  );
  assert.equal(stoppedTx.ok, false);
  if (!stoppedTx.ok) assert.equal(stoppedTx.code, 'stopped');
});

test('client fence ignores stale/duplicate events, triggers resync on sequence gap and handles epoch switch', () => {
  const client = createWebStageClient();
  const baseScope = { productionKey: 'aaaa1111bbbb2222', productionRevision: 1, activationEpoch: 1, sessionGeneration: 0 };
  const page1 = sampleDoc().pages[0]!;
  const page2 = sampleDoc().pages[1]!;

  // Initial event
  const r1 = client.acceptEvent({
    enabled: true,
    active: true,
    webRevision: 1,
    seq: 1,
    scope: baseScope,
    activePageId: 'landing',
    activePage: page1,
    pageOrder: [{ id: 'landing', title: 'Landing' }, { id: 'details', title: 'Details' }],
    document: sampleDoc(),
  });
  assert.equal(r1.action, 'render');

  // Duplicate event (same rev + seq) ignored
  const dup = client.acceptEvent({
    enabled: true,
    active: true,
    webRevision: 1,
    seq: 1,
    scope: baseScope,
    activePageId: 'landing',
    activePage: page1,
  });
  assert.equal(dup.action, 'ignore');
  assert.equal(dup.reason, 'duplicate');

  // Stale revision ignored
  const stale = client.acceptEvent({
    enabled: true,
    active: true,
    webRevision: 0,
    seq: 2,
    scope: baseScope,
    activePageId: 'landing',
    activePage: page1,
  });
  assert.equal(stale.action, 'ignore');
  assert.equal(stale.reason, 'stale_revision');

  // Stale epoch ignored
  const staleEpoch = client.acceptEvent({
    enabled: true,
    active: true,
    webRevision: 5,
    seq: 2,
    scope: { ...baseScope, activationEpoch: 0 },
    activePageId: 'details',
    activePage: page2,
  });
  assert.equal(staleEpoch.action, 'ignore');
  assert.equal(staleEpoch.reason, 'stale_scope');

  // Sequence gap (seq 1 -> seq 4) requests authoritative resync instead of applying partial jump
  const gap = client.acceptEvent({
    enabled: true,
    active: true,
    webRevision: 4,
    seq: 4,
    scope: baseScope,
    activePageId: 'details',
    activePage: page2,
  });
  assert.equal(gap.action, 'resync');
  assert.equal(gap.reason, 'sequence_gap');
  assert.equal(client.state().webRevision, 1, 'gap must not partially advance local baseline');

  // Authoritative snapshot resolves gap cleanly
  const synced = client.acceptSnapshot({
    enabled: true,
    active: true,
    webRevision: 4,
    seq: 4,
    scope: baseScope,
    activePageId: 'details',
    activePage: page2,
    document: sampleDoc(),
  });
  assert.equal(synced.action, 'render');
  assert.equal(client.state().webRevision, 4);
  assert.equal(client.state().activePageId, 'details');

  // Production switch to legacy (epoch 2, active: false) deactivates cleanly
  const deactivated = client.acceptEvent({
    enabled: true,
    active: false,
    webRevision: 5,
    seq: 5,
    scope: { ...baseScope, productionKey: 'cccc3333dddd4444', activationEpoch: 2 },
    activePageId: null,
    activePage: null,
  });
  assert.equal(deactivated.action, 'deactivate');
  assert.equal(client.state().active, false);
});

test('committed 3-page prototype cartridge passes full production preflight with local media assets', async () => {
  const root = resolve('examples/web-stage/web-stage-demo');
  const raw = JSON.parse(await readFile(join(root, 'production.json'), 'utf8')) as unknown;
  const result = await preflightProduction(raw, root, {
    exists: async (file) => {
      const target = resolveProductionAsset(root, file);
      if (!target) return false;
      try {
        return (await stat(target)).isFile();
      } catch {
        return false;
      }
    },
  });
  assert.equal(result.ok, true, `preflight findings: ${JSON.stringify(result.findings)}`);
  assert.ok(result.production?.webStage, 'prototype production must include validated webStage');
  assert.equal(result.production?.webStage?.pages.length, 3);
  assert.deepEqual(
    result.production?.webStage?.pages.map((p) => p.id),
    ['landing', 'architecture', 'roadmap'],
  );
  // Zero private notes or briefing inside the validated webStage document
  const serialized = JSON.stringify(result.production?.webStage);
  assert.doesNotMatch(serialized, /DIRECTOR-ONLY/);
});

test('client/web-stage.js never uses innerHTML, outerHTML, insertAdjacentHTML, eval or Function', async () => {
  const src = await readFile(resolve('client/web-stage.js'), 'utf8');
  const codeOnly = src
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('//') && !line.trimStart().startsWith('*'))
    .join('\n');
  for (const banned of ['.innerHTML', '.outerHTML', 'insertAdjacentHTML', 'eval(', 'new Function']) {
    assert.equal(codeOnly.includes(banned), false, `client/web-stage.js code must not contain ${banned}`);
  }
});
