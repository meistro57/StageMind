#!/usr/bin/env node
// Pre-commit staging check for StageMind.
//
// Born from the 2026-12-05 incident: `git add -A` in a shared checkout swept
// unauthored lane files into a host-guard commit (see tag bad-add-A-contaminated).
//
// Usage:  node scripts/precommit-check.mjs [--commit-message-file <path>]
// Exit 0 = staging set looks consistent with a single-lane commit.
// Exit 1 = refuse; print why.
//
// This inspects the STAGED set only. It cannot see intent.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const msgFlag = args.indexOf('--commit-message-file');
const messagePath = msgFlag !== -1 ? args[msgFlag + 1] : null;
const message = messagePath ? readFileSync(messagePath, 'utf8') : '';

const git = (...a) => execFileSync('git', a, { encoding: 'utf8' });

let stagedRaw;
try {
  stagedRaw = git('diff', '--cached', '--name-only', '--diff-filter=ACMR');
} catch (e) {
  console.error('precommit-check: cannot run git diff --cached:', e.message);
  process.exit(1);
}
const staged = stagedRaw
  .split('\n')
  .map((s) => s.trim())
  .filter(Boolean);

if (staged.length === 0) {
  console.error('precommit-check: nothing is staged. Refusing an empty commit.');
  process.exit(1);
}

// Lanes are path prefixes that belong to a distinct stream of work.
// A commit touching more than one lane is legal, but the message must say so.
const LANES = {
  remote: [
    'client/',
    'server/pairing.ts',
    'server/remote.ts',
    'server/events.ts',
    'tests/remote.test.ts',
    'tests/remote-layout.test.ts',
    'tests/remote-resilience.test.ts',
    // Issue #11: the remote's volume pair. Its gate/acknowledgement logic is a
    // helper the remote route owns, not stage state, so it belongs here.
    'server/music-volume.ts',
    'tests/music-volume.test.ts',
    'tests/remote-volume.test.ts',
  ],
  'host-guard': ['server/http.ts', 'tests/stage-http.test.ts'],
  stage: [
    'server/stage.ts',
    'server/stage-http.ts',
    'server/audio-state.ts',
    'tests/stage.test.ts',
    'tests/stage-client.test.ts',
    'tests/audio-state.test.ts',
    'tests/audio-http.test.ts',
  ],
  // Ad-hoc Wi-Fi hotspot (issue #17): the planner/bind-address module, its
  // test, the operator hotspot script, and the config field it hooks into.
  'ad-hoc': [
    'server/ad-hoc.ts',
    'tests/ad-hoc.test.ts',
    'scripts/ad-hoc-hotspot.sh',
    'server/config.ts',
    'server/index.ts',
    'package.json',
    'package-lock.json',
  ],
  // Provider credential settings (issue #41): the sanitised upstream diagnosis,
  // the SDK client factory, the metadata preflight/replacement service and its
  // offline tests.
  provider: [
    'server/provider.ts',
    'server/openai.ts',
    'server/upstream.ts',
    'tests/provider.test.ts',
    'tests/upstream.test.ts',
  ],
  // Provider-independent continuity (parent #21): checkpoint contract/store,
  // bounded briefing, handoff state machine, director controls and the
  // two-hour endurance harness.
  continuity: [
    'server/context-contract.ts',
    'server/checkpoint-store.ts',
    'server/context-builder.ts',
    'server/continuity.ts',
    'server/continuity-http.ts',
    'server/qdrant-context.ts',
    'tests/context-contract.test.ts',
    'tests/checkpoint-store.test.ts',
    'tests/context-builder.test.ts',
    'tests/continuity.test.ts',
    'tests/continuity-http.test.ts',
    'tests/continuity-browser.test.ts',
    'tests/continuity-endurance.test.ts',
    'tests/qdrant-context.test.ts',
    'server/rollover.ts',
    'tests/rollover.test.ts',
    'tests/rollover-http.test.ts',
  ],
  production: [
    'server/production.ts',
    'server/production-runtime.ts',
    'server/production-http.ts',
    'server/cartridge.ts',
    'server/cartridge-http.ts',
    'server/live-visual.ts',
    'server/live-canvas-http.ts',
    'server/live-speech.ts',
    'server/production-conversation.ts',
    'server/production-conversation-http.ts',
    'server/production-canvas-memory.ts',
    'server/show-tools.ts',
    'server/visual.ts',
    'server/canvas.ts',
    'server/rehearsal.ts',
    'server/rehearsal-http.ts',
    'server/soundstage.ts',
    'server/studio-schema.ts',
    'server/studio.ts',
    'server/studio-rehearsal.ts',
    'server/studio-http.ts',
    'server/node-composer.ts',
    'tests/studio-timeline.test.ts',
    'tests/studio.test.ts',
    'tests/studio-rehearsal.test.ts',
    'tests/studio-http.test.ts',
    'tests/node-composer.test.ts',
    'tests/node-composer-http.test.ts',
    'tests/node-composer-client.test.ts',
    'tests/soundstage.test.ts',
    'tests/production.test.ts',
    'tests/production-runtime.test.ts',
    'tests/production-http.test.ts',
    'tests/production-context.test.ts',
    'tests/cartridge.test.ts',
    'tests/cartridge-http.test.ts',
    'tests/live-visual.test.ts',
    'tests/live-canvas-http.test.ts',
    'tests/show-tools.test.ts',
    'tests/working-draft-inspection.test.ts',
    'tests/live-speech.test.ts',
    'tests/production-conversation.test.ts',
    'tests/production-portability.test.ts',
    'tests/visual.test.ts',
    'tests/visual-contrast.test.ts',
    'tests/canvas.test.ts',
    'tests/rehearsal.test.ts',
    'tests/rehearsal-http.test.ts',
  ],
  // Mission 011 conversational canvas and shared AI tool architecture.
  ai: [
    'server/ai-conversation.ts',
    'server/ai-provider-types.ts',
    'server/conversation-simulator.ts',
    'server/drawing-inspection.ts',
    'server/live-voice-tools.ts',
    'server/gpt-live-session.ts',
    'server/ollama-provider.ts',
    'server/remote-text-provider.ts',
    'server/protocol.ts',
    'tests/ai-conversation.test.ts',
    'tests/ai-conversation-http.test.ts',
    'tests/ai-tools.test.ts',
    'tests/app-live-tools.test.ts',
    'tests/live-voice-tools.test.ts',
    'tests/gpt-live-session.test.ts',
    'tests/gpt-live-1.2-audio.test.ts',
    'tests/http.test.ts',
  ],
  'visual-memory': ['server/visual-memory.ts', 'tests/visual-memory.test.ts'],
  // Epic #44 / Slices 1-6 (#45-#50): opt-in Live Web Stage contract, trusted
  // component registry, controller, conversational authoring, isolated custom-code
  // sandbox, embedded SVG/Live Sketch canvas, local Three.js 3D, HTTP routes and offline tests.
  'web-stage': [
    'server/web-stage.ts',
    'server/web-stage-registry.ts',
    'server/web-stage-http.ts',
    'server/living-scenes.ts',
    'tests/web-stage.test.ts',
    'tests/web-stage-http.test.ts',
    'tests/living-scenes.test.ts',
    'tests/web-stage-authoring.test.ts',
    'tests/web-stage-sandbox.test.ts',
    'tests/web-stage-svg-canvas.test.ts',
    'tests/web-stage-3d.test.ts',
    'tests/web-stage-rehearsal.test.ts',
  ],
  docs: ['docs/', 'README.md'],
  // The guard and its test are infrastructure, not a product lane. Claimed so
  // the check does not flag its own files as unclaimed (which it correctly did
  // on first run). Changes here still require the docs lane to be declared if
  // combined with product code.
  tooling: [
    'scripts/',
    'eslint.config.mjs',
    '.prettierrc.json',
    'tests/precommit-check.test.ts',
    'tests/kiosk.test.ts',
    'tests/canvas-playground.test.ts',
    'tests/canvas-studio.test.ts',
    'tests/living-hive.test.ts',
    'tests/spatial.test.ts',
    'tests/spatial-fixtures.ts',
    'tests/spatial-semantic.test.ts',
    'tests/spatial-corrections.test.ts',
    'tests/spatial-intent.test.ts',
    'tests/visual-animation.test.ts',
    'tests/solar-system-inspection.ts',
    'tests/solar-system-corrected.ts',
    'tests/solar-system-corrected.test.ts',
    'tests/solar-system-v2.ts',
    'tests/solar-system-v2.test.ts',
    'tests/helpers/',
    'tests/test-env.test.ts',
    'tests/lan-helper.test.ts',
    'tests/lockordering.test.ts',
    'tests/updater-cli-lock.test.ts',
    'tests/admission.test.ts',
    'tests/witness.test.ts',
  ],
};

// Any staged path under these roots must belong to a lane. Unclaimed paths
// under them fail closed (see unclassified handling below).
const CODE_ROOTS = /^(server|client|tests)\//;

const laneOf = (p) => {
  for (const [lane, prefixes] of Object.entries(LANES)) {
    if (prefixes.some((pre) => p === pre || p.startsWith(pre))) return lane;
  }
  return null;
};

const touched = new Map(); // lane -> [paths]
const unclassified = []; // staged paths under code roots that match no lane

for (const p of staged) {
  const lane = laneOf(p);
  if (!lane) {
    // Fail closed: a staged path under a code root that no lane claims is
    // exactly how 945cf26 happened (a new untracked file swept in beside a
    // listed one). Silence here was a hole: the path was excluded from the
    // lane count rather than flagged.
    if (CODE_ROOTS.test(p)) unclassified.push(p);
    continue;
  }
  if (!touched.has(lane)) touched.set(lane, []);
  touched.get(lane).push(p);
}

const codeLanes = [...touched.keys()].filter((l) => l !== 'docs').sort();
const problems = [];

// The commit message may authorise a multi-lane commit, but only by declaring
// the exact set. Parsing, not substring search: "this is definitely not the
// remote lane / lanes: nope" must NOT satisfy the requirement. Kepler found
// three wordings that passed a substring test, and the first is realistic --
// an agent honestly describing what it thinks it is committing is precisely
// how 945cf26's message read.
function declaredLanes(text) {
  const m = /^\s*lanes:\s*(.+)$/im.exec(text);
  if (!m) return null;
  return m[1]
    .split(/[,;\s]+/)
    .map((t) => t.trim().toLowerCase().replace(/\.$/, ''))
    .filter(Boolean)
    .sort();
}

const declared = declaredLanes(message);
const sameSet = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

if (unclassified.length > 0) {
  problems.push('staged set contains path(s) under a code root that no lane claims: ' + unclassified.join(', '));
  problems.push(
    'Either add the path to a lane in this script, or move it out of the ' +
      'code roots. An unclaimed path is not checked, and the incident shape ' +
      'is a new file swept in beside a listed one.',
  );
}

// Rule: two or more code lanes in one commit is the incident shape.
// It is allowed only when the message declares the exact set on a `lanes:`
// line. Any mismatch -- missing, extra, misspelled, or negated -- refuses.
if (codeLanes.length > 1) {
  if (!declared) {
    problems.push(
      `staged set spans multiple code lanes (${codeLanes.join(', ')}); ` +
        `commit message has no "lanes:" line declaring them.`,
    );
    for (const l of codeLanes) problems.push(`  [${l}] ${touched.get(l).join(', ')}`);
  } else if (!sameSet(declared, codeLanes)) {
    problems.push(
      `commit message declares lanes: ${declared.join(', ')} ` +
        `but the staged set is: ${codeLanes.join(', ')}. They must match exactly.`,
    );
    for (const l of codeLanes) problems.push(`  [${l}] ${touched.get(l).join(', ')}`);
  }
}

// Rule: the remote lane and the host-guard lane together is exactly 945cf26.
// This pairing has never been accidental-and-fine, so it needs the same exact
// declaration as above; there is no separate escape hatch any more.
if (touched.has('remote') && touched.has('host-guard')) {
  const authorised = declared && sameSet(declared, codeLanes);
  if (!authorised) {
    problems.push(
      'staged set contains BOTH the remote lane and the host-guard lane. ' +
        'This is the exact shape of contaminated commit 945cf26. ' +
        'Stage one lane, commit it, then stage the other. If genuinely ' +
        'intentional, declare it on a "lanes:" line listing exactly the ' +
        'staged code lanes.',
    );
  }
}

if (problems.length > 0) {
  console.error('precommit-check: REFUSING to commit.');
  for (const p of problems) console.error(' - ' + p);
  console.error('\nSee docs/ENGINEERING-RULES.md. Check `git diff --cached --stat`.');
  process.exit(1);
}

console.log(
  `precommit-check: ok — ${staged.length} file(s) staged` +
    (codeLanes.length ? `, lane(s): ${codeLanes.join(', ')}` : ''),
);
process.exit(0);
