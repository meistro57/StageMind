// Shared Playwright helpers for StageMind's browser interaction checks.
//
// These scripts run against loopback servers and temporary directories only.
// They never call a provider, open a microphone or touch the network beyond
// 127.0.0.1. Playwright is loaded from the environment's existing installation
// (same convention as spatial-browser-check.ts / animation-browser-check.ts).

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { settingsFromEnv } from '../server/config.ts';
import { createHandler } from '../server/http.ts';
import { createBus } from '../server/events.ts';
import { createStage, handleStageRoute } from '../server/stage-http.ts';
import { createProductionRuntime } from '../server/production-runtime.ts';
import { createRehearsalService } from '../server/rehearsal.ts';
import { handleRehearsalRoute } from '../server/rehearsal-http.ts';
import { createStudioService } from '../server/studio.ts';
import { createStudioRehearsalManager } from '../server/studio-rehearsal.ts';
import { handleStudioRoute } from '../server/studio-http.ts';
import { createCartridgeService } from '../server/cartridge.ts';
import { handleCartridgeRoute } from '../server/cartridge-http.ts';
import { handleProductionRoute } from '../server/production-http.ts';
import { createShowControl, createShowToolRegistry } from '../server/show-tools.ts';
import { createLiveCanvas, LIVE_VISUAL_ID, liveSketchPublishPayload } from '../server/live-visual.ts';
import { handleLiveCanvasRoute } from '../server/live-canvas-http.ts';
import { createWebStageController } from '../server/web-stage.ts';
import { handleWebStageRoute } from '../server/web-stage-http.ts';
import { createProductionConversation } from '../server/production-conversation.ts';
import { createProductionCanvasMemory } from '../server/production-canvas-memory.ts';
import { handleProductionConversationRoute } from '../server/production-conversation-http.ts';
import { createVisualMemoryServiceFromEnv } from '../server/visual-memory.ts';
import { createContinuity } from '../server/continuity.ts';
import { createMemoryCheckpointStore } from '../server/checkpoint-store.ts';
import { handleContinuityRoute } from '../server/continuity-http.ts';
import { composePlanBriefing, deckIdentity } from '../server/presentation-plan.ts';
import { createRolloverPolicy } from '../server/rollover.ts';
import { createProviderService } from '../server/provider.ts';
import { handleHealthAndUpdate } from '../server/health.ts';
import { createPairing } from '../server/pairing.ts';
import { handleRemoteRoute } from '../server/remote.ts';
import { createAudioHolder } from '../server/audio-state.ts';
import { createSoundstageHolder } from '../server/soundstage.ts';
import { createMusicHolder } from '../server/stage-http.ts';
import { createWitnessIssuer } from '../server/witness.ts';
import { createAdmissionDesk } from '../server/audience-admission.ts';
import type { Deck } from '../server/stage.ts';

export const EVIDENCE_DIR = resolve('.stagemind/mission-010');
export const SHOT_DIR = join(EVIDENCE_DIR, 'screenshots');

export async function loadChromium(): Promise<any> {
  const candidates = [process.env.PLAYWRIGHT_MODULE, 'playwright'].filter(Boolean) as string[];
  for (const raw of candidates) {
    const specifier = raw.startsWith('/') ? pathToFileURL(raw).href : raw;
    try {
      const mod = await import(specifier);
      if (mod.chromium) return mod.chromium;
    } catch {
      // Try the next candidate.
    }
  }
  throw new Error(
    'Playwright is not available. Set PLAYWRIGHT_MODULE to an existing playwright/index.mjs path.',
  );
}

export async function launchChromium(): Promise<{ browser: any; chromium: any }> {
  const chromium = await loadChromium();
  const launchOptions: Record<string, unknown> = { headless: true, args: ['--no-sandbox'] };
  if (process.env.CHROMIUM_EXECUTABLE_PATH) launchOptions.executablePath = process.env.CHROMIUM_EXECUTABLE_PATH;
  const browser = await chromium.launch(launchOptions);
  return { browser, chromium };
}

export async function ensureEvidenceDirs(): Promise<void> {
  await mkdir(SHOT_DIR, { recursive: true });
}

export async function writeEvidence(name: string, data: unknown): Promise<string> {
  await mkdir(EVIDENCE_DIR, { recursive: true });
  const path = join(EVIDENCE_DIR, name);
  await writeFile(path, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  return path;
}

export async function screenshot(page: any, name: string): Promise<string> {
  await ensureEvidenceDirs();
  const path = join(SHOT_DIR, name);
  await page.screenshot({ path, fullPage: true });
  return path;
}

export const FIXTURE_NOTE = 'PRIVATE-REHEARSAL-NOTE-DO-NOT-LEAK';
export const FIXTURE_BRIEFING = 'PRIVATE-BRIEFING-DO-NOT-LEAK';
export const FIXTURE_DIRECTOR_NOTE = 'PRIVATE-DIRECTOR-NOTE-DO-NOT-LEAK';
export const FIXTURE_SCENE_NOTE = 'PRIVATE-SCENE-NOTE-DO-NOT-LEAK';

export function fixtureManifest(id = 'alpha', revision = 1) {
  return {
    id,
    revision,
    title: `${id} show`,
    scenes: [
      {
        id: 'opening',
        title: 'Opening',
        body: 'Opening body',
        notes: FIXTURE_SCENE_NOTE,
        narration: { script: 'old narration', audio: 'media/narration/opening.wav', audioState: 'current' },
      },
      { id: 'problem', title: 'Problem', body: 'Problem body' },
    ],
    cues: [{ name: 'Problem', action: { verb: 'goto', sceneId: 'problem' } }],
    remoteLayout: {
      buttons: [{ label: 'Problem', action: { verb: 'goto', sceneId: 'problem' }, order: 0 }],
    },
    briefing: FIXTURE_BRIEFING,
    directorNotes: FIXTURE_DIRECTOR_NOTE,
    media: ['media/hero.png', 'media/narration/opening.wav'],
    references: [],
  };
}

export async function makeFixtureProduction(root: string, id = 'alpha', revision = 1): Promise<void> {
  const dir = join(root, id);
  await mkdir(join(dir, 'media', 'narration'), { recursive: true });
  await writeFile(join(dir, 'production.json'), JSON.stringify(fixtureManifest(id, revision), null, 2), 'utf8');
  await writeFile(join(dir, 'media', 'hero.png'), Buffer.from('PNG'));
  await writeFile(join(dir, 'media', 'narration', 'opening.wav'), Buffer.from('OLD-AUDIO'));
}

export interface DirectorFixtureOptions {
  retentionDefault?: boolean;
  withProduction?: boolean;
  withNarration?: boolean;
  visualMemory?: { enabled?: boolean; dir?: string };
  gptLive?: {
    apiKey?: string | (() => string | undefined);
    createSocket?: (url: string, options: { headers: Record<string, string> }) => unknown;
    silentFrameCount?: number;
    silentFrameIntervalMs?: number;
    speakQuietMs?: number;
    connectTimeoutMs?: number;
    messageTimeoutMs?: number;
    audioTimeoutMs?: number;
    terminateTimeoutMs?: number;
  };
}

const AUTHENTICATED_PROBE = {
  family: 'authenticated' as const,
  status: 200,
  code: null,
  requestId: 'req-fixture',
  retryAfterSeconds: null,
  checkedAt: Date.now(),
  latencyMs: 7,
  model: 'gpt-live-1.1',
  metadataAuthenticated: true,
  credentialAccepted: true,
  modelVisible: true,
  liveReadiness: 'unverified' as const,
  message: 'Metadata authenticated. Live readiness is unverified.',
};

export async function startDirectorFixture(options: DirectorFixtureOptions = {}) {
  const root = await mkdtemp(join(tmpdir(), 'stagemind-browser-'));
  const productionsDir = join(root, 'productions');
  const rehearsalDir = join(root, 'rehearsals');
  const studioDir = join(root, 'studio');
  const updateRoot = join(root, 'update-root');
  const narrationDir = join(root, 'narration');
  await mkdir(productionsDir, { recursive: true });
  await mkdir(rehearsalDir, { recursive: true });
  await mkdir(updateRoot, { recursive: true });
  await mkdir(narrationDir, { recursive: true });

  if (options.withProduction !== false) await makeFixtureProduction(productionsDir, 'alpha', 1);
  if (options.withNarration) {
    await writeFile(join(narrationDir, 'music.json'), JSON.stringify({ file: 'bed.wav', volume: 0.3 }), 'utf8');
    await writeFile(join(narrationDir, 'bed.wav'), Buffer.from('RIFF0000WAVEfmt '), 'utf8');
    await writeFile(join(narrationDir, 'narration.json'), JSON.stringify({
      slides: { '0': { file: 'slide0.wav', label: 'Opening' } },
    }), 'utf8');
    await writeFile(join(narrationDir, 'slide0.wav'), Buffer.from('RIFF0000WAVEfmt '), 'utf8');
  }

  const settings = settingsFromEnv({
    PORT: '3049',
    HOST: '127.0.0.1',
    OPENAI_API_KEY: 'sk-fixture-not-real',
    OPENAI_CONVERSATION_MODE: 'eli',
    CONTEXT_RETENTION: options.retentionDefault ? '1' : '0',
  } as NodeJS.ProcessEnv);

  const deck: Deck = { slides: [{ title: 'Opening', body: 'Default deck' }, { title: 'Second', body: 'Second slide' }] };
  const bus = createBus();
  const stage = createStage({
    settings,
    bus,
    deck,
    onChange: (state) => {
      liveCanvasNotifier?.syncSafety({ stopped: state.stopped, mode: state.mode });
      productionConversationRef?.onSafetyChange({ stopped: state.stopped, muted: state.muted, mode: state.mode });
    },
  });
  const music = createMusicHolder(bus);
  const audio = createAudioHolder(bus);
  const soundstage = createSoundstageHolder(bus);
  const witness = createWitnessIssuer();
  const admission = createAdmissionDesk();
  const pairing = createPairing();
  let productionConversationRef: ReturnType<typeof createProductionConversation> | undefined;
  let activationEpoch = 1;
  let fixtureSessionGeneration = 1;
  const runtime = createProductionRuntime({
    directory: productionsDir,
    stage,
    bus,
    defaultDeck: deck,
    onActivate: async (summary) => {
      activationEpoch += 1;
      liveCanvas.setProduction(summary?.id ?? 'alpha', summary?.revision ?? 1, activationEpoch);
      if (stage.state().canvas?.documentId === LIVE_VISUAL_ID) {
        stage.apply({ type: 'canvas', command: { type: 'clear-canvas' } }, { privileged: true });
      }
      liveCanvas.setSessionGeneration(fixtureSessionGeneration);
      await productionConversationRef?.onProductionChange();
    },
  });
  let liveCanvasNotifier: ReturnType<typeof createLiveCanvas> | undefined;
  const liveCanvas = createLiveCanvas({
    initialScope: { productionId: 'alpha', productionRevision: 1, activationEpoch: 1, sessionGeneration: 1 },
    onPublish: (document, revision, _scope, info) => {
      if (document) {
        if (stage.state().canvas?.documentId !== LIVE_VISUAL_ID) {
          stage.apply({ type: 'canvas', command: { type: 'set-document', documentId: LIVE_VISUAL_ID, steps: 1 } }, { privileged: true });
        }
      } else if (stage.state().canvas?.documentId === LIVE_VISUAL_ID) {
        stage.apply({ type: 'canvas', command: { type: 'clear-canvas' } }, { privileged: true });
      }
      bus.publish({
        type: 'visual-update',
        payload: liveSketchPublishPayload(document, revision, info, stage.state().revision),
      });
    },
    onLiveSketch: (event) => {
      bus.publish({ type: 'live-sketch', payload: event });
    },
  });
  liveCanvasNotifier = liveCanvas;
  liveCanvas.syncSafety({ stopped: stage.state().stopped, mode: stage.state().mode });
  const liveSafety = () => {
    const state = stage.state();
    return { stopped: state.stopped, muted: state.muted, mode: state.mode };
  };
  const webStage = createWebStageController({
    enabled: settings.webStageEnabled === true,
    customCodeEnabled: settings.webStageCustomCodeEnabled === true,
    initialScope: { productionId: 'alpha', productionRevision: 1, activationEpoch: 1, sessionGeneration: 1 },
  });
  const rehearsalService = createRehearsalService({ productionsDir, dir: rehearsalDir, runtime, liveCanvas });
  const studioService = createStudioService({ productionsDir, studioDir, runtime });
  const studioRehearsal = createStudioRehearsalManager();
  const cartridgeService = createCartridgeService({ productionsDir, runtime });
  const showControl = createShowControl(false);
  const showToolRegistry = createShowToolRegistry();
  const visualMemory = createVisualMemoryServiceFromEnv({
    enabled: options.visualMemory?.enabled === true,
    dir: options.visualMemory?.dir ?? join(root, 'visual-memory'),
  });
  const productionConversation = createProductionConversation({
    apiKey: options.gptLive?.apiKey ?? (() => settings.apiKey),
    liveModel: settings.liveModel,
    backendModel: settings.backendModel,
    voice: settings.voice,
    registry: showToolRegistry,
    showControl,
    bus,
    liveSafety,
    resolveContext: () => {
      const state = stage.state();
      const active = runtime.active();
      const safety = liveSafety();
      const deps = {
        deck: stage.deck(),
        state,
        enabled: showControl.enabled(),
        visuals: active?.visuals ?? [],
        liveCanvas,
        liveSafety: safety,
        apply: (command: Parameters<typeof stage.apply>[0]) => stage.apply(command, { privileged: true }),
      };
      return { deps, scope: liveCanvas.scope(), safety };
    },
    beforeConnect: () => {
      fixtureSessionGeneration += 1;
      liveCanvas.syncSafety(liveSafety());
      liveCanvas.setSessionGeneration(fixtureSessionGeneration);
    },
    onGrantRevoked: (reason) => {
      liveCanvas.invalidateLiveSketch(reason);
    },
    ...(options.gptLive ? { gptLive: options.gptLive as any } : {}),
  });
  productionConversationRef = productionConversation;
  const productionCanvasMemory = createProductionCanvasMemory({
    liveCanvas,
    visualMemory,
    safety: liveSafety,
    conversationReferences: () => productionConversation.state().live.messages.slice(-4).map((entry) => ({
      excerpt: entry.content.slice(0, 200),
      role: entry.role,
      timestamp: entry.timestamp,
    })),
  });
  const continuity = createContinuity({
    store: createMemoryCheckpointStore(),
    mode: 'private',
    production: { id: 'alpha', title: 'Alpha show' },
    retentionDefault: options.retentionDefault === true,
    budgetChars: 1200,
    liveCanvas: () => liveCanvas.briefing(),
    plan: () => composePlanBriefing(stage.deck(), stage.state(), { deckPath: 'fixture.deck.json', deckTitle: 'Alpha show' }),
    scene: () => {
      const state = stage.state();
      return {
        deckId: `fixture.deck.json#${state.total}`,
        slide: state.slide,
        total: state.total,
        mode: state.mode,
        stopped: state.stopped,
        muted: state.muted,
        revision: state.revision,
        capturedAt: Date.now(),
      };
    },
  });
  const rollover = createRolloverPolicy({
    sessionDeadlineMs: 120_000,
    productionId: 'alpha',
    contextMode: 'private',
  });
  const rolloverContext = () => {
    const state = stage.state();
    return {
      stopped: state.stopped,
      muted: state.muted,
      mode: state.mode,
      productionId: 'alpha',
      contextMode: 'private' as const,
    };
  };
  const provider = createProviderService({
    settings,
    replaceKey: (key) => {
      settings.apiKey = key;
    },
    activity: () => ({ activeSessions: 0, rolloverArmed: false }),
    probe: async () => ({ ...AUTHENTICATED_PROBE, checkedAt: Date.now() }),
  });

  let updateArmed = false;
  const handler = createHandler({
    settings,
    createSession: async () => ({ id: 'sess_fixture', sdp: 'v=0\r\nfixture' }),
    hangupSession: async () => undefined,
    provider,
    continuity: { takeOpening: () => continuity.takeOpening() },
    stage: async (req, res) => {
      const studio = await handleStudioRoute(req, res, { service: studioService, rehearsal: studioRehearsal, settings });
      if (studio.handled) return studio;
      const web = await handleWebStageRoute(req, res, { webStage, runtime, stage, settings, safety: liveSafety });
      if (web.handled) return web;
      const rehearsal = await handleRehearsalRoute(req, res, { service: rehearsalService, settings });
      if (rehearsal.handled) return rehearsal;
      const productionConversationResult = await handleProductionConversationRoute(req, res, {
        conversation: productionConversation,
        memory: productionCanvasMemory,
        liveCanvas,
        settings,
        safety: liveSafety,
      });
      if (productionConversationResult.handled) return productionConversationResult;
      const live = await handleLiveCanvasRoute(req, res, { liveCanvas, settings, safety: liveSafety });
      if (live.handled) return live;
      const cartridge = await handleCartridgeRoute(req, res, { service: cartridgeService, settings });
      if (cartridge.handled) return cartridge;
      const productionResult = await handleProductionRoute(req, res, {
        runtime,
        settings,
        stage,
        showControl,
        liveCanvas,
        liveSafety,
        toolRegistry: showToolRegistry,
      });
      if (productionResult.handled) return productionResult;
      const continuityResult = await handleContinuityRoute(req, res, {
        continuity,
        settings,
        rollover,
        rolloverContext,
      });
      if (continuityResult.handled) return continuityResult;
      const health = await handleHealthAndUpdate(req, res, {
        settings,
        root: updateRoot,
        version: '0.7.0-fixture',
        runningVersion: '0.7.0-fixture',
        pairing,
        isDirector: () => true,
        armed: () => updateArmed,
        arm: () => { updateArmed = true; },
        disarm: () => { updateArmed = false; },
      });
      if (health.handled) return health;
      const remote = await handleRemoteRoute(req, res, {
        stage,
        bus,
        settings,
        pairing,
        music,
        narrationDir,
        witness,
        admission,
        runtime,
        liveCanvas,
      });
      if (remote.handled) return remote;
      return handleStageRoute(req, res, {
        stage,
        bus,
        settings,
        narrationDir,
        music,
        audio,
        witness,
        admission,
        runtime,
        liveCanvas,
        soundstage,
      });
    },
  });

  const server = createServer(handler);
  const port = await new Promise<number>((resolvePort) =>
    server.listen(0, '127.0.0.1', () => resolvePort((server.address() as { port: number }).port)),
  );
  (settings as { port: number }).port = port;
  (settings as { origin: string }).origin = `http://127.0.0.1:${port}`;
  const base = `http://127.0.0.1:${port}`;
  return {
    base,
    root,
    productionsDir,
    rehearsalDir,
    studioDir,
    settings,
    stage,
    bus,
    runtime,
    liveCanvas,
    soundstage,
    continuity,
    rehearsalService,
    studioService,
    studioRehearsal,
    cartridgeService,
    provider,
    showControl,
    showToolRegistry,
    productionConversation,
    productionCanvasMemory,
    visualMemory,
    port,
    async close() {
      await productionConversation.shutdown();
      bus.closeAll();
      await new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections?.();
      });
      await rm(root, { recursive: true, force: true });
    },
  };
}

export async function pageText(page: any): Promise<string> {
  return page.evaluate(() => (document.body?.innerText ?? '') + '\n' + (document.body?.textContent ?? ''));
}

export async function waitForText(page: any, selector: string, pattern: RegExp, timeout = 5000): Promise<void> {
  await page.waitForFunction(
    ({ selector, source, flags }: { selector: string; source: string; flags: string }) => {
      const el = document.querySelector(selector);
      const text = el?.textContent ?? '';
      return new RegExp(source, flags).test(text);
    },
    { selector, source: pattern.source, flags: pattern.flags },
    { timeout },
  );
}

export async function api(base: string, path: string, init?: RequestInit): Promise<any> {
  const response = await fetch(base + path, init);
  const text = await response.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.status, ok: response.ok, body, text, headers: response.headers };
}

export async function postJson(base: string, path: string, body: unknown): Promise<any> {
  return api(base, path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base },
    body: JSON.stringify(body),
  });
}

export { assert, readFile, writeFile };
