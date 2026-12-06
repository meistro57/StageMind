// The update manager's security boundary.
//
// These tests exist to fail if the boundary erodes. The most important one is
// the first: a paired phone must never hold update authority. If someone later
// "simplifies" authorizeUpdate to reuse remoteAuthorized, that test goes red.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authorizeUpdate, refusalMessage } from '../server/update-auth.ts';
import { checkRef, checkSource, isTrustedRepo, TRUSTED_REPO } from '../server/update-source.ts';

const TOKEN = 'a'.repeat(32);

test('a paired remote cookie never grants update authority', () => {
  // This is the whole point of the separate authority. It is refused even on
  // loopback, where every other check would normally pass.
  for (const loopback of [true, false]) {
    const decision = authorizeUpdate({
      directorToken: TOKEN,
      loopback,
      authorization: `Bearer ${TOKEN}`,
      pairedCookiePresent: true,
      loopbackConfirmed: true,
    });
    assert.deepEqual(decision, { ok: false, reason: 'not_operator' }, `loopback=${loopback}`);
  }
});

test('loopback alone is not authority; it needs a local confirmation', () => {
  const unarmed = authorizeUpdate({
    directorToken: TOKEN,
    loopback: true,
    pairedCookiePresent: false,
    loopbackConfirmed: false,
  });
  assert.deepEqual(unarmed, { ok: false, reason: 'wheel_not_armed' });

  const armed = authorizeUpdate({
    directorToken: TOKEN,
    loopback: true,
    pairedCookiePresent: false,
    loopbackConfirmed: true,
  });
  assert.deepEqual(armed, { ok: true, via: 'loopback_confirm' });
});

test('a remote caller cannot arm its way in', () => {
  // loopbackConfirmed is only ever set by the loopback-only /confirm route, but
  // even if it were set, a non-loopback caller with no bearer is refused.
  const decision = authorizeUpdate({
    directorToken: TOKEN,
    loopback: false,
    pairedCookiePresent: false,
    loopbackConfirmed: true,
  });
  assert.equal(decision.ok, false);
  assert.equal(decision.ok === false && decision.reason, 'no_credential');
});

test('the director bearer token is accepted from anywhere', () => {
  const decision = authorizeUpdate({
    directorToken: TOKEN,
    loopback: false,
    authorization: `Bearer ${TOKEN}`,
    pairedCookiePresent: false,
    loopbackConfirmed: false,
  });
  assert.deepEqual(decision, { ok: true, via: 'director' });
});

test('a wrong or missing bearer is refused, and an empty configured token never matches', () => {
  const wrong = authorizeUpdate({
    directorToken: TOKEN,
    loopback: false,
    authorization: 'Bearer nope',
    pairedCookiePresent: false,
    loopbackConfirmed: false,
  });
  assert.equal(wrong.ok, false);

  // An unconfigured token must not degrade to "anything works".
  const empty = authorizeUpdate({
    directorToken: '',
    loopback: false,
    authorization: 'Bearer ',
    pairedCookiePresent: false,
    loopbackConfirmed: false,
  });
  assert.equal(empty.ok, false);
});

test('refusal messages never echo a credential', () => {
  for (const reason of ['no_credential', 'not_operator', 'wheel_not_armed'] as const) {
    const text = refusalMessage(reason);
    assert.ok(!text.includes(TOKEN));
    assert.ok(text.length > 10);
  }
});

test('the trusted repo is matched exactly, not loosely', () => {
  assert.equal(isTrustedRepo(TRUSTED_REPO), true);
  assert.equal(isTrustedRepo('https://github.com/meistro57/StageMind'), true);
  // Lookalikes that a substring or case-insensitive check would let through.
  const rejected = [
    'https://github.com/meistro57/StageMind-evil.git',
    'https://github.com/meistro57/stagemind.git',
    'https://github.com/attacker/StageMind.git',
    'https://github.com/meistro57/StageMind.git@evil.example/x',
    'http://github.com/meistro57/StageMind.git',
    'git@github.com:meistro57/StageMind.git',
    'https://github.com/meistro57/StageMind.git/',
    ' https://github.com/meistro57/StageMind.git.patch',
  ];
  for (const url of rejected) assert.equal(isTrustedRepo(url), false, url);
});

test('refs are main or a vX.Y.Z tag and nothing else', () => {
  assert.equal(checkRef('main'), null);
  assert.equal(checkRef('v0.1.4'), null);
  assert.equal(checkRef('v10.0.0'), null);
  // Each of these is a way to make git do something other than check out code.
  assert.equal(checkRef('--upload-pack=touch /tmp/pwn'), 'ref_starts_with_dash');
  assert.equal(checkRef('--exec=sh'), 'ref_starts_with_dash');
  assert.equal(checkRef('feature/anything'), 'bad_ref');
  assert.equal(checkRef('HEAD~1'), 'unsafe_character');
  assert.equal(checkRef('v0.1.4^{commit}'), 'unsafe_character');
  assert.equal(checkRef('main:refs/heads/x'), 'unsafe_character');
  assert.equal(checkRef(''), 'bad_ref');
  assert.equal(checkRef(undefined), 'bad_ref');
  assert.equal(checkRef(42), 'bad_ref');
});

test('checkSource reports the first problem it finds', () => {
  assert.equal(checkSource(TRUSTED_REPO, 'main'), null);
  assert.equal(checkSource('https://evil.example/x.git', 'main'), 'not_trusted_repo');
  assert.equal(checkSource(TRUSTED_REPO, '--exec'), 'ref_starts_with_dash');
});
