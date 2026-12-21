// Mission 014 — real multi-browser production rehearsal.
//
// Launches an isolated production fixture on loopback with real Director,
// audience /stage and paired remote Chromium pages, bounded real GPT-Live typed
// calls, explicit speech output ownership, visual memory and emergency STOP.
// Evidence includes synchronized Director/stage screenshots and actual DOM
// measurements plus API usage/cost metrics.

import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  api,
  launchChromium,
  postJson,
  startDirectorFixture,
} from './browser-check-helpers.ts';
import { DEFAULT_GPT_LIVE_MODEL, GPT_LIVE_PRICING } from '../server/gpt-live-session.ts';

const EVIDENCE_DIR = resolve('.stagemind/mission-014');
const SHOT_DIR = join(EVIDENCE_DIR, 'screenshots');
const MEMORY_DIR = join(EVIDENCE_DIR, 'visual-memory');
const LIVE_MODEL = process.env.OPENAI_LIVE_MODEL?.trim() || DEFAULT_GPT_LIVE_MODEL;
const BACKEND_MODEL = process.env.OPENAI_BACKEND_MODEL?.trim() || 'gpt-5.4-mini';

interface RehearsalStep {
  index: number;
  label: string;
  at: string;
  ok: boolean;
  detail?: string;
  director: Record<string, unknown>;
  stage: Record<string, unknown>;
  remote?: Record<string, unknown>;
  screenshots?: string[];
  extra?: Record<string, unknown>;
}

function wait(ms: number) {
  return new Promise((resolveWait) => setTimeout(resolveWait, ms));
}

async function showDirectorWorkspace(page: any, workspace: string) {
  const active = await page.getAttribute(`[data-workspace-link="${workspace}"]`, 'aria-current');
  if (active !== 'page') await page.click(`[data-workspace-link="${workspace}"]`);
  await page.waitForSelector(`[data-workspace="${workspace}"]:not([hidden])`, { timeout: 5000 });
}

async function main(): Promise<void> {
  if (!(process.env.OPENAI_API_KEY ?? '').trim()) {
    throw new Error('Run with OPENAI_API_KEY configured, for example: node --env-file=/home/mark/.env scripts/mission-014-rehearsal-check.ts');
  }
  await mkdir(SHOT_DIR, { recursive: true });
  await rm(MEMORY_DIR, { recursive: true, force: true });

  const { browser: realBrowser } = await launchChromium();
  const app = await startDirectorFixture({
    withProduction: true,
    withNarration: false,
    retentionDefault: false,
    visualMemory: { enabled: true, dir: MEMORY_DIR },
    gptLive: {
      apiKey: process.env.OPENAI_API_KEY,
      silentFrameCount: 20,
      silentFrameIntervalMs: 80,
      speakQuietMs: 1500,
      connectTimeoutMs: 20_000,
      messageTimeoutMs: 120_000,
      audioTimeoutMs: 20_000,
      terminateTimeoutMs: 8_000,
    },
  });
  const base = app.base;
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const externalRequests: string[] = [];
  const httpErrors: string[] = [];
  const mediaRequests: string[] = [];
  const steps: RehearsalStep[] = [];
  const screenshots: string[] = [];
  let screenshotIndex = 0;

  function instrumentPage(page: any) {
    page.on('response', (response: any) => {
      if (response.status() >= 400) httpErrors.push(`${response.status()} ${response.url()}`);
    });
    page.on('pageerror', (error: Error) => pageErrors.push(error.message));
    page.on('console', (message: any) => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });
    page.on('request', (request: any) => {
      const url = request.url();
      if (!url.startsWith('http://127.0.0.1:') && !url.startsWith('data:') && !url.startsWith('blob:')) externalRequests.push(url);
    });
  }

  const directorContext = await realBrowser.newContext({ viewport: { width: 1520, height: 1080 } });
  const stageContext = await realBrowser.newContext({ viewport: { width: 1400, height: 900 } });
  const remoteContext = await realBrowser.newContext({ viewport: { width: 430, height: 860 } });

  async function prepareAudioInstrumentation(page: any) {
    await page.addInitScript(() => {
      window.__liveAudioSources = [];
      window.__micRequested = false;
      window.__cameraRequested = false;
      try {
        Object.defineProperty(navigator, 'mediaDevices', {
          configurable: true,
          value: {
            getUserMedia: async () => {
              window.__micRequested = true;
              throw new Error('microphone permission must not be requested');
            },
            getDisplayMedia: async () => {
              window.__cameraRequested = true;
              throw new Error('camera permission must not be requested');
            },
          },
        });
      } catch {
        // static checks also cover getUserMedia.
      }
      class InstrumentedAudioContext {
        constructor() {
          this._sources = [];
        }
        createBuffer(channels: number, length: number, sampleRate: number) {
          const data = new Float32Array(length);
          return { numberOfChannels: channels, length, sampleRate, duration: length / sampleRate, getChannelData: () => data };
        }
        createBufferSource() {
          const source = {
            buffer: null,
            started: false,
            stopped: false,
            startedAt: 0,
            stoppedAt: 0,
            connect() {},
            start() {
              source.started = true;
              source.startedAt = Date.now();
              window.__liveAudioSources.push(source);
            },
            stop() {
              source.stopped = true;
              source.stoppedAt = Date.now();
            },
          };
          return source;
        }
        resume() { return Promise.resolve(); }
        get destination() { return {}; }
      }
      window.AudioContext = InstrumentedAudioContext;
      window.webkitAudioContext = InstrumentedAudioContext;
    });
  }

  const directorPage = await directorContext.newPage();
  const stagePage = await stageContext.newPage();
  const remotePage = await remoteContext.newPage();
  for (const page of [directorPage, stagePage, remotePage]) {
    instrumentPage(page);
    await prepareAudioInstrumentation(page);
  }

  async function directorDom() {
    return directorPage.evaluate(() => ({
      liveCanvasStatus: document.querySelector('#live-canvas-status')?.textContent ?? '',
      liveCanvasSummary: document.querySelector('#live-canvas-summary')?.textContent ?? '',
      convStatus: document.querySelector('#live-conv-status')?.textContent ?? '',
      convMessage: document.querySelector('#live-conv-message')?.textContent ?? '',
      convTools: document.querySelector('#live-conv-tools')?.textContent ?? '',
      convUsage: document.querySelector('#live-conv-usage')?.textContent ?? '',
      convMessages: [...document.querySelectorAll('#live-conv-messages > *')].slice(-4).map((entry) => entry.textContent ?? ''),
      audioOwner: document.querySelector('#live-conv-audio-owner')?.value ?? '',
      speakChecked: document.querySelector('#live-conv-speak')?.checked === true,
      authoring: document.querySelector('#live-authoring')?.checked === true,
      draftInspection: document.querySelector('#live-draft-inspection')?.checked === true,
      directMode: document.querySelector('#live-direct')?.checked === true,
      aiControl: document.querySelector('#ai-control')?.checked === true,
      memoryStatus: document.querySelector('#live-memory-status')?.textContent ?? '',
      memoryMessage: document.querySelector('#live-memory-message')?.textContent ?? '',
      memoryListText: document.querySelector('#live-memory-list')?.textContent ?? '',
      speech: window.__directorLiveSpeech?.stats?.() ?? null,
      audioSources: (window.__liveAudioSources ?? []).map((source: any) => ({ started: source.started, stopped: source.stopped })),
    }));
  }

  async function stageDom() {
    return stagePage.evaluate(() => {
      const canvas = document.querySelector('#canvas');
      const svg = canvas?.querySelector('svg');
      return {
        title: document.querySelector('#title')?.textContent ?? '',
        body: document.querySelector('#body')?.textContent ?? '',
        slideNo: document.querySelector('#slide-no')?.textContent ?? '',
        mode: document.body.dataset.mode ?? '',
        stopped: document.body.dataset.stopped ?? '',
        muted: document.body.dataset.muted ?? '',
        canvasData: document.body.dataset.canvas ?? '',
        canvasHidden: canvas ? canvas.hidden : null,
        canvasSvgCount: canvas ? canvas.querySelectorAll('svg').length : 0,
        canvasSvgText: svg ? (svg.textContent ?? '').slice(0, 600) : '',
        canvasSvgLength: svg ? svg.outerHTML.length : 0,
        link: document.querySelector('#link')?.textContent ?? '',
        narrationUnlocked: window.__narration?.state?.unlocked === true,
        speech: window.__liveSpeech?.stats?.() ?? null,
        audioSources: (window.__liveAudioSources ?? []).map((source: any) => ({ started: source.started, stopped: source.stopped })),
      };
    });
  }

  async function remoteDom() {
    return remotePage.evaluate(() => ({
      gateHidden: document.querySelector('#gate')?.hidden === true,
      remoteHidden: document.querySelector('#remote')?.hidden === true,
      slideInfo: document.querySelector('#slide-info')?.textContent ?? '',
      productionTitle: document.querySelector('#production-title')?.textContent ?? '',
      productionButtons: [...document.querySelectorAll('#production-pad button')].map((entry) => entry.textContent ?? ''),
      status: document.querySelector('#status')?.textContent ?? '',
    }));
  }

  async function capturePair(label: string) {
    screenshotIndex += 1;
    const prefix = `${String(screenshotIndex).padStart(2, '0')}-${label}`;
    const directorPath = join(SHOT_DIR, `${prefix}-director.png`);
    const stagePath = join(SHOT_DIR, `${prefix}-stage.png`);
    await directorPage.screenshot({ path: directorPath, fullPage: true });
    await stagePage.screenshot({ path: stagePath, fullPage: true });
    screenshots.push(directorPath, stagePath);
    return [directorPath, stagePath];
  }

  async function recordStep(label: string, detail: string, extra: Record<string, unknown> = {}, includeRemote = false) {
    const shots = await capturePair(`${label.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`);
    const step: RehearsalStep = {
      index: steps.length + 1,
      label,
      at: new Date().toISOString(),
      ok: true,
      detail,
      director: await directorDom(),
      stage: await stageDom(),
      ...(includeRemote ? { remote: await remoteDom() } : {}),
      screenshots: shots,
      ...(Object.keys(extra).length > 0 ? { extra } : {}),
    };
    steps.push(step);
    console.log(`[${step.index}] ${label} — ${detail}`);
    return step;
  }

  async function waitForText(page: any, selector: string, pattern: RegExp, timeout = 120_000) {
    try {
      await page.waitForFunction(
        ({ selector, source, flags }: { selector: string; source: string; flags: string }) => {
          const el = document.querySelector(selector);
          return new RegExp(source, flags).test(el?.textContent ?? '');
        },
        { selector, source: pattern.source, flags: pattern.flags },
        { timeout },
      );
    } catch (error) {
      const summary = page === directorPage ? await directorDom().catch(() => null) : page === stagePage ? await stageDom().catch(() => null) : null;
      console.error(`waitForText failed for ${selector} ${pattern}:`, JSON.stringify(summary));
      throw error;
    }
  }

  async function waitForState(page: any, predicate: () => boolean, label: string, timeout = 120_000) {
    try {
      await page.waitForFunction(predicate, null, { timeout });
    } catch {
      throw new Error(`Timed out waiting for browser state: ${label}`);
    }
  }

  async function sendTyped(message: string, timeout = 120_000) {
    const before = await directorPage.textContent('#live-conv-message');
    await directorPage.fill('#live-conv-input', message);
    await directorPage.click('#live-conv-send');
    console.log('typed request sent; waiting for conversation reply...');
    await directorPage.waitForFunction(
      ({ before }: { before: string | null }) => {
        const text = document.querySelector('#live-conv-message')?.textContent ?? '';
        return text.length > 0 && text !== before && !text.includes('Sending typed request');
      },
      { before },
      { timeout },
    );
    console.log('conversation reply observed:', (await directorPage.textContent('#live-conv-message') ?? '').slice(0, 160));
  }

  async function canvasApiState() {
    return (await api(base, '/api/live-canvas/state')).body;
  }

  async function waitForPendingAbove(previous: number | null, timeout = 60_000): Promise<number> {
    await directorPage.waitForFunction(
      ({ previous }: { previous: number | null }) => {
        const match = /Pending revision (\d+)/.exec(document.querySelector('#live-canvas-summary')?.textContent ?? '');
        if (!match) return false;
        return previous === null || Number(match[1]) > previous;
      },
      { previous },
      { timeout },
    );
    const state = await canvasApiState();
    assert.notEqual(state.pendingRevision, null);
    return state.pendingRevision as number;
  }

  async function conversationApiState() {
    return (await api(base, '/api/live-canvas/conversation/state')).body;
  }

  let finalConversation: any = null;
  let finalActiveProduction: any = null;
  let errorForEvidence: string | null = null;
  const runStarted = performance.now();
  try {
    // Open three actual browser surfaces.
    console.log('opening Director, stage and remote browsers...');
    await directorPage.goto(`${base}/director`, { waitUntil: 'domcontentloaded' });
    await stagePage.goto(`${base}/stage`, { waitUntil: 'domcontentloaded' });
    await remotePage.goto(`${base}/logo.png`, { waitUntil: 'domcontentloaded' });
    console.log('waiting for stage audio prep...');
    await stagePage.waitForSelector('#audio-prep', { state: 'attached', timeout: 10_000 });
    await stagePage.mouse.click(24, 24);
    await waitForState(stagePage, () => (window as any).__narration?.state?.unlocked === true, 'stage audio unlocked', 10_000);
    console.log('waiting for production selector...');
    await waitForText(directorPage, '#production-select', /alpha/i, 10_000);

    // Activate the isolated production cartridge through the real Director UI.
    await showDirectorWorkspace(directorPage, 'productions');
    const productionOptions = await directorPage.$$eval('#production-select option', (nodes: any[]) => nodes.map((node: any) => node.value));
    assert.ok(productionOptions.includes('alpha'), 'fixture production alpha must be listed');
    await directorPage.selectOption('#production-select', 'alpha');
    await directorPage.click('#production-activate');
    await waitForText(directorPage, '#production-status', /Active: alpha/i, 10_000);
    await waitForText(stagePage, '#title', /Opening/, 10_000);
    await waitForState(stagePage, () => document.body.dataset.mode === 'slides' && document.querySelector('#canvas')?.hidden === true, 'normal opening slide', 10_000);
    console.log('production activated; pairing remote...');
    await recordStep('normal-presentation-slide', 'production alpha active on normal Opening slide', {}, true);

    // Pair the remote through the Director-generated one-time code.
    await showDirectorWorkspace(directorPage, 'setup');
    await directorPage.click('#pair');
    await waitForText(directorPage, '#pair-code', /[A-Z0-9]/, 10_000);
    const pairCode = (await directorPage.textContent('#pair-code') ?? '').trim();
    const pairResponse = await remotePage.evaluate(async (code: string) => {
      const response = await fetch('/api/remote/pair', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code, label: 'mission-014-remote' }),
      });
      return { status: response.status, body: await response.json().catch(() => ({})) };
    }, pairCode);
    assert.equal(pairResponse.status, 200, `remote pairing should succeed: ${JSON.stringify(pairResponse.body)}`);
    const cookies = await remoteContext.cookies();
    assert.ok(cookies.some((cookie: any) => cookie.value && cookie.value.length > 10), 'paired remote holds a session cookie');
    await remotePage.goto(`${base}/remote`, { waitUntil: 'domcontentloaded' });
    await waitForState(remotePage, () => document.querySelector('#remote')?.hidden === false, 'remote control surface visible', 10_000);
    await waitForText(remotePage, '#slide-info', /1 \/ 2/, 10_000);
    // Prove remote control path still moves the real stage and return.
    const remoteNext = remotePage.locator('.key', { hasText: /^Next$/ });
    await remoteNext.click();
    await waitForText(stagePage, '#slide-no', /2 \/ 2/);
    const remotePrev = remotePage.locator('.key', { hasText: /^Previous$/ });
    await remotePrev.click();
    await waitForText(stagePage, '#slide-no', /1 \/ 2/);
    const remoteLayout = await remotePage.evaluate(() => fetch('/api/remote/layout', { credentials: 'same-origin' }).then((response) => response.json()));
    assert.equal(remoteLayout.active, true, 'paired remote receives the active production layout');
    assert.equal(remoteLayout.productionId, 'alpha');
    const remoteView = await remoteDom();
    assert.ok(remoteView.productionButtons.length > 0, 'remote shows active production cue buttons');
    await recordStep('paired-remote-and-return-slide', 'remote paired through one-time code; remote Next/Previous moved/restored stage and production cues are present', {
      remoteProductionId: remoteLayout.productionId,
      remoteButtons: remoteView.productionButtons,
    }, true);

    // Enter Explore mode and enable explicit Director authorizations.
    await showDirectorWorkspace(directorPage, 'show');
    await directorPage.click('#mode-explore');
    await waitForState(stagePage, () => document.body.dataset.mode === 'explore', 'explore mode on stage');
    await showDirectorWorkspace(directorPage, 'conversation');
    await directorPage.check('#ai-control');
    await waitForText(directorPage, '#ai-control-status', /enabled/i);
    await directorPage.check('#live-authoring');
    await waitForText(directorPage, '#live-canvas-status', /authoring on/i);
    await directorPage.check('#live-draft-inspection');
    await waitForText(directorPage, '#live-canvas-status', /draft inspection authorized/i);

    // Connect typed GPT-Live in the production Director.
    await directorPage.click('#live-conv-connect');
    await waitForText(directorPage, '#live-conv-status', /GPT-Live connected/i, 30_000);
    await recordStep('explore-and-gpt-live-connected', 'Explore mode active; AI control, authoring, draft inspection authorized; typed GPT-Live connected', {}, false);

    // Request an original drawing.
    await sendTyped(
      'Draw an illustrative diagram of the human feedback loop with three connected boxes, vertical arrows, and clear labels. Keep it as a pending working draft and do not approve it.',
    );
    const pendingOneRevision = await waitForPendingAbove(null, 90_000);
    assert.ok(pendingOneRevision >= 1);
    const pendingOne = await canvasApiState();
    assert.equal(pendingOne.pendingRevision, pendingOneRevision);
    assert.equal(pendingOne.approvedRevision, 0);
    // Audience DOM must remain unchanged while drafting.
    const stageWhileDrafting = await stageDom();
    assert.equal(stageWhileDrafting.canvasHidden, true, 'stage canvas stays hidden while pending draft exists');
    assert.equal(stageWhileDrafting.canvasSvgCount, 0, 'no audience SVG while drafting');
    assert.equal(stageWhileDrafting.canvasData, 'false');
    await recordStep('drafting-audience-unchanged', `pending r1 created; audience stage DOM remained unchanged (canvas hidden, 0 SVG)`, {
      pendingRevision: pendingOne.pendingRevision,
      approvedRevision: pendingOne.approvedRevision,
    });

    // Inspect and revise the pending drawing via GPT-Live (bounded retry if the
    // model's first patch is refused for a duplicate id; no fabricated results).
    const toolsBeforeInspectRevise = (await conversationApiState()).conversation.live.toolActivity.length;
    await sendTyped(
      `Inspect the pending working draft using read_live_canvas with source pending and revision ${pendingOneRevision}, then add an independent observer box with label "Independent observer" and a new unique element id to the pending draft using baseRevision ${pendingOneRevision}. Keep it pending and report the new revision.`,
    );
    let pendingAfterRevise: number;
    try {
      pendingAfterRevise = await waitForPendingAbove(pendingOneRevision, 45_000);
    } catch {
      await sendTyped(
        `The pending draft is still at revision ${pendingOneRevision}. Inspect it with read_live_canvas source pending revision ${pendingOneRevision}, then call canvas-patch with baseRevision ${pendingOneRevision}, a requestId that has not been used, and a new unique element id such as observer_box_1 for a box labeled "Independent observer". Keep it pending.`,
      );
      pendingAfterRevise = await waitForPendingAbove(pendingOneRevision, 60_000);
    }
    const pendingTwo = await canvasApiState();
    assert.equal(pendingTwo.pendingRevision, pendingAfterRevise);
    assert.equal(pendingTwo.approvedRevision, 0);
    const directorAfterRevise = await directorDom();
    assert.match(directorAfterRevise.convTools, /read_live_canvas/);
    assert.match(directorAfterRevise.convTools, /source pending/i);
    assert.match(directorAfterRevise.convTools, /canvas-patch/);
    const inspectReviseTools = (await conversationApiState()).conversation.live.toolActivity.slice(toolsBeforeInspectRevise);
    assert.ok(inspectReviseTools.some((entry: any) => entry.tool === 'read_live_canvas' && entry.ok && entry.inspectionSource === 'pending' && entry.inspectionRevision === pendingOneRevision));
    assert.ok(inspectReviseTools.some((entry: any) => entry.tool === 'canvas-patch' && entry.ok && entry.pendingRevision === pendingAfterRevise));
    const stageAfterRevise = await stageDom();
    assert.equal(stageAfterRevise.canvasHidden, true, 'revised pending draft still not published to audience');
    await recordStep('pending-inspected-and-revised', `pending r${pendingAfterRevise} created via GPT-Live pending inspection and independent observer addition; audience unchanged`, {
      pendingRevision: pendingAfterRevise,
      toolActivity: directorAfterRevise.convTools.slice(0, 500),
    });

    // Approve through the real Director.
    await waitForState(directorPage, () => document.querySelector('#live-approve')?.disabled === false, 'approve button enabled');
    await directorPage.click('#live-approve');
    await waitForText(directorPage, '#live-canvas-summary', new RegExp(`Approved revision ${pendingAfterRevise} is public`, 'i'));
    await waitForState(stagePage, () => document.body.dataset.canvas === 'true' && document.querySelector('#canvas')?.querySelector('svg') !== null, 'audience canvas published');
    const stageApproved = await stageDom();
    assert.equal(stageApproved.canvasHidden, false);
    assert.ok(stageApproved.canvasSvgCount >= 1);
    assert.match(stageApproved.canvasSvgText, /Independent observer/i);
    const approvedState = await canvasApiState();
    assert.equal(approvedState.approvedRevision, pendingAfterRevise);
    assert.equal(approvedState.pendingRevision, null);
    const firstApprovedRevision = approvedState.approvedRevision;
    await recordStep('director-approved-and-audience-svg', `Director approved r${firstApprovedRevision}; audience DOM renders SVG (${stageApproved.canvasSvgLength} chars) with Independent observer`, {
      approvedRevision: approvedState.approvedRevision,
      audienceSvgText: stageApproved.canvasSvgText,
    });

    // Spoken explanation owned by the Director browser.
    await directorPage.selectOption('#live-conv-audio-owner', 'director');
    await waitForText(directorPage, '#live-conv-status', /output owner director/i);
    await directorPage.check('#live-conv-speak');
    const stageSpeechBeforeDirector = (await stageDom()).speech;
    const toolsBeforeExplain = (await conversationApiState()).conversation.live.toolActivity.length;
    await sendTyped('Use read_live_canvas to inspect the currently approved drawing, then explain it in two short sentences and say the explanation aloud.');
    await waitForState(directorPage, () => ((window as any).__directorLiveSpeech?.stats?.().played ?? 0) >= 1, 'director live speech played', 120_000);
    await wait(300);
    const directorSpeech = (await directorDom()).speech;
    const stageSpeechAfterDirector = (await stageDom()).speech;
    const explainConversation = (await conversationApiState()).conversation;
    const explainTools = explainConversation.live.toolActivity.slice(toolsBeforeExplain);
    assert.ok(
      explainTools.some((entry: any) => entry.tool === 'read_live_canvas' && entry.ok && entry.inspectionSource === 'approved' && entry.inspectionRevision === firstApprovedRevision),
      'spoken explanation must inspect the current approved revision before describing it',
    );
    assert.ok((directorSpeech?.lastTranscript ?? '').length > 0, 'director speech transcript should be present');
    assert.doesNotMatch(directorSpeech?.lastTranscript ?? '', /approved drawing is currently empty/i);
    assert.equal(stageSpeechAfterDirector?.played ?? 0, stageSpeechBeforeDirector?.played ?? 0, 'stage must not play director-owned speech');
    await recordStep('spoken-explanation-director-owner', `audible response played only in Director browser; transcript "${String(directorSpeech?.lastTranscript ?? '').slice(0, 120)}"`, {
      directorSpeech,
      stageSpeech: stageSpeechAfterDirector,
    });

    // Modify the approved drawing conversationally, with speech routed to stage.
    await directorPage.selectOption('#live-conv-audio-owner', 'stage');
    await waitForText(directorPage, '#live-conv-status', /output owner stage/i);
    const directorSpeechBeforeStage = (await directorDom()).speech;
    const stageSpeechBeforeStage = (await stageDom()).speech;
    await sendTyped(`Inspect the approved drawing at revision ${firstApprovedRevision}, then add a small label "Revised" near the diagram with a new unique element id, keeping the change as a pending draft (baseRevision ${firstApprovedRevision}). Tell me aloud what you changed.`);
    let pendingAfterModify: number;
    try {
      pendingAfterModify = await waitForPendingAbove(firstApprovedRevision, 60_000);
    } catch {
      await sendTyped(`The pending draft is still at revision ${firstApprovedRevision} or the patch was refused. Inspect the approved drawing and apply canvas-patch with baseRevision ${firstApprovedRevision}, a fresh requestId, and a new unique text element id label_revised_1 with text "Revised". Keep it pending and say what changed aloud.`);
      pendingAfterModify = await waitForPendingAbove(firstApprovedRevision, 60_000);
    }
    await waitForState(stagePage, () => ((window as any).__liveSpeech?.stats?.().played ?? 0) >= 1, 'stage live speech played', 120_000);
    const stageWhileModifiedPending = await stageDom();
    assert.equal(stageWhileModifiedPending.canvasHidden, false);
    assert.doesNotMatch(stageWhileModifiedPending.canvasSvgText, /Revised/, 'pending conversational modification must not appear on audience stage yet');
    const stageSpeechAfterStage = stageWhileModifiedPending.speech;
    const directorSpeechAfterStage = (await directorDom()).speech;
    assert.ok((stageSpeechAfterStage?.played ?? 0) > (stageSpeechBeforeStage?.played ?? 0), 'stage owner receives and plays speech');
    assert.equal(directorSpeechAfterStage?.played ?? 0, directorSpeechBeforeStage?.played ?? 0, 'director must not duplicate stage-owned speech');
    await recordStep('conversational-modification-stage-owner-pending', `pending r${pendingAfterModify} modification not public yet; speech played only on stage`, {
      directorSpeech: directorSpeechAfterStage,
      stageSpeech: stageSpeechAfterStage,
    });
    await waitForState(directorPage, () => document.querySelector('#live-approve')?.disabled === false, 'revised approve enabled');
    await directorPage.click('#live-approve');
    await waitForText(directorPage, '#live-canvas-summary', new RegExp(`Approved revision ${pendingAfterModify} is public`, 'i'));
    await waitForText(stagePage, '#canvas', /Revised/);
    const stageRevised = await stageDom();
    assert.match(stageRevised.canvasSvgText, /Revised/);
    assert.equal((await canvasApiState()).approvedRevision, pendingAfterModify);
    await recordStep('approved-revised-drawing-audience-updated', `Director approved r${pendingAfterModify}; audience SVG now contains Revised label`, {
      audienceSvgText: stageRevised.canvasSvgText,
    });

    // Save into visual memory through the Director panel.
    await waitForText(directorPage, '#live-memory-status', /Enabled/i);
    await directorPage.fill('#live-memory-title', 'Mission 014 rehearsal loop');
    await directorPage.fill('#live-memory-tags', 'mission-014, feedback loop, rehearsal');
    await directorPage.click('#live-memory-save');
    await waitForText(directorPage, '#live-memory-message', /Saved/i);
    await waitForText(directorPage, '#live-memory-list', /Mission 014 rehearsal loop/);
    await recordStep('saved-to-visual-memory', 'approved r3 saved locally in production visual memory', {
      memoryMessage: (await directorDom()).memoryMessage,
    });

    // Return to the original presentation slide: clear live canvas and switch to Slides.
    await directorPage.click('#live-clear');
    await waitForText(directorPage, '#live-canvas-summary', /No approved live canvas/i);
    await showDirectorWorkspace(directorPage, 'show');
    await directorPage.click('#mode-slides');
    await waitForState(stagePage, () => document.body.dataset.mode === 'slides' && document.querySelector('#canvas')?.hidden === true, 'returned to opening slide');
    await showDirectorWorkspace(directorPage, 'conversation');
    const stageOnSlide = await stageDom();
    assert.match(stageOnSlide.title, /Opening/);
    assert.equal(stageOnSlide.canvasHidden, true);
    assert.equal(stageOnSlide.slideNo, '1 / 2');
    await recordStep('returned-to-original-slide', 'live canvas cleared and Slides mode restored the original Opening slide', {
      audienceTitle: stageOnSlide.title,
      audienceSlideNo: stageOnSlide.slideNo,
    });

    // Restore saved drawing from memory into pending preview, verify pending isolation, then approve.
    const restoreButton = directorPage.locator('#live-memory-list button', { hasText: 'Restore into pending preview' }).first();
    await restoreButton.click();
    await waitForText(directorPage, '#live-canvas-summary', /Pending revision/i);
    const stageWhileRestorePending = await stageDom();
    assert.equal(stageWhileRestorePending.canvasHidden, true, 'restored drawing stays pending until Director approval');
    assert.match(stageWhileRestorePending.title, /Opening/);
    await waitForState(directorPage, () => document.querySelector('#live-approve')?.disabled === false, 'restore approve enabled');
    await directorPage.click('#live-approve');
    await waitForState(stagePage, () => document.body.dataset.canvas === 'true' && document.querySelector('#canvas svg') !== null, 'restored drawing published');
    const stageRestored = await stageDom();
    assert.match(stageRestored.canvasSvgText, /Independent observer/i);
    assert.match(stageRestored.canvasSvgText, /Revised/);
    const restoredState = await canvasApiState();
    await recordStep('restored-and-approved-from-memory', `restored pending preview approved at r${restoredState.approvedRevision}; audience SVG matches saved drawing`, {
      approvedRevision: restoredState.approvedRevision,
      audienceSvgText: stageRestored.canvasSvgText,
    });

    // Session rollover: create a pending draft, terminate, reconnect, verify
    // approved continuity and pending draft policy over the real browsers.
    await showDirectorWorkspace(directorPage, 'show');
    await directorPage.click('#mode-explore');
    await waitForState(stagePage, () => document.body.dataset.mode === 'explore', 'explore mode for rollover pending draft');
    await showDirectorWorkspace(directorPage, 'conversation');
    await waitForText(directorPage, '#live-canvas-status', /authoring on/i);
    await directorPage.selectOption('#live-conv-audio-owner', 'off');
    await waitForText(directorPage, '#live-conv-status', /output owner off/i);
    await directorPage.uncheck('#live-conv-speak');
    const rolloverPendingRevision = restoredState.approvedRevision + 1;
    const rolloverPatch = await postJson(base, '/api/live-canvas/patch', {
      baseRevision: restoredState.approvedRevision,
      requestId: 'm014-rollover-pending',
      ops: [{ op: 'add', element: { id: 'rollover-note', kind: 'text', x: 40, y: 370, text: 'Rollover note', size: 14, color: 'dim' } }],
    });
    assert.equal(rolloverPatch.status, 200, `pending rollover draft patch should succeed: ${rolloverPatch.text}`);
    await waitForText(directorPage, '#live-canvas-summary', new RegExp(`Pending revision ${rolloverPendingRevision} `), 15_000);
    const beforeRolloverState = await canvasApiState();
    assert.notEqual(beforeRolloverState.pendingRevision, null);
    const approvedBeforeRollover = beforeRolloverState.approvedRevision;
    const pendingBeforeRollover = beforeRolloverState.pendingRevision;
    const statusBeforeRollover = await directorPage.textContent('#live-conv-status');
    const generationBefore = Number(/generation (\d+)/.exec(statusBeforeRollover ?? '')?.[1] ?? NaN);
    assert.ok(Number.isInteger(generationBefore));
    await directorPage.click('#live-conv-terminate');
    await waitForText(directorPage, '#live-conv-message', /ended cleanly/i, 30_000);
    await waitForText(directorPage, '#live-conv-status', /GPT-Live disconnected/i, 10_000);
    await directorPage.click('#live-conv-connect');
    await waitForText(directorPage, '#live-conv-status', /GPT-Live connected/i, 30_000);
    const statusAfterRollover = await directorPage.textContent('#live-conv-status');
    const generationAfter = Number(/generation (\d+)/.exec(statusAfterRollover ?? '')?.[1] ?? NaN);
    assert.ok(generationAfter > generationBefore, `generation should increase on rollover (${generationBefore} -> ${generationAfter})`);
    const afterRolloverState = await canvasApiState();
    assert.equal(afterRolloverState.approvedRevision, approvedBeforeRollover, 'approved visual continuity survives rollover');
    assert.equal(afterRolloverState.pendingRevision, null, 'pending draft is dropped by rollover policy');
    const stageAfterRollover = await stageDom();
    assert.equal(stageAfterRollover.canvasHidden, false, 'approved audience canvas remains visible after rollover');
    await recordStep('session-rollover-continuity', `GPT-Live generation ${generationBefore} -> ${generationAfter}; approved r${approvedBeforeRollover} preserved; pending r${pendingBeforeRollover} dropped`, {
      generationBefore,
      generationAfter,
      approvedBeforeRollover,
      pendingBeforeRollover,
    });

    // Activate emergency STOP while stage-owned speech is actively playing.
    await directorPage.selectOption('#live-conv-audio-owner', 'stage');
    await waitForText(directorPage, '#live-conv-status', /output owner stage/i);
    await directorPage.check('#live-conv-speak');
    const stageSpeechBeforeStop = (await stageDom()).speech;
    await sendTyped('Explain the approved drawing aloud in four long sentences so I can test STOP cancellation.');
    await waitForState(stagePage, () => Boolean((window as any).__liveSpeech?.stats?.().playingUtteranceId), 'stage speech actively playing', 120_000);
    const playingBeforeStop = await stageDom();
    assert.ok(playingBeforeStop.speech?.playingUtteranceId, 'expected active stage speech before STOP');
    await directorPage.click('#stop');
    await waitForState(stagePage, () => document.body.dataset.stopped === 'true' && document.body.dataset.mode === 'blackout', 'stage STOP blackout');
    await waitForState(stagePage, () => !((window as any).__liveSpeech?.stats?.().playingUtteranceId), 'stage speech stopped');
    await waitForState(stagePage, () => document.querySelector('#canvas')?.hidden === true && document.querySelectorAll('#canvas svg').length === 0, 'stage canvas hidden and cleared on STOP');
    const playedAfterStop = (await stageDom()).speech?.played ?? 0;
    await wait(1500);
    const stageAfterStop = await stageDom();
    const directorAfterStop = await directorDom();
    assert.equal(stageAfterStop.stopped, 'true');
    assert.equal(stageAfterStop.mode, 'blackout');
    assert.equal(stageAfterStop.canvasHidden, true, 'visuals must not reappear after STOP');
    assert.equal(stageAfterStop.canvasSvgCount, 0);
    assert.equal(stageAfterStop.speech?.playingUtteranceId ?? null, null, 'late audio must not start after STOP');
    assert.equal(stageAfterStop.speech?.played ?? 0, playedAfterStop, 'no delayed audio playback after STOP');
    assert.equal(directorAfterStop.speech?.playingUtteranceId ?? null, null);
    assert.ok((stageAfterStop.speech?.cancelled ?? 0) > (stageSpeechBeforeStop?.cancelled ?? 0), 'active stage speech was cancelled by STOP');
    assert.ok((stageAfterStop.audioSources ?? []).some((source: any) => source.stopped === true), 'Web Audio source stop observed on stage');
    await recordStep('emergency-stop-cancels-audio-and-visuals', 'STOP latched blackout/mute; active stage speech source stopped; canvas hidden/cleared; 1.5s later no delayed audio or visuals reappeared', {
      playingBeforeStop: playingBeforeStop.speech?.playingUtteranceId,
      stageAfterStop,
      directorSpeech: directorAfterStop.speech,
    }, true);

    finalConversation = await conversationApiState();
  } catch (error) {
    errorForEvidence = error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error);
    throw error;
  } finally {
    try {
      const state = await api(base, '/api/live-canvas/conversation/state');
      if (state.ok && state.body?.conversation?.live?.status !== 'disconnected') {
        await postJson(base, '/api/live-canvas/conversation/terminate', {});
      }
      const finalState = await api(base, '/api/live-canvas/conversation/state');
      if (finalState.ok) finalConversation = finalState.body;
      const activeState = await api(base, '/api/production/active');
      if (activeState.ok) finalActiveProduction = activeState.body;
    } catch {
      // Evidence still records what was captured before shutdown.
    }
    const directorFinalStats = directorPage ? await directorDom().catch(() => null) : null;
    const stageFinalStats = stagePage ? await stageDom().catch(() => null) : null;
    await directorContext.close().catch(() => undefined);
    await stageContext.close().catch(() => undefined);
    await remoteContext.close().catch(() => undefined);
    await realBrowser.close().catch(() => undefined);
    await app.close().catch(() => undefined);
    const conversation = finalConversation?.conversation ?? null;
    const usage = conversation?.live?.usage ?? null;
    const pricing = GPT_LIVE_PRICING;
    const evidence = {
      schemaVersion: 1,
      createdAt: new Date().toISOString(),
      transport: 'actual isolated loopback production server, real Director+stage+paired-remote Chromium browsers, real bounded GPT-Live typed WebSocket; audio instrumentation observes Web Audio source start/stop without physical speaker',
      models: { live: LIVE_MODEL, backend: BACKEND_MODEL },
      isolatedProduction: {
        id: 'alpha',
        revision: 1,
        active: finalActiveProduction,
      },
      pricing,
      totalWallMs: Math.round(performance.now() - runStarted),
      steps,
      finalConversation: conversation
        ? {
            live: {
              status: conversation.live.status,
              sessionId: conversation.live.sessionId,
              generation: conversation.live.generation,
              sessionClosed: conversation.live.sessionClosed,
              closeReason: conversation.live.closeReason,
              closeUsage: conversation.live.closeUsage,
              terminatedAt: conversation.live.terminatedAt,
              usage: conversation.live.usage,
              metrics: conversation.live.metrics,
              audio: conversation.live.audio,
              counters: conversation.live.counters,
              toolActivity: conversation.live.toolActivity,
              messages: conversation.live.messages.map((entry: any) => ({
                role: entry.role,
                content: entry.content,
                transcript: entry.transcript,
                audioChunks: entry.audioChunks,
                nonSilentAudioChunks: entry.nonSilentAudioChunks,
                latencyMs: entry.latencyMs,
                error: entry.error,
              })),
            },
            audioOutput: conversation.audioOutput,
            speech: conversation.speech,
            showControlEnabled: conversation.showControlEnabled,
          }
        : null,
      finalBrowserStats: { director: directorFinalStats, stage: stageFinalStats },
      screenshots,
      pageErrors,
      consoleErrors,
      externalRequests,
      httpErrors,
      mediaRequests,
      error: errorForEvidence,
      usage,
    };
    await writeFile(join(EVIDENCE_DIR, 'rehearsal-evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
    console.log(JSON.stringify({
      ok: errorForEvidence === null,
      steps: steps.length,
      screenshots: screenshots.length,
      evidence: join(EVIDENCE_DIR, 'rehearsal-evidence.json'),
      usage,
      error: errorForEvidence?.split('\n')[0] ?? null,
    }, null, 2));
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
