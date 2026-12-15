// Real Chromium interaction audit for the Director console (Mission 010).
//
// Covers:
//   Phase A / #40: DOM reference audit, missing optional nodes, required
//                  fail-visible, independent panel init, STOP under panel
//                  failure, SSE connect/reconnect, continuity hydration,
//                  retention, resume preparation/execution, STOP/recovery,
//                  and deliberate failed API responses.
//   Phase C:       Rehearsal Studio + Reassemble (#39), Cartridge import/export
//                  (#37), Continuity + retention (#34), Provider settings
//                  with mocked responses only (#41), and live canvas
//                  pending/approved separation.
//
// Run with the existing Playwright installation:
//   PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/director-browser-check.ts

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  FIXTURE_BRIEFING,
  FIXTURE_DIRECTOR_NOTE,
  FIXTURE_NOTE,
  FIXTURE_SCENE_NOTE,
  api,
  launchChromium,
  pageText,
  postJson,
  screenshot,
  startDirectorFixture,
  waitForText,
  writeEvidence,
} from './browser-check-helpers.ts';

const results: Array<{ name: string; status: 'passed' | 'failed'; screenshot?: string; detail: string }> = [];
const { browser } = await launchChromium();

async function runScenario(name: string, fn: (ctx: { app: Awaited<ReturnType<typeof startDirectorFixture>>; page: any; context: any; events: any }) => Promise<{ screenshot?: string; detail?: string }>, options: Parameters<typeof startDirectorFixture>[0] = {}) {
  const app = await startDirectorFixture({ withProduction: true, ...options });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1100 }, acceptDownloads: true });
  const page = await context.newPage();
  const events: { pageErrors: string[]; consoleErrors: string[]; console: string[]; failedRequests: string[] } = {
    pageErrors: [],
    consoleErrors: [],
    console: [],
    failedRequests: [],
  };
  page.on('pageerror', (error: Error) => events.pageErrors.push(error.message));
  page.on('console', (msg: any) => {
    events.console.push(`${msg.type()}: ${msg.text()}`);
    if (msg.type() === 'error') events.consoleErrors.push(msg.text());
  });
  page.on('requestfailed', (request: any) => {
    events.failedRequests.push(`${request.method()} ${new URL(request.url()).pathname} ${request.failure()?.errorText ?? ''}`);
  });
  try {
    const outcome = await fn({ app, page, context, events });
    results.push({ name, status: 'passed', ...(outcome.screenshot ? { screenshot: outcome.screenshot } : {}), detail: outcome.detail ?? 'ok' });
    console.log(`PASS ${name} — ${outcome.detail ?? 'ok'}`);
  } catch (error) {
    results.push({ name, status: 'failed', detail: (error as Error).stack ?? String(error) });
    console.error(`FAIL ${name}:\n${(error as Error).stack ?? error}`);
  } finally {
    await context.close();
    await app.close();
  }
}

async function openDirector(page: any, app: { base: string }, hash = '') {
  await page.goto(`${app.base}/director${hash}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#stop', { timeout: 5000 });
}

async function goWorkspace(page: any, workspace: string) {
  const active = await page.getAttribute(`[data-workspace-link="${workspace}"]`, 'aria-current');
  if (active !== 'page') await page.click(`[data-workspace-link="${workspace}"]`);
  await page.waitForSelector(`[data-workspace="${workspace}"]:not([hidden])`, { timeout: 3000 });
}

async function rawHtmlReplacement(page: any, transform: (html: string) => string) {
  await page.route('**/director', async (route: any) => {
    const response = await route.fetch();
    const html = await response.text();
    await route.fulfill({ response, body: transform(html) });
  });
}

// --- Phase A: core boot, SSE, STOP and recovery ---------------------------

await runScenario('phase-a-core-boot-sse-stop-recovery', async ({ app, page, events }) => {
  await openDirector(page, app);
  await waitForText(page, '#link', /linked/);
  await waitForText(page, '#preview', /Opening/);
  assert.equal(await page.textContent('#counter'), '1 / 2');
  assert.equal(await page.getAttribute('#mode-slides', 'aria-pressed'), 'true');
  assert.equal(await page.isDisabled('#clear'), true);
  assert.equal(await page.isDisabled('#stop'), false);

  // SSE disconnect and reconnect: close every server stream, then let the
  // browser's EventSource reconnect and resync the state.
  app.bus.closeAll();
  await waitForText(page, '#link', /reconnecting/, 4000);
  await waitForText(page, '#link', /linked/, 6000);
  await waitForText(page, '#status', /reconnected/i, 4000);
  await waitForText(page, '#preview', /Opening/);

  // STOP and recovery through the shipped controls.
  await page.click('#stop');
  await page.waitForFunction(() => document.body.dataset.stopped === 'true');
  assert.equal(await page.isDisabled('#stop'), true);
  assert.equal(await page.isDisabled('#clear'), false);
  assert.equal(await page.isVisible('#stopped-banner'), true);
  assert.equal(app.stage.state().stopped, true);
  assert.equal(app.stage.state().mode, 'blackout');
  assert.equal(app.stage.state().muted, true);

  await page.click('#clear');
  await page.waitForFunction(() => document.body.dataset.stopped === 'false');
  assert.equal(await page.isDisabled('#stop'), false);
  assert.equal(await page.isDisabled('#clear'), true);
  assert.equal(app.stage.state().stopped, false);

  // Mute state is rendered and control wiring remains live.
  await page.click('#mute');
  await page.waitForFunction(() => document.querySelector('#mute')?.getAttribute('aria-pressed') === 'true');
  assert.equal(app.stage.state().muted, true);
  await page.click('#mute');
  await page.waitForFunction(() => document.querySelector('#mute')?.getAttribute('aria-pressed') === 'false');

  // Mode controls.
  await page.click('#mode-discuss');
  await page.waitForFunction(() => document.querySelector('#mode-discuss')?.getAttribute('aria-pressed') === 'true');
  assert.equal(app.stage.state().mode, 'discuss');
  await page.click('#mode-slides');
  await page.waitForFunction(() => document.querySelector('#mode-slides')?.getAttribute('aria-pressed') === 'true');

  assert.deepEqual(events.pageErrors, [], `unexpected page errors: ${events.pageErrors.join('; ')}`);
  const shot = await screenshot(page, 'director-phase-a-core.png');
  return { screenshot: shot, detail: 'SSE linked -> reconnecting -> linked; STOP latched and cleared; controls wired' };
});

// --- Phase A: missing optional nodes, missing required, panel failure ------

await runScenario('phase-a-missing-optional-nodes', async ({ app, page, events }) => {
  await rawHtmlReplacement(page, (html) =>
    html
      .replace(/<div id="provider-status"[^>]*>[\s\S]*?<\/div>/, '<!-- optional provider-status removed -->')
      .replace(/<button id="pair"[^>]*>[\s\S]*?<\/button>/, '<!-- optional pair button removed -->')
      .replace(/<div id="rehearsal-status"[^>]*>[\s\S]*?<\/div>/, '<!-- optional rehearsal-status removed -->')
      .replace(/<div id="live-canvas-preview"[^>]*><\/div>/, '<!-- optional live-canvas-preview removed -->')
      .replace(/<div id="audio-status"[^>]*>[\s\S]*?<\/div>/, '<!-- optional audio-status removed -->'),
  );
  await openDirector(page, app);
  await waitForText(page, '#link', /linked/);
  await waitForText(page, '#preview', /Opening/);
  await waitForText(page, '#continuity-status', /Retention off/);
  assert.equal(await page.isDisabled('#stop'), false);
  await page.click('#stop');
  await page.waitForFunction(() => document.body.dataset.stopped === 'true');
  assert.equal(app.stage.state().stopped, true);
  assert.deepEqual(events.pageErrors, [], `missing optional nodes caused page errors: ${events.pageErrors.join('; ')}`);
  const shot = await screenshot(page, 'director-missing-optional.png');
  return { screenshot: shot, detail: 'optional panel DOM removed; boot, continuity hydration and STOP still work' };
});

await runScenario('phase-a-required-control-fails-visibly', async ({ app, page, events }) => {
  await rawHtmlReplacement(page, (html) =>
    html.replace(/<button id="next"[^>]*>[\s\S]*?<\/button>/, '<!-- required next control removed -->'),
  );
  await openDirector(page, app);
  await waitForText(page, '#link', /linked/);
  await waitForText(page, '#director-alert', /#next/);
  assert.equal(await page.isVisible('#director-alert'), true);
  assert.equal(await page.isDisabled('#stop'), false);
  await page.click('#stop');
  await page.waitForFunction(() => document.body.dataset.stopped === 'true');
  assert.equal(app.stage.state().stopped, true);
  assert.deepEqual(events.pageErrors, [], `required missing node threw: ${events.pageErrors.join('; ')}`);
  const shot = await screenshot(page, 'director-required-missing.png');
  return { screenshot: shot, detail: 'missing required #next reported visibly; STOP remained operational' };
});

await runScenario('phase-a-panel-init-failure-stop-survives', async ({ app, page, events }) => {
  await page.addInitScript(() => {
    const original = Element.prototype.addEventListener;
    Element.prototype.addEventListener = function patchedAddEventListener(this: Element, type: string, listener: any, options: any) {
      if (this && (this.id === 'provider-key' || this.id === 'pair')) {
        throw new Error(`simulated panel bind failure for #${this.id}`);
      }
      return original.call(this, type, listener, options);
    } as typeof Element.prototype.addEventListener;
  });
  await openDirector(page, app);
  await waitForText(page, '#link', /linked/);
  await waitForText(page, '#director-alert', /panel|failed/i, 4000);
  await waitForText(page, '#continuity-status', /Retention off/);
  await page.click('#stop');
  await page.waitForFunction(() => document.body.dataset.stopped === 'true');
  assert.equal(app.stage.state().stopped, true);
  assert.deepEqual(events.pageErrors, [], `panel failure escaped: ${events.pageErrors.join('; ')}`);
  const shot = await screenshot(page, 'director-panel-failure-stop.png');
  return { screenshot: shot, detail: 'simulated provider/pairing bind failure caught; continuity hydrated; STOP latched' };
});

// --- Phase A: deliberate failed API responses ------------------------------

await runScenario('phase-a-failed-api-responses', async ({ app, page, events }) => {
  await page.route('**/api/provider/status', (route: any) =>
    route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'simulated provider outage' }) }),
  );
  await page.route('**/api/continuity/status', (route: any) =>
    route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'simulated continuity outage' }) }),
  );
  await page.route('**/api/update/status', (route: any) =>
    route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'simulated update outage' }) }),
  );
  await page.route('**/api/stage/state', (route: any) =>
    route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'simulated state outage' }) }),
  );
  await openDirector(page, app);
  await waitForText(page, '#provider-status', /unavailable \(HTTP 503\)/i);
  await waitForText(page, '#continuity-status', /unavailable \(HTTP 500\)/i);
  await waitForText(page, '#update-status', /unavailable/i);
  await waitForText(page, '#status', /Could not read the initial stage state/i);
  // SSE still delivered state, and STOP still works even with every failed GET.
  await waitForText(page, '#preview', /Opening/);
  await page.click('#stop');
  await page.waitForFunction(() => document.body.dataset.stopped === 'true');
  assert.equal(app.stage.state().stopped, true);
  assert.deepEqual(events.pageErrors, [], `failed API responses produced page errors: ${events.pageErrors.join('; ')}`);
  // Error recovery after the failure is lifted.
  await page.unroute('**/api/provider/status');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await waitForText(page, '#provider-status', /Configured/i);
  const shot = await screenshot(page, 'director-failed-api.png');
  return { screenshot: shot, detail: '500/503 responses rendered visibly; SSE state and STOP stayed operational; reload recovered' };
});

// --- Phase A + C: continuity status, retention, resume, notes, clear ------

await runScenario('phase-a-c-continuity-retention-resume', async ({ app, page, events }) => {
  await openDirector(page, app);
  await waitForText(page, '#link', /linked/);
  await waitForText(page, '#continuity-status', /Retention off/);
  await goWorkspace(page, 'conversation');
  assert.equal(await page.getAttribute('#continuity-retention', 'aria-pressed'), 'false');
  assert.equal(await page.isDisabled('#continuity-resume'), true);
  assert.equal(await page.isDisabled('#continuity-clear'), true);

  let failRetentionOnce = true;
  await page.route('**/api/continuity/retention', async (route: any) => {
    if (failRetentionOnce) {
      failRetentionOnce = false;
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'simulated retention failure' }) });
      return;
    }
    await route.continue();
  });
  await page.click('#continuity-retention');
  await waitForText(page, '#continuity-status', /simulated retention failure/);
  assert.equal(await page.getAttribute('#continuity-retention', 'aria-pressed'), 'false');
  await page.click('#continuity-retention');
  await waitForText(page, '#continuity-status', /Retention on/);
  assert.equal(await page.getAttribute('#continuity-retention', 'aria-pressed'), 'true');
  assert.equal(await page.textContent('#continuity-retention'), 'Retention on');

  // Checkpoint via the real API, then hydrate through a fresh page load.
  const checkpoint = await postJson(app.base, '/api/continuity/checkpoint', {
    turns: [{ role: 'user', text: 'Retained fact for browser resume', completed: true }],
    openQuestions: [{ text: 'Who follows up?' }],
  });
  assert.equal(checkpoint.status, 200, JSON.stringify(checkpoint.body));
  assert.equal(checkpoint.body.stored, true);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await waitForText(page, '#continuity-status', /Retention on .* resume ready/);
  assert.equal(await page.isDisabled('#continuity-resume'), false);
  assert.equal(await page.isDisabled('#continuity-clear'), false);

  // Resume preparation (button) and execution (next session receives briefing).
  await page.click('#continuity-resume');
  await waitForText(page, '#continuity-status', /Resume armed/);
  const session = await postJson(app.base, '/api/sessions', { sdp: `v=0\r\n${'x'.repeat(40)}` });
  assert.equal(session.status, 201, JSON.stringify(session.body));
  assert.match(session.body.context.rehydration.briefing, /Retained fact for browser resume/);
  assert.equal(session.body.context.rehydration.providerConversationIdentity, 'does_not_persist');

  // Notes require consent; saved notes stay director-side and do not reach audience.
  await page.fill('#continuity-notes', FIXTURE_NOTE);
  await page.click('#continuity-save-notes');
  await waitForText(page, '#continuity-status', /consent/i);
  let storedNotes = await api(app.base, '/api/continuity/notes');
  assert.doesNotMatch(storedNotes.text, new RegExp(FIXTURE_NOTE));
  await page.check('#continuity-consent');
  await page.click('#continuity-save-notes');
  await waitForText(page, '#continuity-status', /Meeting notes saved/);
  storedNotes = await api(app.base, '/api/continuity/notes');
  assert.match(storedNotes.body.meetingNotes, new RegExp(FIXTURE_NOTE));

  const audienceState = await api(app.base, '/api/stage/state');
  assert.doesNotMatch(audienceState.text, /PRIVATE-REHEARSAL-NOTE|PRIVATE-BRIEFING|PRIVATE-DIRECTOR-NOTE|PRIVATE-SCENE-NOTE/);
  const audiencePage = await page.context().newPage();
  await audiencePage.goto(`${app.base}/stage`, { waitUntil: 'domcontentloaded' });
  const audienceText = await pageText(audiencePage);
  assert.doesNotMatch(audienceText, /PRIVATE-REHEARSAL-NOTE|PRIVATE-BRIEFING|PRIVATE-DIRECTOR-NOTE|PRIVATE-SCENE-NOTE/);
  await audiencePage.close();

  // Clear requires confirmation; dismiss keeps it, accept deletes it.
  let dialogMessage = '';
  page.once('dialog', async (dialog: any) => {
    dialogMessage = dialog.message();
    await dialog.dismiss();
  });
  await page.click('#continuity-clear');
  await page.waitForTimeout(100);
  let statusNow = await api(app.base, '/api/continuity/status');
  assert.equal(statusNow.body.checkpoint.exists, true, 'dismissed confirmation must not delete checkpoint');
  assert.match(dialogMessage, /Delete this production checkpoint/i);
  page.once('dialog', async (dialog: any) => {
    await dialog.accept();
  });
  await page.click('#continuity-clear');
  await waitForText(page, '#continuity-status', /no checkpoint/);
  assert.equal(await page.inputValue('#continuity-notes'), '');
  statusNow = await api(app.base, '/api/continuity/status');
  assert.equal(statusNow.body.checkpoint.exists, false);
  assert.deepEqual(events.pageErrors, [], `continuity flow page errors: ${events.pageErrors.join('; ')}`);

  const shot = await screenshot(page, 'director-continuity.png');
  return { screenshot: shot, detail: 'status hydrated; retention failed once then succeeded; resume armed and consumed once; notes consent; clear confirmation' };
});

// --- Phase C: Rehearsal Studio and Reassemble ------------------------------

await runScenario('phase-c-rehearsal-studio-reassemble', async ({ app, page, events }) => {
  await openDirector(page, app);
  await waitForText(page, '#link', /linked/);
  await goWorkspace(page, 'rehearsal');
  await page.waitForFunction(() => {
    const select = document.querySelector('#rehearsal-select');
    return Boolean(select && [...(select as HTMLSelectElement).options].some((o) => o.value === 'alpha'));
  });
  await page.selectOption('#rehearsal-select', 'alpha');
  await page.click('#rehearsal-start');
  await waitForText(page, '#rehearsal-status', /Draft r0/);
  assert.match(await page.textContent('#rehearsal-notes'), /No notes yet/);
  assert.match(await page.textContent('#rehearsal-corrections'), /No corrections yet/);

  // Error recovery on empty note.
  await page.click('#rehearsal-add-note');
  await waitForText(page, '#rehearsal-status', /Write a note first/);

  // Add, accept and reject notes.
  await page.fill('#rehearsal-note-text', FIXTURE_NOTE);
  await page.click('#rehearsal-add-note');
  await waitForText(page, '#rehearsal-notes', new RegExp(`${FIXTURE_NOTE} \\[proposed\\]`));
  await page.locator('#rehearsal-notes > div', { hasText: FIXTURE_NOTE }).getByRole('button', { name: 'Accept' }).click();
  await waitForText(page, '#rehearsal-notes', new RegExp(`${FIXTURE_NOTE} \\[accepted\\]`));
  await page.fill('#rehearsal-note-text', 'Rejected rehearsal note');
  await page.click('#rehearsal-add-note');
  await waitForText(page, '#rehearsal-notes', /Rejected rehearsal note \[proposed\]/);
  await page.locator('#rehearsal-notes > div', { hasText: 'Rejected rehearsal note' }).getByRole('button', { name: 'Reject' }).click();
  await waitForText(page, '#rehearsal-notes', /Rejected rehearsal note \[rejected\]/);

  // Add corrections: one accepted title fix, one rejected body change.
  await page.selectOption('#rehearsal-correction-kind', 'scene-title');
  await page.selectOption('#rehearsal-correction-scene', 'opening');
  await page.fill('#rehearsal-correction-value', 'A better opening');
  await page.click('#rehearsal-add-correction');
  await waitForText(page, '#rehearsal-corrections', /scene-title · opening \[proposed\]/);
  await page.locator('#rehearsal-corrections > div', { hasText: 'scene-title' }).getByRole('button', { name: 'Accept' }).click();
  await waitForText(page, '#rehearsal-corrections', /scene-title · opening \[accepted\]/);

  await page.selectOption('#rehearsal-correction-kind', 'scene-body');
  await page.selectOption('#rehearsal-correction-scene', 'problem');
  await page.fill('#rehearsal-correction-value', 'Do not apply this body change');
  await page.click('#rehearsal-add-correction');
  await waitForText(page, '#rehearsal-corrections', /scene-body · problem \[proposed\]/);
  await page.locator('#rehearsal-corrections > div', { hasText: 'scene-body' }).getByRole('button', { name: 'Reject' }).click();
  await waitForText(page, '#rehearsal-corrections', /scene-body · problem \[rejected\]/);

  // Local narration audio replacement -> correction -> accepted.
  await page.selectOption('#rehearsal-correction-scene', 'opening');
  await page.setInputFiles('#rehearsal-audio-file', {
    name: 'fresh.wav',
    mimeType: 'audio/wav',
    buffer: Buffer.from('RIFF-FRESH-AUDIO'),
  });
  await page.click('#rehearsal-upload-audio');
  await waitForText(page, '#rehearsal-corrections', /narration-audio · opening \[proposed\]/);
  await page.locator('#rehearsal-corrections > div', { hasText: 'narration-audio' }).getByRole('button', { name: 'Accept' }).click();
  await waitForText(page, '#rehearsal-corrections', /narration-audio · opening \[accepted\]/);

  // Preview accepted-only diff; reassemble builds a new revision without activation.
  await page.fill('#rehearsal-new-id', 'alpha-rehearsed');
  await page.click('#rehearsal-preview');
  await waitForText(page, '#rehearsal-preview-summary', /Ready: 2 accepted change\(s\) → alpha-rehearsed revision 2/);
  await waitForText(page, '#rehearsal-narration', /opening · current/);
  const before = app.stage.state();
  await page.click('#rehearsal-reassemble');
  await waitForText(page, '#rehearsal-status', /Reassembled alpha-rehearsed revision 2/);
  await waitForText(page, '#rehearsal-preview-summary', /Installed alpha-rehearsed revision 2/);
  assert.deepEqual(app.stage.state(), before, 'reassemble must not touch the live stage');
  assert.equal(app.runtime.active(), null, 'reassemble must not activate');
  const installed = JSON.parse(await readFile(join(app.productionsDir, 'alpha-rehearsed', 'production.json'), 'utf8'));
  assert.equal(installed.revision, 2);
  assert.equal(installed.scenes[0].title, 'A better opening');
  assert.equal(installed.scenes[1].body, 'Problem body', 'rejected body correction must not apply');
  assert.equal(installed.scenes[0].narration.audioState, 'current');
  assert.equal(installed.scenes[0].notes, FIXTURE_SCENE_NOTE, 'private scene notes remain in the production');
  // The director-only draft API still holds the private rehearsal note; the
  // audience state and page do not contain any private material.
  const draft = await api(app.base, '/api/rehearsal/draft?productionId=alpha&productionRevision=1');
  assert.equal(draft.status, 200, JSON.stringify(draft.body));
  assert.match(draft.text, new RegExp(FIXTURE_NOTE));
  const audienceState = await api(app.base, '/api/stage/state');
  assert.doesNotMatch(audienceState.text, /PRIVATE-REHEARSAL-NOTE|PRIVATE-BRIEFING|PRIVATE-DIRECTOR-NOTE|PRIVATE-SCENE-NOTE/);
  const audiencePage = await page.context().newPage();
  await audiencePage.goto(`${app.base}/stage`, { waitUntil: 'domcontentloaded' });
  assert.doesNotMatch(await pageText(audiencePage), /PRIVATE-REHEARSAL-NOTE|PRIVATE-BRIEFING|PRIVATE-DIRECTOR-NOTE|PRIVATE-SCENE-NOTE/);
  await audiencePage.close();
  assert.deepEqual(events.pageErrors, [], `rehearsal flow page errors: ${events.pageErrors.join('; ')}`);
  const shot = await screenshot(page, 'director-rehearsal.png');
  return { screenshot: shot, detail: 'notes/corrections/audio accept-reject; preview 2 accepted changes; commit installed r2 without activation; private notes not in audience' };
});

// --- Phase C: Cartridge import/export --------------------------------------

await runScenario('phase-c-cartridge-import-export', async ({ app, page, events }) => {
  await openDirector(page, app);
  await waitForText(page, '#link', /linked/);
  await goWorkspace(page, 'productions');
  await page.waitForFunction(() => {
    const select = document.querySelector('#cartridge-export-select');
    return Boolean(select && [...(select as HTMLSelectElement).options].some((o) => o.value === 'alpha'));
  });
  assert.match(await page.textContent('#cartridge-status'), /No cartridge selected/);

  // Preview with no file -> visible validation error.
  await page.click('#cartridge-preview');
  await waitForText(page, '#cartridge-status', /Choose a \.stagemind file first/);

  // Export sanitized and private through the real UI.
  let downloadPromise = page.waitForEvent('download');
  await page.click('#cartridge-export');
  let download = await downloadPromise;
  const sanitizedPath = await download.path();
  const sanitizedBytes = await readFile(sanitizedPath);
  assert.equal(sanitizedBytes.subarray(0, 2).toString('hex'), '504b', 'cartridge download must be a ZIP');
  await waitForText(page, '#cartridge-export-status', /Downloaded .*\(sanitized\)/);

  await page.check('#cartridge-include-private');
  downloadPromise = page.waitForEvent('download');
  await page.click('#cartridge-export');
  download = await downloadPromise;
  const privatePath = await download.path();
  const privateBytes = await readFile(privatePath);
  assert.ok(privateBytes.length >= sanitizedBytes.length, 'private export includes authored material');
  await waitForText(page, '#cartridge-export-status', /private content included/);

  // Upload private cartridge -> preview -> cancel cleanup.
  await page.setInputFiles('#cartridge-file', {
    name: 'alpha-r1.stagemind',
    mimeType: 'application/zip',
    buffer: privateBytes,
  });
  await page.click('#cartridge-preview');
  await waitForText(page, '#cartridge-status', /Preview ready/);
  assert.match(await page.textContent('#cartridge-preview-summary'), /alpha show \(alpha\)/);
  assert.equal(await page.isDisabled('#cartridge-install'), false);
  assert.equal(await page.isDisabled('#cartridge-conflict'), false);
  await page.click('#cartridge-cancel');
  await waitForText(page, '#cartridge-status', /Preview cancelled/);
  assert.equal(await page.isDisabled('#cartridge-install'), true);

  // Preview again; exercise confirmation / missing new-id guards, then install new ID.
  await page.setInputFiles('#cartridge-file', {
    name: 'alpha-r1.stagemind',
    mimeType: 'application/zip',
    buffer: privateBytes,
  });
  await page.click('#cartridge-preview');
  await waitForText(page, '#cartridge-status', /Preview ready/);
  await page.selectOption('#cartridge-conflict', 'replace');
  await page.click('#cartridge-install');
  await waitForText(page, '#cartridge-status', /Confirm replacement before installing/);
  await page.selectOption('#cartridge-conflict', 'new-id');
  await page.click('#cartridge-install');
  await waitForText(page, '#cartridge-status', /Enter a new production ID/);
  await page.fill('#cartridge-new-id', 'alpha-copy');
  const before = app.stage.state();
  await page.click('#cartridge-install');
  await waitForText(page, '#cartridge-status', /Installed alpha-copy revision 1/);
  assert.match(await page.textContent('#cartridge-status'), /not active/i);
  assert.deepEqual(app.stage.state(), before, 'cartridge install must not move the live show');
  assert.equal(app.runtime.active(), null, 'cartridge install must not activate');
  await page.waitForFunction(() => {
    const select = document.querySelector('#cartridge-export-select');
    return Boolean(select && [...(select as HTMLSelectElement).options].some((o) => o.value === 'alpha-copy'));
  });

  // Invalid upload recovers visibly without breaking the panel.
  await page.setInputFiles('#cartridge-file', {
    name: 'broken.stagemind',
    mimeType: 'application/zip',
    buffer: Buffer.from('not a valid zip'),
  });
  await page.click('#cartridge-preview');
  await waitForText(page, '#cartridge-status', /refused|invalid/i);
  assert.equal(await page.isDisabled('#cartridge-install'), true);

  // Activate via the director production panel and verify audience/remote payloads
  // contain no private material.
  await page.waitForFunction(() => {
    const select = document.querySelector('#production-select');
    return Boolean(select && [...(select as HTMLSelectElement).options].some((o) => o.value === 'alpha'));
  });
  await page.selectOption('#production-select', 'alpha');
  await page.click('#production-activate');
  await waitForText(page, '#production-status', /Active: alpha show \(alpha\)/);
  const audienceState = await api(app.base, '/api/stage/state');
  const remoteLayout = await api(app.base, '/api/remote/layout');
  assert.doesNotMatch(`${audienceState.text}\n${remoteLayout.text}`, /PRIVATE-REHEARSAL-NOTE|PRIVATE-BRIEFING|PRIVATE-DIRECTOR-NOTE|PRIVATE-SCENE-NOTE/);
  const audiencePage = await page.context().newPage();
  await audiencePage.goto(`${app.base}/stage`, { waitUntil: 'domcontentloaded' });
  const audienceText = await pageText(audiencePage);
  assert.doesNotMatch(audienceText, /PRIVATE-REHEARSAL-NOTE|PRIVATE-BRIEFING|PRIVATE-DIRECTOR-NOTE|PRIVATE-SCENE-NOTE/);
  await audiencePage.close();
  // No credential value is exposed in the director document.
  assert.doesNotMatch(await pageText(page), /sk-fixture-not-real/);
  assert.deepEqual(events.pageErrors, [], `cartridge flow page errors: ${events.pageErrors.join('; ')}`);
  const shot = await screenshot(page, 'director-cartridge.png');
  return { screenshot: shot, detail: 'sanitized/private download; preview/cancel; replace confirmation + new-id validation; install not active; private content absent from audience/remote; invalid upload recovered; production activation checked' };
});

// --- Phase C: Provider settings with mocked responses only -----------------

await runScenario('phase-c-provider-settings-mocked', async ({ app, page, events }) => {
  const secretTest = 'sk-browser-test-secret-1234';
  const secretApplyFail = 'sk-browser-apply-fail-5678';
  const secretApplyOk = 'sk-browser-apply-ok-9999';
  const providerRequests: Array<{ path: string; method: string; body: any; headers: Record<string, string> }> = [];
  const externalRequests: string[] = [];
  let applyAttempts = 0;
  let lastProbe: any = null;
  const baseStatus = {
    configured: true,
    source: 'environment',
    startupSource: 'environment',
    model: 'gpt-live-1.1',
    persistence: 'session-only',
    restartRestores: 'environment',
    precedence: 'OPENAI_API_KEY is the startup credential. Restart restores the environment key.',
    liveReadiness: 'unverified',
    lastCheckedAt: null,
    lastProbe: null,
    replacing: false,
    activeSessions: 0,
    rolloverArmed: false,
    replacementAllowed: true,
    replacementBlockedReason: null,
  };
  const authProbe = {
    family: 'authenticated',
    status: 200,
    code: null,
    requestId: 'req-mock',
    retryAfterSeconds: null,
    checkedAt: Date.now(),
    latencyMs: 9,
    model: 'gpt-live-1.1',
    metadataAuthenticated: true,
    credentialAccepted: true,
    modelVisible: true,
    liveReadiness: 'unverified',
    message: 'Metadata authenticated. Live readiness is unverified.',
  };
  page.on('request', (request: any) => {
    const url = new URL(request.url());
    if (!['127.0.0.1', 'localhost'].includes(url.hostname)) externalRequests.push(request.url());
  });
  await page.route('**/api/provider/**', async (route: any) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    let body: any = null;
    try {
      body = request.postData() ? JSON.parse(request.postData()) : null;
    } catch {
      body = request.postData();
    }
    providerRequests.push({ path, method: request.method(), body, headers: request.headers() });
    if (path === '/api/provider/status') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ provider: { ...baseStatus, lastProbe, lastCheckedAt: lastProbe ? lastProbe.checkedAt : null } }),
      });
      return;
    }
    if (path === '/api/provider/test') {
      if (!body?.key) {
        lastProbe = authProbe;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ probe: authProbe, generation: 0, liveReadiness: 'unverified' }),
      });
      return;
    }
    if (path === '/api/provider/apply') {
      applyAttempts += 1;
      if (applyAttempts === 1) {
        await route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'An active live session blocks replacement.' }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          applied: true,
          probe: authProbe,
          status: { ...baseStatus, source: 'runtime', lastProbe: authProbe, lastCheckedAt: authProbe.checkedAt },
          liveReadiness: 'unverified',
        }),
      });
      return;
    }
    await route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'not found' }) });
  });

  await openDirector(page, app);
  await goWorkspace(page, 'setup');
  await waitForText(page, '#provider-status', /Configured \(environment\)/);
  await waitForText(page, '#provider-summary', /Provider unchecked/);
  await waitForText(page, '#provider-details', /Live readiness: unverified/);
  assert.match(await page.textContent('#provider-details'), /Configured: yes \(not proof of validity\)/);
  assert.equal(await page.inputValue('#provider-key'), '');
  assert.equal(await page.getAttribute('#provider-key', 'type'), 'password');
  assert.equal(await page.isDisabled('#provider-test-candidate'), true);
  assert.equal(await page.isDisabled('#provider-apply'), true);
  assert.deepEqual(
    providerRequests.filter((entry) => entry.path !== '/api/provider/status'),
    [],
    'loading the panel must only read status, never test or apply',
  );

  // Reveal/hide is explicit and never prefilled.
  await page.click('#provider-reveal');
  assert.equal(await page.getAttribute('#provider-key', 'type'), 'text');
  assert.equal(await page.getAttribute('#provider-reveal', 'aria-pressed'), 'true');
  await page.click('#provider-reveal');
  assert.equal(await page.getAttribute('#provider-key', 'type'), 'password');
  assert.equal(await page.getAttribute('#provider-reveal', 'aria-pressed'), 'false');

  // Current key test: no candidate secret in the body.
  await page.click('#provider-test-current');
  await waitForText(page, '#provider-diag', /Metadata authenticated/);
  await waitForText(page, '#provider-summary', /Metadata verified/);
  const currentTest = providerRequests.find((entry) => entry.path === '/api/provider/test');
  assert.deepEqual(currentTest?.body, {});

  // Candidate test: cleared on submission, never echoed or stored.
  await page.fill('#provider-key', secretTest);
  assert.equal(await page.isDisabled('#provider-test-candidate'), false);
  assert.equal(await page.isDisabled('#provider-apply'), false);
  await page.click('#provider-test-candidate');
  await waitForText(page, '#provider-diag', /Metadata authenticated/);
  assert.equal(await page.inputValue('#provider-key'), '', 'candidate is cleared after test');
  const candidateTest = providerRequests.filter((entry) => entry.path === '/api/provider/test').at(-1);
  assert.deepEqual(candidateTest?.body, { key: secretTest });
  assert.equal(await page.isDisabled('#provider-test-candidate'), true);

  // Apply failure keeps previous status and reports visibly.
  await page.fill('#provider-key', secretApplyFail);
  await page.click('#provider-apply');
  await waitForText(page, '#provider-diag', /active live session blocks replacement/);
  assert.equal(await page.inputValue('#provider-key'), '');
  assert.match(await page.textContent('#provider-details'), /Effective source: environment/);
  const failedApply = providerRequests.filter((entry) => entry.path === '/api/provider/apply').at(-1);
  assert.deepEqual(failedApply?.body, { key: secretApplyFail, confirm: true });

  // Retry succeeds and swaps to runtime.
  await page.fill('#provider-key', secretApplyOk);
  await page.click('#provider-apply');
  await waitForText(page, '#provider-details', /Effective source: runtime/);
  await waitForText(page, '#provider-diag', /Replacement applied/);
  assert.equal(await page.inputValue('#provider-key'), '');
  const okApply = providerRequests.filter((entry) => entry.path === '/api/provider/apply').at(-1);
  assert.deepEqual(okApply?.body, { key: secretApplyOk, confirm: true });

  // No credential exposure in DOM, storage, URL, resource names or console.
  const docState = await page.evaluate(() => ({
    text: `${document.body.innerText}\n${document.body.textContent ?? ''}`,
    inputs: [...document.querySelectorAll('input')].map((input: any) => input.value),
    local: JSON.stringify(localStorage),
    session: JSON.stringify(sessionStorage),
    url: location.href,
    resources: performance.getEntriesByType('resource').map((entry: any) => entry.name).join('\n'),
    title: document.title,
  }));
  const secrets = [secretTest, secretApplyFail, secretApplyOk];
  for (const secret of secrets) {
    assert.doesNotMatch(docState.text, new RegExp(secret), `secret leaked to DOM: ${secret}`);
    assert.equal(docState.inputs.some((value: string) => value.includes(secret)), false, 'secret retained in an input');
    assert.doesNotMatch(docState.local, new RegExp(secret));
    assert.doesNotMatch(docState.session, new RegExp(secret));
    assert.doesNotMatch(docState.url, new RegExp(secret));
    assert.doesNotMatch(docState.resources, new RegExp(secret));
    assert.doesNotMatch(docState.title, new RegExp(secret));
    assert.equal(events.console.some((line) => line.includes(secret)), false, 'secret appeared in console');
  }
  for (const entry of providerRequests) {
    assert.doesNotMatch(entry.headers.authorization ?? '', new RegExp('Bearer sk-'));
  }
  assert.deepEqual(externalRequests, [], `unexpected external requests: ${externalRequests.join(', ')}`);
  assert.deepEqual(events.pageErrors, [], `provider flow page errors: ${events.pageErrors.join('; ')}`);
  const shot = await screenshot(page, 'director-provider.png');
  return { screenshot: shot, detail: 'mocked status/test/apply; no prefill; candidate cleared; 409 recovery then runtime swap; no secret in DOM/storage/URL/console; zero external requests' };
});

// --- Phase C / #38 adjacent: live canvas pending vs approved separation ----

await runScenario('phase-c-live-canvas-pending-approved', async ({ app, page, events }) => {
  const mode = await postJson(app.base, '/api/stage/command', { type: 'mode', mode: 'discuss' });
  assert.equal(mode.status, 200, JSON.stringify(mode.body));
  const authoring = await postJson(app.base, '/api/live-canvas/authoring', { enabled: true });
  assert.equal(authoring.status, 200, JSON.stringify(authoring.body));
  await openDirector(page, app);
  await waitForText(page, '#link', /linked/);
  await goWorkspace(page, 'conversation');
  await waitForText(page, '#live-canvas-status', /Approved r0 · pending none/);
  assert.equal(await page.isDisabled('#live-approve'), true);
  assert.equal(await page.isDisabled('#live-reject'), true);
  assert.equal(await page.isDisabled('#live-undo'), true);

  const audiencePage = await page.context().newPage();
  await audiencePage.goto(`${app.base}/stage`, { waitUntil: 'domcontentloaded' });
  const patch = await postJson(app.base, '/api/live-canvas/patch', {
    baseRevision: 0,
    requestId: 'browser-pending-1',
    ops: [{ op: 'add', element: { id: 'pending-box-1', kind: 'rect', x: 20, y: 20, w: 120, h: 80, fill: 'accent' } }],
  });
  assert.equal(patch.status, 200, JSON.stringify(patch.body));
  assert.equal(patch.body.pendingRevision, 1);
  assert.equal(patch.body.direct, false);

  await waitForText(page, '#live-canvas-status', /pending 1/, 6000);
  await waitForText(page, '#live-canvas-summary', /Pending revision 1 \(director-only; not published\)/, 6000);
  await waitForText(page, '#live-canvas-preview', /Pending r1 — not published/, 6000);
  assert.equal(await page.isDisabled('#live-approve'), false);
  assert.equal(await page.isDisabled('#live-reject'), false);
  // Pending content is not public and not on the audience stage.
  const hiddenPublic = await api(app.base, '/api/stage/visual/live-sketch');
  assert.equal(hiddenPublic.status, 404, 'pending draft must not be publicly fetchable');
  const statePending = await api(app.base, '/api/stage/state');
  assert.equal(statePending.body.canvas, null);
  assert.doesNotMatch(await pageText(audiencePage), /pending-box-1|Pending revision/i);

  // Approve exact revision; public route now serves it and audience receives it.
  await page.click('#live-approve');
  await waitForText(page, '#live-canvas-status', /Approved r1/, 6000);
  await waitForText(page, '#live-canvas-summary', /Approved revision 1 is public/, 6000);
  assert.equal(await page.isDisabled('#live-approve'), true);
  const publicVisual = await api(app.base, '/api/stage/visual/live-sketch');
  assert.equal(publicVisual.status, 200);
  assert.equal(publicVisual.body.document.id, 'live-sketch');
  assert.match(publicVisual.text, /pending-box-1/);
  const stateApproved = await api(app.base, '/api/stage/state');
  assert.equal(stateApproved.body.canvas?.documentId, 'live-sketch');
  await audiencePage.waitForSelector('#canvas svg', { timeout: 6000 });
  assert.match(await audiencePage.evaluate(() => document.querySelector('#canvas')?.innerHTML ?? ''), /pending-box-1|rect|svg/);

  // STOP blocks approval/undo visually and on the server, clear still works.
  await page.click('#stop');
  await page.waitForFunction(() => document.body.dataset.stopped === 'true');
  await waitForText(page, '#live-canvas-status', /STOP/, 6000);
  assert.equal(await page.isDisabled('#live-undo'), true);
  const blockedPatch = await postJson(app.base, '/api/live-canvas/patch', {
    baseRevision: 1,
    requestId: 'browser-pending-2',
    ops: [{ op: 'add', element: { id: 'stopped-box', kind: 'rect', x: 30, y: 30, w: 20, h: 20, fill: 'accent' } }],
  });
  assert.equal(blockedPatch.status, 409);
  assert.equal(await page.isDisabled('#live-clear'), false);
  await audiencePage.close();
  assert.deepEqual(events.pageErrors, [], `live canvas flow page errors: ${events.pageErrors.join('; ')}`);
  const shot = await screenshot(page, 'director-live-canvas.png');
  return { screenshot: shot, detail: 'pending director-only (public 404, audience absent) -> approve exact revision -> public + audience svg; STOP blocks patch/undo and keeps clear' };
});

// --- Director canvas workspace: fit, zoom, divider, expanded, memory --------

async function seedLargeLiveCanvas(base: string, batches = 4) {
  for (let batch = 0; batch < batches; batch += 1) {
    const ops: unknown[] = [];
    for (let i = 0; i < 20; i += 1) {
      const n = batch * 20 + i;
      const col = n % 10;
      const row = Math.floor(n / 10);
      if (n % 3 === 0) {
        ops.push({ op: 'add', element: { id: `large-box-${n}`, kind: 'rect', x: 40 + col * 120, y: 16 + row * 36, w: 92, h: 24, fill: 'accent' } });
      } else if (n % 3 === 1) {
        ops.push({ op: 'add', element: { id: `large-line-${n}`, kind: 'line', x1: 40 + col * 120, y1: 20 + row * 36 + 12, x2: 132 + col * 120, y2: 36 + row * 36 + 4, stroke: 'ink', strokeWidth: 2 } });
      } else {
        ops.push({ op: 'add', element: { id: `large-text-${n}`, kind: 'text', x: 50 + col * 120, y: 38 + row * 36, text: `Large item ${n}`, size: 12 } });
      }
    }
    const result = await postJson(base, '/api/live-canvas/patch', {
      baseRevision: batch,
      requestId: `large-batch-${batch}`,
      ops,
    });
    assert.equal(result.status, 200, `large drawing patch ${batch}: ${JSON.stringify(result.body)}`);
  }
}

await runScenario('director-canvas-fit-divider-expanded-large', async ({ app, page, events }) => {
  await postJson(app.base, '/api/stage/command', { type: 'mode', mode: 'discuss' });
  await postJson(app.base, '/api/live-canvas/authoring', { enabled: true });
  await seedLargeLiveCanvas(app.base, 4);

  const conversationState = {
    showControlEnabled: true,
    audioOutput: 'off',
    speech: {},
    live: {
      status: 'disconnected',
      model: 'gpt-live-1.1',
      backendModel: 'gpt-live-1.1',
      generation: 'g1',
      sessionId: 'sess-ui-fixture',
      messages: [
        { role: 'user', content: 'Mocked history: draw the large diagram' },
        { role: 'assistant', content: 'Mocked history: pending draft ready' },
      ],
      toolActivity: [],
      usage: {},
      metrics: {},
    },
  };
  await page.route('**/api/live-canvas/conversation/state', (route: any) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ conversation: conversationState }) }),
  );

  const requests: string[] = [];
  page.on('request', (request: any) => {
    const url = new URL(request.url());
    if (url.origin === app.base) requests.push(`${request.method()} ${url.pathname}`);
  });

  const canvasMetrics = () => page.evaluate(() => {
    const viewport = document.querySelector('#live-canvas-viewport') as HTMLElement | null;
    const svg = document.querySelector('#live-canvas-preview svg') as SVGSVGElement | null;
    if (!viewport || !svg) return null;
    const viewportRect = viewport.getBoundingClientRect();
    const svgRect = svg.getBoundingClientRect();
    const input = document.querySelector('#live-conv-input') as HTMLTextAreaElement | null;
    const inputRect = input?.getBoundingClientRect();
    const viewBox = (svg.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number);
    return {
      viewport: {
        clientWidth: viewport.clientWidth,
        clientHeight: viewport.clientHeight,
        scrollWidth: viewport.scrollWidth,
        scrollHeight: viewport.scrollHeight,
        left: viewportRect.left,
        top: viewportRect.top,
        right: viewportRect.right,
        bottom: viewportRect.bottom,
      },
      svg: {
        width: svgRect.width,
        height: svgRect.height,
        left: svgRect.left,
        top: svgRect.top,
        right: svgRect.right,
        bottom: svgRect.bottom,
        naturalWidth: viewBox[2] ?? 0,
        naturalHeight: viewBox[3] ?? 0,
        preserveAspectRatio: svg.getAttribute('preserveAspectRatio'),
        elementCount: svg.querySelectorAll('[data-sketch-id]').length,
      },
      caption: document.querySelector('#live-canvas-preview .canvas-caption')?.textContent ?? '',
      zoomLabel: document.querySelector('#live-canvas-zoom-label')?.textContent ?? '',
      inputValue: input?.value ?? '',
      inputRect: inputRect ? { top: inputRect.top, bottom: inputRect.bottom, left: inputRect.left, right: inputRect.right, width: inputRect.width, height: inputRect.height } : null,
      messages: document.querySelector('#live-conv-messages')?.textContent ?? '',
      status: document.querySelector('#live-conv-status')?.textContent ?? '',
      expanded: document.querySelector('#conversation-layout')?.classList.contains('canvas-expanded') === true,
      pageScrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
    };
  });

  function assertFit(metrics: any, context: string, options: { allowScrolling?: boolean } = {}) {
    assert.ok(metrics, `${context}: canvas metrics missing`);
    const ratio = metrics.svg.width / metrics.svg.height;
    const naturalRatio = metrics.svg.naturalWidth / metrics.svg.naturalHeight;
    assert.ok(Math.abs(ratio - naturalRatio) < 0.02, `${context}: aspect ratio drifted (${ratio} vs ${naturalRatio})`);
    assert.ok(metrics.svg.left >= metrics.viewport.left - 1, `${context}: drawing clipped on the left`);
    assert.ok(metrics.svg.right <= metrics.viewport.right + 1, `${context}: drawing clipped on the right`);
    assert.ok(metrics.svg.top >= metrics.viewport.top - 1, `${context}: drawing clipped on top`);
    assert.ok(metrics.svg.bottom <= metrics.viewport.bottom + 1, `${context}: drawing clipped on the bottom`);
    if (!options.allowScrolling) {
      assert.ok(
        metrics.viewport.scrollWidth <= metrics.viewport.clientWidth + 1,
        `${context}: fit mode must not scroll horizontally (${metrics.viewport.scrollWidth} > ${metrics.viewport.clientWidth})`,
      );
      assert.ok(
        metrics.viewport.scrollHeight <= metrics.viewport.clientHeight + 1,
        `${context}: fit mode must not scroll vertically (${metrics.viewport.scrollHeight} > ${metrics.viewport.clientHeight})`,
      );
    }
  }

  await openDirector(page, app, '#conversation');
  await waitForText(page, '#link', /linked/);
  await waitForText(page, '#live-canvas-preview', /Pending r4 — not published/, 6000);
  await page.waitForSelector('#live-canvas-preview svg', { timeout: 6000 });
  await waitForText(page, '#live-conv-messages', /Mocked history: draw the large diagram/);
  await page.waitForTimeout(200);

  // Pending drawing is still isolated from the public stage/API.
  const pendingPublic = await api(app.base, '/api/stage/visual/live-sketch');
  assert.equal(pendingPublic.status, 404, 'pending large drawing must not be publicly fetchable');

  // Large drawing fits automatically, preserves aspect ratio and needs no scrolling.
  const fit = await canvasMetrics();
  assert.ok(fit, 'canvas metrics must be available');
  assert.ok(fit.svg.elementCount >= 80, `expected a large dense drawing, saw ${fit.svg.elementCount} elements`);
  assert.equal(fit.zoomLabel, 'Fit');
  assert.equal(fit.caption, 'Pending r4 — not published');
  assertFit(fit, 'initial fit');

  // Allow AI show actions is directly in Conversation and controls the server flag.
  assert.equal(await page.isVisible('#ai-control'), true);
  assert.equal(
    await page.evaluate(() => document.querySelector('#ai-control')?.closest('section[data-workspace]')?.getAttribute('data-workspace')),
    'conversation',
  );
  await page.check('#ai-control');
  await waitForText(page, '#ai-control-status', /enabled/i);
  const aiState = await api(app.base, '/api/show/ai');
  assert.equal(aiState.body.enabled, true, 'Conversation AI control must enable show actions');

  // Approve the exact revision; public drawing now appears and pending disappears.
  await page.click('#live-approve');
  await waitForText(page, '#live-canvas-status', /Approved r4/, 6000);
  await waitForText(page, '#live-canvas-preview', /Approved r4/, 6000);
  const approvedPublic = await api(app.base, '/api/stage/visual/live-sketch');
  assert.equal(approvedPublic.status, 200, 'approved large drawing must be public');
  assert.match(approvedPublic.text, /large-box-\d+|large-text-\d+/);

  // Save approved drawing to visual memory and verify scaled thumbnail.
  await waitForText(page, '#live-memory-status', /Enabled/i, 6000);
  await page.fill('#live-memory-title', 'Large dense diagram');
  await page.click('#live-memory-save');
  await waitForText(page, '#live-memory-message', /Saved/i, 6000);
  await page.waitForSelector('.memory-thumb svg', { timeout: 6000 });
  const thumbs = await page.evaluate(() =>
    [...document.querySelectorAll('.memory-thumb')].map((thumb) => {
      const svg = thumb.querySelector('svg');
      const thumbRect = thumb.getBoundingClientRect();
      const svgRect = svg?.getBoundingClientRect();
      return {
        thumbWidth: thumb.clientWidth,
        thumbHeight: thumb.clientHeight,
        scrollWidth: thumb.scrollWidth,
        scrollHeight: thumb.scrollHeight,
        svgWidth: svgRect?.width ?? 0,
        svgHeight: svgRect?.height ?? 0,
        svgPreserve: svg?.getAttribute('preserveAspectRatio') ?? '',
        thumbRight: thumbRect.right,
        svgRight: svgRect?.right ?? 0,
      };
    }),
  );
  assert.ok(thumbs.length >= 1, 'visual memory should render a thumbnail');
  for (const thumb of thumbs) {
    assert.ok(thumb.svgWidth > 0 && thumb.svgHeight > 0, 'thumbnail svg must render');
    assert.ok(thumb.svgWidth <= thumb.thumbWidth + 1 && thumb.svgHeight <= thumb.thumbHeight + 1, 'thumbnail svg must fit its box');
    assert.ok(thumb.scrollWidth <= thumb.thumbWidth + 1 && thumb.scrollHeight <= thumb.thumbHeight + 1, 'thumbnail must not overflow');
    assert.equal(thumb.svgPreserve, 'xMidYMid meet', 'thumbnail must preserve aspect ratio');
  }

  // Zoom In / Zoom Out / Fit controls keep the drawing scaled predictably.
  const atFit = await canvasMetrics();
  await page.click('#live-canvas-zoom-in');
  await page.waitForTimeout(80);
  const zoom125 = await canvasMetrics();
  assert.equal(zoom125.zoomLabel, '125%');
  assert.ok(zoom125.svg.width > atFit.svg.width * 1.2 && zoom125.svg.height > atFit.svg.height * 1.2, 'Zoom In must enlarge the drawing');
  assert.equal(await page.isDisabled('#live-canvas-fit'), false);
  await page.click('#live-canvas-zoom-in');
  await page.waitForTimeout(80);
  const zoom156 = await canvasMetrics();
  assert.equal(zoom156.zoomLabel, '156%');
  await page.click('#live-canvas-zoom-out');
  await page.waitForTimeout(80);
  const zoomBack = await canvasMetrics();
  assert.equal(zoomBack.zoomLabel, '125%');
  assert.ok(zoomBack.svg.width < zoom156.svg.width, 'Zoom Out must shrink the drawing');
  await page.click('#live-canvas-fit');
  await page.waitForTimeout(100);
  const refit = await canvasMetrics();
  assert.equal(refit.zoomLabel, 'Fit');
  assertFit(refit, 'fit after zoom controls');

  // Expanded canvas workspace: larger canvas, chat history/draft/input preserved.
  await page.fill('#live-conv-input', 'draft survives resize and expand');
  await page.click('#live-canvas-expand');
  await page.waitForFunction(() => document.querySelector('#conversation-layout')?.classList.contains('canvas-expanded'));
  await page.waitForTimeout(220);
  const expanded = await canvasMetrics();
  assert.equal(expanded.expanded, true);
  assert.ok(expanded.viewport.clientHeight > refit.viewport.clientHeight + 100, 'expanded canvas must be taller');
  assert.equal(expanded.zoomLabel, 'Fit · expanded');
  assert.equal(expanded.inputValue, 'draft survives resize and expand');
  assert.match(expanded.messages, /Mocked history: pending draft ready/);
  assert.ok(expanded.inputRect && expanded.inputRect.width > 0 && expanded.inputRect.height > 0, 'composer input must remain visible');
  assert.ok(expanded.inputRect.top >= 0 && expanded.inputRect.bottom <= expanded.innerHeight + 1, `composer input must stay on screen while expanded (${expanded.inputRect.top}-${expanded.inputRect.bottom} vs ${expanded.innerHeight})`);
  assertFit(expanded, 'expanded fit');
  for (const selector of ['#stop', '#mute', '#mode-blackout', '#prev', '#next']) {
    assert.equal(await page.isVisible(selector), true, `${selector} must stay visible in expanded canvas workspace`);
  }
  await page.click('#stop');
  await page.waitForFunction(() => document.body.dataset.stopped === 'true');
  await page.click('#clear');
  await page.waitForFunction(() => document.body.dataset.stopped === 'false');
  assert.equal((await canvasMetrics()).inputValue, 'draft survives resize and expand');

  await page.click('#live-canvas-zoom-in');
  await page.waitForTimeout(80);
  assert.equal((await canvasMetrics()).zoomLabel, '125% · expanded');
  await page.click('#live-canvas-restore');
  await page.waitForFunction(() => !document.querySelector('#conversation-layout')?.classList.contains('canvas-expanded'));
  await page.waitForTimeout(150);
  const restored = await canvasMetrics();
  assert.equal(restored.expanded, false);
  assert.equal(restored.zoomLabel, 'Fit');
  assert.equal(restored.inputValue, 'draft survives resize and expand');
  assert.match(restored.messages, /Mocked history: draw the large diagram/);
  assertFit(restored, 'restored fit');

  // Draggable divider resizes the conversation and canvas columns in place.
  const dividerBox = await page.locator('#conversation-divider').boundingBox();
  const leftBefore = await page.locator('#live-conversation-panel').boundingBox();
  const canvasBefore = await page.locator('#live-canvas-panel').boundingBox();
  assert.ok(dividerBox && leftBefore && canvasBefore, 'divider and panels must be laid out');
  await page.mouse.move(dividerBox.x + dividerBox.width / 2, dividerBox.y + 120);
  await page.mouse.down();
  await page.mouse.move(dividerBox.x + dividerBox.width / 2 + 130, dividerBox.y + 120, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(150);
  const leftAfter = await page.locator('#live-conversation-panel').boundingBox();
  const canvasAfter = await page.locator('#live-canvas-panel').boundingBox();
  const splitValue = await page.getAttribute('#conversation-divider', 'aria-valuenow');
  assert.ok(leftAfter && canvasAfter);
  assert.ok(leftAfter.width > leftBefore.width + 80, `drag must widen conversation panel (${leftBefore.width} -> ${leftAfter.width})`);
  assert.ok(canvasAfter.width < canvasBefore.width - 80, `drag must narrow canvas panel (${canvasBefore.width} -> ${canvasAfter.width})`);
  assert.ok(Number(splitValue) > 48, 'divider aria-valuenow must track the split');
  const afterDrag = await canvasMetrics();
  assert.equal(afterDrag.inputValue, 'draft survives resize and expand');
  assertFit(afterDrag, 'fit after divider resize');
  assert.ok(afterDrag.pageScrollWidth <= afterDrag.innerWidth + 1, 'divider resize must not cause page horizontal overflow');
  await page.focus('#conversation-divider');
  const beforeKey = Number(await page.getAttribute('#conversation-divider', 'aria-valuenow'));
  await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(80);
  assert.ok(Number(await page.getAttribute('#conversation-divider', 'aria-valuenow')) < beforeKey, 'keyboard divider adjustment must work');

  // Workspace transitions preserve chat history, draft, session/generation state.
  await goWorkspace(page, 'show');
  await goWorkspace(page, 'setup');
  await goWorkspace(page, 'conversation');
  await page.waitForTimeout(120);
  const afterTransition = await canvasMetrics();
  assert.equal(afterTransition.inputValue, 'draft survives resize and expand');
  assert.match(afterTransition.messages, /Mocked history: draw the large diagram/);
  assert.match(afterTransition.status, /generation g1/);
  assert.match(afterTransition.status, /session sess-ui-fixture/);
  assertFit(afterTransition, 'workspace transition fit');

  // Multiple viewport sizes: fit stays scroll-free and composer/STOP stay reachable.
  for (const viewport of [{ width: 1366, height: 768 }, { width: 1024, height: 768 }, { width: 760, height: 720 }]) {
    await page.setViewportSize(viewport);
    await goWorkspace(page, 'conversation');
    await page.waitForTimeout(180);
    const normal = await canvasMetrics();
    assert.ok(normal, `metrics missing at ${viewport.width}x${viewport.height}`);
    assert.ok(normal.pageScrollWidth <= normal.innerWidth + 1, `page must not overflow at ${viewport.width}px`);
    assertFit(normal, `${viewport.width}x${viewport.height} normal fit`);
    await page.locator('#live-conv-input').scrollIntoViewIfNeeded();
    assert.equal(await page.isVisible('#live-conv-input'), true, `composer must remain visible at ${viewport.width}px`);
    assert.equal(await page.isVisible('#stop'), true, `STOP must remain visible at ${viewport.width}px`);

    await page.click('#live-canvas-expand');
    await page.waitForFunction(() => document.querySelector('#conversation-layout')?.classList.contains('canvas-expanded'));
    await page.waitForTimeout(200);
    const expandedAtSize = await canvasMetrics();
    assert.ok(expandedAtSize, `expanded metrics missing at ${viewport.width}x${viewport.height}`);
    assert.ok(expandedAtSize.pageScrollWidth <= expandedAtSize.innerWidth + 1, `expanded page must not overflow at ${viewport.width}px`);
    assertFit(expandedAtSize, `${viewport.width}x${viewport.height} expanded fit`);
    await page.locator('#live-conv-input').scrollIntoViewIfNeeded();
    assert.equal(await page.isVisible('#live-conv-input'), true, `expanded composer must remain visible at ${viewport.width}px`);
    assert.equal(await page.isVisible('#stop'), true, `expanded STOP must remain visible at ${viewport.width}px`);
    assert.equal((await canvasMetrics()).inputValue, 'draft survives resize and expand');
    await page.click('#live-canvas-restore');
    await page.waitForFunction(() => !document.querySelector('#conversation-layout')?.classList.contains('canvas-expanded'));
    await page.waitForTimeout(120);
  }

  const forbidden = requests.filter((entry) =>
    /^POST \/api\/(sessions|provider\/(test|apply)|live-canvas\/conversation\/(connect|message)|stage\/(narration\/control|music\/control))/.test(entry),
  );
  assert.deepEqual(forbidden, [], `canvas resizing/expansion must not call provider or audio endpoints: ${forbidden.join(', ')}`);

  await page.setViewportSize({ width: 1366, height: 768 });
  await goWorkspace(page, 'conversation');
  if (!(await page.isDisabled('#live-canvas-fit'))) await page.click('#live-canvas-fit');
  await page.waitForTimeout(150);
  const shot = await screenshot(page, 'director-canvas-large-fit.png');
  await page.click('#live-canvas-expand');
  await page.waitForFunction(() => document.querySelector('#conversation-layout')?.classList.contains('canvas-expanded'));
  await page.waitForTimeout(200);
  await screenshot(page, 'director-canvas-expanded.png');
  await page.click('#live-canvas-restore');
  await page.waitForFunction(() => !document.querySelector('#conversation-layout')?.classList.contains('canvas-expanded'));
  await page.waitForTimeout(120);

  // Height-constrained tall drawing still fits wholly inside the canvas.
  await postJson(app.base, '/api/stage/command', { type: 'mode', mode: 'discuss' });
  const tallDocument = {
    version: 1,
    id: 'live-sketch',
    width: 520,
    components: [
      {
        kind: 'sketch',
        id: 'live',
        title: 'Tall drawing fit check',
        illustrative: true,
        source: 'Chromium fit fixture',
        width: 520,
        height: 1400,
        elements: [
          { id: 'tall-frame', kind: 'rect', x: 20, y: 20, w: 480, h: 1360, fill: 'paper', stroke: 'accent', strokeWidth: 4 },
          { id: 'tall-top', kind: 'text', x: 60, y: 80, text: 'Top of tall drawing', size: 28, color: 'ink' },
          { id: 'tall-bottom', kind: 'text', x: 60, y: 1340, text: 'Bottom of tall drawing', size: 28, color: 'ink' },
        ],
      },
    ],
  };
  const proposed = app.liveCanvas.proposeDocument(tallDocument, { stopped: false, muted: false, mode: 'discuss' });
  assert.equal(proposed.ok, true, `tall drawing proposal: ${JSON.stringify(proposed)}`);
  await waitForText(page, '#live-canvas-preview', /Pending r5 — not published/, 6000);
  await page.waitForTimeout(220);
  const tallFit = await canvasMetrics();
  assert.ok(tallFit, 'tall drawing metrics missing');
  assertFit(tallFit, 'tall drawing fit');
  assert.ok(tallFit.svg.height > tallFit.svg.width, 'tall drawing must remain portrait');
  assert.ok(tallFit.svg.height >= tallFit.viewport.clientHeight * 0.6, 'tall drawing should use the available height');
  const tallPublic = await api(app.base, '/api/stage/visual/live-sketch');
  assert.equal(tallPublic.status, 200, 'previous approved drawing remains public');
  assert.doesNotMatch(tallPublic.text, /Tall drawing fit check|tall-frame|Bottom of tall drawing/, 'pending tall drawing must stay director-only');
  await screenshot(page, 'director-canvas-tall-fit.png');

  assert.deepEqual(events.pageErrors, [], `canvas workspace page errors: ${events.pageErrors.join('; ')}`);
  return { screenshot: shot, detail: 'large 80-element drawing and tall drawing fit both axes without scrolling; zoom in/out/fit; draggable and keyboard divider; expanded workspace keeps composer/history/session and persistent safety controls; memory thumbnails scale; AI control in Conversation; pending/approved isolation; 1366/1024/760 viewports' };
}, { visualMemory: { enabled: true } });

// --- Director task-based workspaces, persistence, deep links, narrow view --

await runScenario('director-workspaces-persistence-narrow', async ({ app, page, context, events }) => {
  const requests: string[] = [];
  let documentLoads = 0;
  page.on('request', (request: any) => {
    const url = new URL(request.url());
    if (url.origin === app.base) requests.push(`${request.method()} ${url.pathname}`);
  });
  page.on('load', () => { documentLoads += 1; });
  await page.addInitScript(() => { (window as any).__navigationMarker = 'kept'; });
  await openDirector(page, app);
  await waitForText(page, '#link', /linked/);
  await waitForText(page, '#preview', /Opening/);

  const duplicateIds = await page.evaluate(() => {
    const ids = [...document.querySelectorAll('[id]')].map((el) => el.id);
    return ids.filter((id, index) => ids.indexOf(id) !== index);
  });
  assert.deepEqual(duplicateIds, [], 'Director document must not ship duplicate ids');

  assert.equal(await page.isVisible('[data-workspace="show"]'), true);
  assert.equal(await page.getAttribute('[data-workspace-link="show"]', 'aria-current'), 'page');
  assert.match(page.url(), /#show$/);
  for (const workspace of ['conversation', 'productions', 'rehearsal', 'setup', 'diagnostics']) {
    assert.equal(await page.isVisible(`[data-workspace="${workspace}"]`), false, `${workspace} must start hidden`);
  }
  assert.equal(await page.isVisible('#first-run'), true, 'first-run checklist should be visible until completed or hidden');

  // Checklist shortcuts open the relevant workspace and focus the target panel.
  await page.click('#first-run [data-go-workspace="setup"][data-go-target="audio-panel"]');
  await page.waitForSelector('[data-workspace="setup"]:not([hidden])', { timeout: 3000 });
  assert.equal(await page.getAttribute('[data-workspace-link="setup"]', 'aria-current'), 'page');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'audio-panel');
  await page.click('#provider-summary');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'provider');

  // Every workspace keeps the persistent strip safety controls visible and live.
  for (const workspace of ['show', 'conversation', 'productions', 'rehearsal', 'setup', 'diagnostics']) {
    await goWorkspace(page, workspace);
    for (const selector of ['#stop', '#clear', '#mute', '#mode-blackout', '#prev', '#next', '#link']) {
      assert.equal(await page.isVisible(selector), true, `${selector} must stay visible in ${workspace}`);
    }
    await page.click('#stop');
    await page.waitForFunction(() => document.body.dataset.stopped === 'true');
    assert.equal(app.stage.state().stopped, true, `STOP from ${workspace} must latch`);
    await page.click('#clear');
    await page.waitForFunction(() => document.body.dataset.stopped === 'false');
    assert.equal(app.stage.state().stopped, false, `clear from ${workspace} must clear`);
  }

  // Unsent conversation text and page/session state survive workspace switches.
  await goWorkspace(page, 'conversation');
  await page.fill('#live-conv-input', 'unsent draft across navigation');
  await goWorkspace(page, 'show');
  await goWorkspace(page, 'setup');
  await goWorkspace(page, 'conversation');
  assert.equal(await page.inputValue('#live-conv-input'), 'unsent draft across navigation');
  assert.equal(await page.evaluate(() => (window as any).__navigationMarker), 'kept');
  assert.equal(documentLoads, 1, 'workspace navigation must not reload the document');

  // Keyboard navigation with arrow keys switches workspace without losing focus.
  await goWorkspace(page, 'show');
  await page.focus('[data-workspace-link="show"]');
  await page.keyboard.press('ArrowRight');
  await page.waitForSelector('[data-workspace="conversation"]:not([hidden])', { timeout: 3000 });
  assert.equal(await page.getAttribute('[data-workspace-link="conversation"]', 'aria-current'), 'page');

  // No navigation action may open a provider session, send a message or start/show audio.
  const forbidden = requests.filter((entry) =>
    /^POST \/api\/(sessions|provider\/(test|apply)|live-canvas\/conversation\/(connect|message)|stage\/(narration\/control|music\/control))/.test(entry),
  );
  assert.deepEqual(forbidden, [], `navigation must not trigger provider or audio commands: ${forbidden.join(', ')}`);

  // Deep links (workspace and panel ids) open the right workspace.
  const deep = await context.newPage();
  await deep.goto(`${app.base}/director#provider`, { waitUntil: 'domcontentloaded' });
  await deep.waitForSelector('[data-workspace="setup"]:not([hidden])', { timeout: 5000 });
  assert.equal(await deep.getAttribute('[data-workspace-link="setup"]', 'aria-current'), 'page');
  await deep.evaluate(() => { location.hash = '#conversation'; });
  await deep.waitForSelector('[data-workspace="conversation"]:not([hidden])', { timeout: 3000 });
  assert.equal(await deep.getAttribute('[data-workspace-link="conversation"]', 'aria-current'), 'page');
  await deep.close();

  // Laptop and narrow viewport layout checks: no horizontal scroll and STOP on screen.
  for (const viewport of [{ width: 1366, height: 768 }, { width: 1024, height: 768 }, { width: 760, height: 720 }]) {
    await page.setViewportSize(viewport);
    for (const workspace of ['show', 'conversation', 'productions', 'rehearsal', 'setup', 'diagnostics']) {
      await goWorkspace(page, workspace);
      await page.waitForTimeout(40);
      const layout = await page.evaluate(() => {
        const stop = document.querySelector('#stop')?.getBoundingClientRect();
        const nav = document.querySelector('#workspace-nav')?.getBoundingClientRect();
        return {
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          stopLeft: stop?.left ?? -1,
          stopRight: stop?.right ?? -1,
          stopWidth: stop?.width ?? 0,
          navRight: nav?.right ?? 0,
        };
      });
      assert.ok(
        layout.scrollWidth <= layout.innerWidth + 1,
        `${workspace} must not overflow horizontally at ${viewport.width}px (${layout.scrollWidth} > ${layout.innerWidth})`,
      );
      assert.ok(layout.stopWidth > 0 && layout.stopLeft >= 0 && layout.stopRight <= layout.innerWidth + 1, `STOP must stay on screen at ${viewport.width}px`);
    }
  }
  await page.setViewportSize({ width: 1366, height: 768 });
  await goWorkspace(page, 'show');
  const showShot = await screenshot(page, 'director-workspaces-show.png');
  await goWorkspace(page, 'conversation');
  await screenshot(page, 'director-workspaces-conversation.png');
  await page.setViewportSize({ width: 760, height: 720 });
  await goWorkspace(page, 'show');
  await screenshot(page, 'director-workspaces-narrow.png');
  assert.deepEqual(events.pageErrors, [], `workspace flow page errors: ${events.pageErrors.join('; ')}`);
  return { screenshot: showShot, detail: 'six workspaces, unique ids, strip safety controls live everywhere, draft/session preserved, keyboard and hash deep links, no automatic provider/audio calls, narrow layouts without horizontal scrolling' };
});

await browser.close();
const passed = results.filter((entry) => entry.status === 'passed').length;
const failed = results.filter((entry) => entry.status === 'failed').length;
const evidencePath = await writeEvidence('director-browser-evidence.json', {
  generatedAt: new Date().toISOString(),
  total: results.length,
  passed,
  failed,
  results,
});
console.log(`\nDirector browser scenarios: ${passed}/${results.length} passed, ${failed} failed`);
console.log(`Evidence: ${evidencePath}`);
if (failed > 0) process.exit(1);
