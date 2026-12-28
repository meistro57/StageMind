import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { networkInterfaces } from 'node:os';
import { settingsFromEnv, stageProblems, contextProblems } from './config.ts';
import { createGateway } from './openai.ts';
import { createContextGateway } from './context-bridge.ts';
import { createHandler, createReaper } from './http.ts';
import { createBus } from './events.ts';
import { createStage, createMusicHolder, handleStageRoute, loadDeck } from './stage-http.ts';
import { createWitnessIssuer } from './witness.ts';
import { createAdmissionDesk } from './audience-admission.ts';
import { authorizeDirector, isLoopback } from './auth.ts';
import { createPairing } from './pairing.ts';
import { handleRemoteRoute } from './remote.ts';
import { handleHealthAndUpdate } from './health.ts';
import { readAppVersion } from './stage-http.ts';
import { createFileCheckpointStore, defaultCheckpointDir } from './checkpoint-store.ts';
import { createContinuity, productionFrom } from './continuity.ts';
import { handleContinuityRoute } from './continuity-http.ts';
import { composePlanBriefing, deckIdentity } from './presentation-plan.ts';
import { createQdrantAdapter } from './qdrant-context.ts';
import { createRolloverPolicy } from './rollover.ts';
import { createAudioHolder } from './audio-state.ts';
import { createSoundstageHolder } from './soundstage.ts';
import { createProductionRuntime, defaultProductionsDir } from './production-runtime.ts';
import { createCartridgeService } from './cartridge.ts';
import { handleCartridgeRoute } from './cartridge-http.ts';
import { createLiveCanvas, LIVE_VISUAL_ID, liveSketchPublishPayload } from './live-visual.ts';
import { handleLiveCanvasRoute } from './live-canvas-http.ts';
import { createProductionConversation } from './production-conversation.ts';
import { createProductionCanvasMemory } from './production-canvas-memory.ts';
import { handleProductionConversationRoute } from './production-conversation-http.ts';
import { createVisualMemoryServiceFromEnv } from './visual-memory.ts';
import { createRehearsalService } from './rehearsal.ts';
import { handleRehearsalRoute } from './rehearsal-http.ts';
import { createStudioService } from './studio.ts';
import { createStudioRehearsalManager } from './studio-rehearsal.ts';
import { handleStudioRoute } from './studio-http.ts';
import { handleProductionRoute } from './production-http.ts';
import { createWebStageController } from './web-stage.ts';
import { handleWebStageRoute } from './web-stage-http.ts';
import {
  SHOW_TOOL_NAMES,
  createShowControl,
  createShowToolRegistry,
  toResponsesToolDefinitions,
} from './show-tools.ts';
import { createProviderService } from './provider.ts';

const settings = settingsFromEnv();

// Ad-hoc hotspot mode: fail with an actionable message if the bind address is
// not assigned to any interface yet. The operator must bring the hotspot up
// first (scripts/ad-hoc-hotspot.sh up); binding to an address that does not
// exist is otherwise a bare Node EADDRNOTAVAIL with no explanation.
if (settings.hotspotMode) {
  const addrs = new Set<string>();
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) addrs.add(a.address);
  }
  if (!addrs.has(settings.host)) {
    console.error(
      `Ad-hoc hotspot mode: bind address ${settings.host} is not assigned to any interface.`,
    );
    console.error('  Bring the hotspot up first:  scripts/ad-hoc-hotspot.sh up');
    console.error('  Or override the address with HOTSPOT_HOST (a private IPv4 literal).');
    process.exit(1);
  }
}

// Refuse to start with a stage configuration that would expose director
// controls to the room. This is a startup error, not a warning: a stage that
// runs with remote control open is worse than a stage that does not run.
const problems = stageProblems(settings);
if (problems.length > 0) {
  console.error('Refusing to start:\n  ' + problems.join('\n  '));
  process.exit(1);
}

// The context gateway refuses to exist in public mode or without a credential,
// so a guide session cannot accidentally carry private recall. Report a
// half-configured gateway at start-up rather than at first question.
const contextIssue = contextProblems(settings);
if (contextIssue.length > 0) {
  console.error('Eli Context Gateway not active:\n  ' + contextIssue.join('\n  '));
}
let gateway = createGateway(settings);
const activeSessionIds = new Set<string>();
let creatingSessions = 0;
const bus = createBus();
const deckPath = settings.deckPath ?? resolve(fileURLToPath(new URL('../', import.meta.url)), 'client/deck.json');
// Scripted narration clips live in a directory that is NOT in the repo (see
// .gitignore: *.wav/*.mp3). Private voice assets are not published. Point
// NARRATION_DIR at a rendered pack; without one, narration simply reports as
// unavailable and the slides keep working.
const narrationDir = process.env.NARRATION_DIR?.trim() || resolve(fileURLToPath(new URL('../', import.meta.url)), 'narration');
const deck = await loadDeck(deckPath);
let liveCanvasNotifier: ReturnType<typeof createLiveCanvas> | undefined;
let productionConversationRef: ReturnType<typeof createProductionConversation> | undefined;
let webStageRef: ReturnType<typeof createWebStageController> | undefined;
const stage = createStage({
  settings,
  bus,
  deck,
  onChange: (state) => {
    liveCanvasNotifier?.syncSafety({ stopped: state.stopped, mode: state.mode });
    productionConversationRef?.onSafetyChange({ stopped: state.stopped, muted: state.muted, mode: state.mode });
    webStageRef?.syncFromStage({ sceneId: state.sceneId, stopped: state.stopped, mode: state.mode });
  },
});
const defaultDeck = deck;
// The music bed's believed state. Created here, beside the stage, because it is
// per-process presentation state -- and injected into the routes so the remote
// and the director read the SAME belief rather than each inferring their own.
const music = createMusicHolder(bus);
const audio = createAudioHolder(bus);
const soundstage = createSoundstageHolder(bus);
const showControl = createShowControl(false);
const showToolRegistry = createShowToolRegistry();
const sessionToolGrants = new Map<string, string>();
// Short-lived, describe-only credentials for the audience page. See server/witness.ts.
const witness = createWitnessIssuer();
// Who the audience actually IS. A witness credential is a nonce; admission is the
// director's decision about a browser. See server/audience-admission.ts.
const admission = createAdmissionDesk();
// The context gateway reads deck()/state() at CALL time, so a briefing always
// describes the show as it is now -- never a snapshot taken at start-up, and
// never a second copy of the plan that could drift from the stage.
const context = createContextGateway({
  settings,
  plan: { deck: () => stage.deck(), state: () => stage.state(), deckPath },
});
const productionsDir = process.env.PRODUCTIONS_DIR?.trim() ?? defaultProductionsDir();
const continuityMode = settings.conversationMode === 'eli' ? 'private' : 'public';
const defaultProduction = productionFrom(deckIdentity(deckPath, deck));
const continuityStore = createFileCheckpointStore({
  dir: settings.contextStoreDir ?? process.env.CONTEXT_STORE_DIR?.trim() ?? defaultCheckpointDir(),
});
const createQdrant = (scope: string) =>
  settings.contextQdrantUrl && settings.contextQdrantCollection
    ? createQdrantAdapter({
        baseUrl: settings.contextQdrantUrl,
        collection: settings.contextQdrantCollection,
        scope: `${continuityMode}:${scope}`,
        ...(settings.contextQdrantApiKey ? { apiKey: settings.contextQdrantApiKey } : {}),
      })
    : null;
let qdrant = createQdrant(defaultProduction.id);
let sessionGeneration = 0;
let activationEpoch = 0;
const liveCanvas = createLiveCanvas({
  initialScope: {
    productionId: defaultProduction.id,
    productionRevision: 0,
    activationEpoch: 0,
    sessionGeneration: 0,
  },
  onPublish: (document, revision, _scope, info) => {
    if (document) {
      if (stage.state().canvas?.documentId !== LIVE_VISUAL_ID) {
        stage.apply(
          { type: 'canvas', command: { type: 'set-document', documentId: LIVE_VISUAL_ID, steps: 1 } },
          { privileged: true },
        );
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
const webStage = createWebStageController({
  enabled: settings.webStageEnabled,
  customCodeEnabled: settings.webStageCustomCodeEnabled,
  initialScope: {
    productionId: defaultProduction.id,
    productionRevision: 0,
    activationEpoch: 0,
    sessionGeneration: 0,
  },
  onPublish: (payload) => {
    bus.publish({ type: 'web-stage', payload });
  },
});
webStageRef = webStage;
const liveSafety = () => {
  const state = stage.state();
  return { stopped: state.stopped, muted: state.muted, mode: state.mode };
};
let runtimeRef: ReturnType<typeof createProductionRuntime> | null = null;
const activeProductionScope = () => {
  const active = runtimeRef?.summary();
  return active ? `${active.id}#${active.revision}` : defaultProduction.id;
};
const activeProductionTitle = () => runtimeRef?.summary()?.title ?? defaultProduction.title;
const rollover = createRolloverPolicy({
  sessionDeadlineMs: settings.maxSessionSeconds * 1000,
  productionId: defaultProduction.id,
  contextMode: continuityMode,
});
const continuity = createContinuity({
  store: continuityStore,
  mode: continuityMode,
  production: defaultProduction,
  retentionDefault: settings.contextRetention,
  budgetChars: settings.contextBudgetChars,
  liveCanvas: () => liveCanvas.briefing(),
  webStage: () => webStage.briefing(),
  plan: () =>
    composePlanBriefing(stage.deck(), stage.state(), {
      ...(runtimeRef?.summary() ? {} : { deckPath }),
      deckTitle: activeProductionTitle(),
      disclosure: settings.presenterNotes,
    }),
  scene: () => {
    const state = stage.state();
    return {
      deckId: runtimeRef?.summary() ? activeProductionScope() : deckIdentity(deckPath, stage.deck()),
      slide: state.slide,
      total: state.total,
      mode: state.mode,
      stopped: state.stopped,
      muted: state.muted,
      revision: state.revision,
      capturedAt: Date.now(),
    };
  },
  ...(qdrant
    ? {
        recall: async (checkpoint) => {
          const query =
            checkpoint.decisions[checkpoint.decisions.length - 1]?.text ??
            checkpoint.openQuestions[checkpoint.openQuestions.length - 1]?.text ??
            activeProductionTitle();
          if (!qdrant) return [];
          const result = await qdrant.search(query, 5);
          return result.ok ? result.records : [];
        },
      }
    : {}),
});
runtimeRef = createProductionRuntime({
  directory: productionsDir,
  stage,
  bus,
  defaultDeck,
  allowCustomCode: settings.webStageCustomCodeEnabled,
  onActivate: async (summary) => {
    const scope = summary ? `${summary.id}#${summary.revision}` : defaultProduction.id;
    await continuity.setProduction({ id: scope, ...(summary?.title ? { title: summary.title } : {}) });
    rollover.disarm('production changed');
    activationEpoch += 1;
    liveCanvas.setProduction(summary?.id ?? defaultProduction.id, summary?.revision ?? 0, activationEpoch);
    if (stage.state().canvas?.documentId === LIVE_VISUAL_ID) {
      stage.apply({ type: 'canvas', command: { type: 'clear-canvas' } }, { privileged: true });
    }
    liveCanvas.setSessionGeneration(sessionGeneration);
    const activeProd = runtimeRef?.active() ?? null;
    webStage.loadProduction({
      scope: {
        productionId: summary?.id ?? defaultProduction.id,
        productionRevision: summary?.revision ?? 0,
        activationEpoch,
        sessionGeneration,
      },
      document: activeProd?.webStage ?? null,
      declaredMedia: activeProd?.media ?? [],
      activeSceneId: stage.state().sceneId,
    });
    await productionConversationRef?.onProductionChange();
    qdrant = createQdrant(scope);
  },
});
const productionRuntime = runtimeRef;
const visualMemory = createVisualMemoryServiceFromEnv();
const productionConversation = createProductionConversation({
  apiKey: () => settings.apiKey,
  liveModel: settings.liveModel,
  backendModel: settings.backendModel,
  voice: settings.voice,
  ...(settings.speechEagerness === undefined ? {} : { speechEagerness: settings.speechEagerness }),
  registry: showToolRegistry,
  showControl,
  bus,
  liveSafety,
  maxSessionSeconds: settings.maxSessionSeconds,
  resolveContext: () => {
    const state = stage.state();
    const active = productionRuntime.active();
    const summary = productionRuntime.summary();
    const safety = liveSafety();
    const deps = {
      deck: stage.deck(),
      state,
      enabled: showControl.enabled(),
      visuals: active?.visuals ?? [],
      liveCanvas,
      webStage,
      liveSafety: safety,
      production: summary
        ? {
            id: summary.id,
            revision: summary.revision,
            title: summary.title,
            sceneCount: summary.sceneCount,
            visualCount: summary.visualCount,
            cueCount: summary.cueCount,
            visualIds: summary.visuals,
          }
        : {
            id: defaultProduction.id,
            revision: 0,
            title: activeProductionTitle() || defaultProduction.id,
            sceneCount: stage.deck().slides.length,
            visualCount: 0,
            cueCount: 0,
            visualIds: [],
          },
      briefing: productionRuntime.active()?.briefing ?? null,
      noteDisclosure: settings.presenterNotes,
      apply: (command: Parameters<typeof stage.apply>[0]) => stage.apply(command, { privileged: true }),
    };
    return { deps, scope: liveCanvas.scope(), safety };
  },
  beforeConnect: () => {
    sessionGeneration += 1;
    liveCanvas.syncSafety(liveSafety());
    liveCanvas.setSessionGeneration(sessionGeneration);
    webStage.setSessionGeneration(sessionGeneration);
  },
  onGrantRevoked: (reason) => {
    liveCanvas.invalidateLiveSketch(reason);
  },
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
const cartridgeService = createCartridgeService({ productionsDir, runtime: productionRuntime });
const rehearsalDir = process.env.REHEARSAL_DIR?.trim() || resolve(fileURLToPath(new URL('../', import.meta.url)), '.stagemind', 'rehearsal');
const rehearsalService = createRehearsalService({ productionsDir, dir: rehearsalDir, runtime: productionRuntime, liveCanvas });
const studioDir = process.env.STUDIO_DIR?.trim() || resolve(fileURLToPath(new URL('../', import.meta.url)), '.stagemind', 'studio');
const studioService = createStudioService({ productionsDir, studioDir, runtime: productionRuntime });
const studioRehearsal = createStudioRehearsalManager();
if (context.enabled) {
  const parts = [context.memoryEnabled ? 'memory' : null, context.planEnabled ? 'presentation plan' : null].filter(Boolean).join(' + ');
  console.log(`Eli Context Gateway  -> active (private mode, read-only: ${parts}).`);
}
// Pairing state lives in this process. A restart invalidates every paired phone,
// which is the correct default: a restart is not a reason to trust a device.
const pairing = createPairing();

// --- update manager --------------------------------------------------------
//
// The server never executes an update. It can report availability, arm an
// install when a human at this laptop asks, and write a request file that a
// SEPARATE unprivileged program (server/updater.ts) consumes. Nothing here runs
// git, npm, or a shell, so a bug in these routes cannot become code execution.
const updateRoot = process.env.STAGEMIND_ROOT?.trim() || resolve(fileURLToPath(new URL('../', import.meta.url)));
let updateArmed = false;
const appVersion = readAppVersion();

const isDirector = (req: import('node:http').IncomingMessage) =>
  authorizeDirector({
    token: settings.directorToken,
    loopback: isLoopback(req.socket.remoteAddress),
    authorization: req.headers.authorization,
  }) === 'director';

let reaper: ReturnType<typeof createReaper> | undefined;

async function hangupAndForget(id: string): Promise<void> {
  // Hang up FIRST, forget and disarm SECOND. A failed hangup must leave the
  // session active in our belief and the reaper armed, otherwise a 502 from the
  // close route would quietly trade an unbilled session for a billing leak.
  await gateway.hangup(id);
  activeSessionIds.delete(id);
  reaper?.disarm(id);
  const grantId = sessionToolGrants.get(id);
  if (grantId) {
    showToolRegistry.revoke(grantId, 'session closed');
    sessionToolGrants.delete(id);
  }
}

reaper = settings.sessionReaper
  ? createReaper({
      maxSessionSeconds: settings.maxSessionSeconds,
      hangupSession: hangupAndForget,
      onReap: (id, outcome) => {
        // Log the id only as a prefix: a session id is not a secret, but the log
        // should not become a directory of live sessions either.
        const short = id.slice(0, 12);
        if (outcome === 'hung-up') console.log(`Reaper closed session ${short}… at ${settings.maxSessionSeconds}s.`);
        else console.error(`Reaper FAILED to close session ${short}… at ${settings.maxSessionSeconds}s; it may still bill.`);
      },
      onCleanupFailed: (id, cleaned) => {
        if (!cleaned) {
          console.error(`Shutdown cleanup could not confirm hangup for ${id.slice(0, 12)}…; it may still bill.`);
        }
      },
    })
  : undefined;

// Session-only credential replacement. The status read never probes; the test
// and apply paths do, through the same SDK factory live sessions use. A swap is
// refused while a session or rollover is active, and replaces only the key this
// process will use for later sessions -- never a file or the environment.
const provider = createProviderService({
  settings,
  replaceKey: (key) => {
    settings.apiKey = key;
    gateway = createGateway(settings);
  },
  activity: () => ({
    activeSessions: activeSessionIds.size + creatingSessions,
    rolloverArmed: rollover.status({
      stopped: stage.state().stopped,
      muted: stage.state().muted,
      mode: stage.state().mode,
      productionId: activeProductionScope(),
      contextMode: continuityMode,
    }).armed,
  }),
});

const server = createServer(
  createHandler({
    settings,
    createSession: async (sdp) => {
      creatingSessions += 1;
      try {
        const showToolsEnabled = showControl.enabled();
        const created = await gateway.create(sdp, {
          liveModel: settings.liveModel,
          voice: settings.voice,
          mode: settings.conversationMode,
          contextMode: context.enabled,
          delegation: showToolsEnabled ? 'responses' : 'client',
          ...(settings.speechEagerness === undefined ? {} : { speechEagerness: settings.speechEagerness }),
          ...(showToolsEnabled
            ? {
                backendModel: settings.backendModel,
                tools: toResponsesToolDefinitions(),
              }
            : {}),
          ...(settings.idleTimeoutSeconds === undefined ? {} : { idleTimeoutSeconds: settings.idleTimeoutSeconds }),
        });
        activeSessionIds.add(created.session.id);
        sessionGeneration += 1;
        liveCanvas.setSessionGeneration(sessionGeneration);
        webStage.setSessionGeneration(sessionGeneration);
        let toolGrant: { grantId: string; allowedTools: string[] } | undefined;
        if (showToolsEnabled) {
          const scope = liveCanvas.scope();
          const grant = showToolRegistry.issueGrant({
            sessionGeneration: scope.sessionGeneration,
            productionId: scope.productionId,
            productionRevision: scope.productionRevision,
            activationEpoch: scope.activationEpoch,
            allowedTools: SHOW_TOOL_NAMES,
            showControlEnabled: true,
          });
          toolGrant = { grantId: grant.id, allowedTools: [...grant.allowedTools] };
          sessionToolGrants.set(created.session.id, grant.id);
        }
        rollover.sessionStarted({ sessionId: created.session.id });
        return { id: created.session.id, sdp: created.transport.sdp, ...(toolGrant ? { toolGrant } : {}) };
      } finally {
        creatingSessions -= 1;
      }
    },
    hangupSession: hangupAndForget,
    reaper,
    provider,
    context,
    continuity: { takeOpening: () => continuity.takeOpening() },
    stage: async (req, res) => {
      // Health and update routes first: they are cheapest and they own their
      // own paths. They decline everything else, so ordering only matters for
      // correctness of ownership, not for behaviour.
      const studioResult = await handleStudioRoute(req, res, { service: studioService, rehearsal: studioRehearsal, settings });
      if (studioResult.handled) return studioResult;
      const rehearsalResult = await handleRehearsalRoute(req, res, { service: rehearsalService, settings });
      if (rehearsalResult.handled) return rehearsalResult;
      const productionConversationResult = await handleProductionConversationRoute(req, res, {
        conversation: productionConversation,
        memory: productionCanvasMemory,
        liveCanvas,
        settings,
        safety: liveSafety,
      });
      if (productionConversationResult.handled) return productionConversationResult;
      const liveResult = await handleLiveCanvasRoute(req, res, { liveCanvas, settings, safety: liveSafety });
      if (liveResult.handled) return liveResult;
      const webStageResult = await handleWebStageRoute(req, res, {
        webStage,
        runtime: productionRuntime,
        stage,
        settings,
        safety: liveSafety,
      });
      if (webStageResult.handled) return webStageResult;
      const cartridgeResult = await handleCartridgeRoute(req, res, { service: cartridgeService, settings });
      if (cartridgeResult.handled) return cartridgeResult;
      const productionResult = await handleProductionRoute(req, res, { runtime: productionRuntime, settings, stage, showControl, liveCanvas, webStage, liveSafety, toolRegistry: showToolRegistry });
      if (productionResult.handled) return productionResult;
      const continuityResult = await handleContinuityRoute(req, res, {
        continuity,
        settings,
        rollover,
        rolloverContext: () => {
          const state = stage.state();
          return {
            stopped: state.stopped,
            muted: state.muted,
            mode: state.mode,
            productionId: activeProductionScope(),
            contextMode: continuityMode,
          };
        },
      });
      if (continuityResult.handled) return continuityResult;
      const health = await handleHealthAndUpdate(req, res, {
        settings, pairing, root: updateRoot, version: appVersion, isDirector,
        runningVersion: appVersion,
        armed: () => updateArmed,
        arm: () => { updateArmed = true; },
        disarm: () => { updateArmed = false; },
      });
      if (health.handled) return health;
      // Remote routes first: /api/remote/* and the PWA assets are its own.
      // NOTE: handleRemoteRoute returns an { handled } object, which is ALWAYS
      // truthy. Testing the object directly would swallow every request that
      // the remote does not own and turn the whole stage into 404s. Test the
      // field, not the object.
      const remote = await handleRemoteRoute(req, res, { stage, bus, settings, pairing, music, narrationDir, witness, admission, runtime: productionRuntime, liveCanvas });
      if (remote.handled) return remote;
      return handleStageRoute(req, res, { stage, bus, settings, narrationDir, music, audio, witness, admission, runtime: productionRuntime, liveCanvas, webStage, soundstage });
    },
  }),
);

server.listen(settings.port, settings.host, () => {
  console.log(
    [
      '',
      `StageMind voice bench -> ${settings.origin}`,
      `Audience stage      -> http://${settings.host}:${settings.port}/stage`,
      `Director console   -> http://${settings.host}:${settings.port}/director` +
        (settings.host === '127.0.0.1' || settings.host === 'localhost'
          ? '  (loopback: no token needed)'
          : settings.directorToken
            ? '  (remote: bearer token required)'
            : '  (REMOTE WITH NO TOKEN — refusing)'),
      `Bound to ${settings.host} · deck ${deck.slides.length} slides from ${deckPath}`,
      `${settings.maxSessionSeconds}s server-enforced session limit` +
        (settings.sessionReaper ? '' : ' (REAPER DISABLED)') +
        ` · idle timeout ${settings.idleTimeoutSeconds === undefined ? 'off' : `${settings.idleTimeoutSeconds}s`}` +
        ` · model ${settings.liveModel}` +
        ` · speech eagerness ${settings.speechEagerness ?? 'default'}`,
      settings.apiKey
        ? 'Server API key configured.'
        : 'Set OPENAI_API_KEY in .env and restart to connect. The voice panel will load; the stage works without a key.',
      '',
    ].join('\n'),
  );

  if (settings.hotspotMode) {
    console.log(
      [
        'Ad-hoc hotspot mode (issue #17):',
        `  Phone joins Wi-Fi SSID and opens  http://${settings.host}:${settings.port}/remote`,
        '  Create the hotspot FIRST with:  scripts/ad-hoc-hotspot.sh up',
        '  Then pair the phone from the director console (Pair a phone).',
        '  STOP, pairing, and director auth are unchanged; the phone is a director.',
        '',
      ].join('\n'),
    );
  }
});

let stopping = false;
const DRAIN_TIMEOUT_MS = 5000;

async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  console.log(`\n${signal} received; closing listener.`);

  // Stop accepting new connections first, then drain. New sessions are already
  // refused by the handler because stopAll() sets the reaper's stopped flag,
  // so anything created from here on is hung up inline and never armed.
  server.close(() => {
    // Exit only after the drain below has had its chance. server.close's
    // callback fires when connections close, which is not the same event; the
    // drain owns the exit.
  });
  server.closeIdleConnections();
  setTimeout(() => server.closeAllConnections(), 1000).unref();

  // Close the audience and director streams: an open SSE connection is not an
  // idle connection, so the server would otherwise wait for it forever.
  bus.closeAll();

  if (productionConversationRef) {
    try {
      await productionConversationRef.shutdown();
    } catch {
      // Best-effort shutdown; existing voice-session drain still runs below.
    }
  }

  // Drain live sessions BEFORE exiting. A restart is exactly when an open
  // session is most likely to be orphaned and left billing; the in-memory
  // reaper dies with the process, so it cannot protect us across a restart.
  if (reaper) {
    const armed = reaper.stopAll();
    if (armed.length > 0) {
      console.log(`Hanging up ${armed.length} live session(s) before exit.`);
      // Bounded wait: a hung provider call must not block the restart forever,
      // but the hangup POSTs must be given a real chance to complete.
      const settled = await Promise.race([
        Promise.allSettled(armed.map((id) => gateway.hangup(id))),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), DRAIN_TIMEOUT_MS).unref()),
      ]);
      if (settled === null) {
        console.error(
          `Drain timed out after ${DRAIN_TIMEOUT_MS}ms; ${armed.length} session(s) may still bill: ` +
            armed.map((id) => id.slice(0, 12) + '...').join(', '),
        );
      } else {
        settled.forEach((result, index) => {
          if (result.status === 'rejected') {
            console.error(
              `Shutdown drain FAILED to hang up session ${armed[index]!.slice(0, 12)}...; it may still bill.`,
            );
          }
        });
      }
    }
  }
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
