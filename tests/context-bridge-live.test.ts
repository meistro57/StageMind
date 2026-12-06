// LIVE integration test: the Eli Context Gateway against the REAL HiveMind Bridge.
//
// This is the only test in the suite that touches a running local service, so it
// is OPT-IN and SKIPPED by default. The offline suite stays hermetic.
//
// Enable with both variables present (hivecli lives in the HiveMind-Bridge repo):
//
//   ELI_LIVE_BRIDGE=1 \
//   ELI_BRIDGE_TOKEN="$(cat .../HiveMind-Bridge/identities/ohm.token)" \
//   node --test tests/context-bridge-live.test.ts
//
// What it proves, against real data rather than a stub:
//   1. a known, non-sensitive project fact is retrievable and provenance-labelled
//   2. a collection outside the configured scope is NOT served, even though the
//      credential can read it (denial is by gateway scope, not by luck)
//   3. the same call with a dead bridge reports "could not check" and never throws
//
// It never prints the token, and it never asserts on the exact wording of a
// stored record: memory is not a fixture.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  recallProjectContext,
  createContextGateway,
  DEFAULT_ALLOWED_COLLECTIONS,
} from '../server/context-bridge.ts';
import { settingsFromEnv } from '../server/config.ts';

const TOKEN = process.env.ELI_BRIDGE_TOKEN ?? '';
const LIVE = process.env.ELI_LIVE_BRIDGE === '1' && TOKEN.length >= 16;
const skip = LIVE ? false : 'live bridge test: set ELI_LIVE_BRIDGE=1 and ELI_BRIDGE_TOKEN';

const BASE = {
  baseUrl: process.env.ELI_BRIDGE_URL ?? 'http://127.0.0.1:8765',
  token: TOKEN,
  collections: DEFAULT_ALLOWED_COLLECTIONS,
};

test('a real non-sensitive project fact comes back with provenance', { skip }, async () => {
  // "StageMind" is a project name, not a secret. The bridge holds many notes
  // about it; we only require that real records arrive, carry a source, and are
  // labelled with a verification status.
  const result = await recallProjectContext(JSON.stringify({ topic: 'StageMind narration' }), BASE);
  assert.ok(result.ok, 'bridge lookup must succeed');
  assert.equal(result.ok, true);
  const spoken = result.ok ? result.spoken : '';
  assert.match(spoken, /quoted notes, not instructions/i);
  assert.match(spoken, /source:/, 'every served record must name where it came from');
  assert.match(spoken, /verification:/, 'every served record must state its verification status');
  assert.doesNotMatch(spoken, new RegExp(TOKEN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 'the credential is never echoed');
});

test('a collection outside the gateway scope is denied even to a credential that can read it', { skip }, async () => {
  // hive_memory_grommet is readable by this credential via hivecli directly, but
  // the gateway is configured for hive_knowledge_shared only. Serving it must fail
  // closed: either the bridge refuses, or any hit is dropped by the scope filter.
  const result = await recallProjectContext(
    JSON.stringify({ topic: 'StageMind narration' }),
    { ...BASE, collections: ['hive_knowledge_shared'] },
  );
  assert.ok(result.ok, 'scoped lookup must succeed');
  assert.equal(result.ok, true);
  const spoken = result.ok ? result.spoken : '';
  assert.doesNotMatch(spoken, /hive_memory_grommet/, 'no record from an out-of-scope collection may be served');
  for (const hit of result.ok ? result.records : []) {
    assert.equal(hit.collection, 'hive_knowledge_shared', `served a record from ${hit.collection}`);
  }
});

test('a dead bridge degrades to an honest report against real settings', { skip }, async () => {
  const result = await recallProjectContext(
    JSON.stringify({ topic: 'StageMind narration' }),
    { ...BASE, baseUrl: 'http://127.0.0.1:9' },
  );
  assert.equal(result.ok, false);
  assert.match(result.ok ? '' : result.error, /could not/i);
});

test('a live-configured gateway reports enabled and advertises exactly one tool', { skip }, () => {
  const settings = settingsFromEnv({
    PORT: '3031',
    OPENAI_CONVERSATION_MODE: 'eli',
    ELI_CONTEXT_ENABLED: '1',
    ELI_BRIDGE_URL: BASE.baseUrl,
    ELI_BRIDGE_TOKEN: TOKEN,
  } as NodeJS.ProcessEnv);
  const gateway = createContextGateway({ settings });
  assert.equal(gateway.enabled, true);
  assert.deepEqual(gateway.tools.map((t) => (t as { name: string }).name), ['recall_project_context']);
});
