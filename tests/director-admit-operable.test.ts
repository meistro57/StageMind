// The audience-seat panel rendered perfectly and did nothing.
//
// The button ships `disabled` in the markup so it cannot be pressed before the
// module decides whether this machine may admit. The first live browser drill
// found that NOTHING ever turned it back on: the remote branch disabled it, the
// list-refresh re-disabled it, and the local branch simply never re-enabled it.
// Every server test was green, because the server was always correct.
//
// This test reads the shipped console source and asserts the enable exists on
// the LOCAL path only. It is deliberately a source assertion rather than a DOM
// run: the defect was an absent branch, and a test that can pass while the
// branch is absent is the test that already existed.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const source = readFileSync(resolve('client/director.js'), 'utf8');

function blockAfter(marker: string): string {
  const at = source.indexOf(marker);
  assert.notEqual(at, -1, `expected to find ${marker} in client/director.js`);
  // Take the next 900 characters: enough to cover the branch body without
  // running past it into the click handler's own `disabled = true`.
  return source.slice(at, at + 900);
}

test('the console enables the admit button on the director machine', () => {
  const branch = blockAfter('if (!audienceIsLocal()) {');
  const remote = branch.slice(0, branch.indexOf('} else {'));
  const local = branch.slice(branch.indexOf('} else {'));

  assert.match(remote, /audAdmitBtn\.disabled = true/, 'the remote branch must keep it disabled');
  assert.match(
    local,
    /audAdmitBtn\.disabled = false/,
    'the local branch must ENABLE the button, or admission is unreachable from the console',
  );
});

test('the disabled attribute survives as the safe default in the markup', () => {
  const html = readFileSync(resolve('client/director.html'), 'utf8');
  const btn = html.slice(html.indexOf('id="audience-admit"'), html.indexOf('id="audience-admit"') + 120);
  assert.match(btn, /disabled/, 'the button must ship disabled so it cannot be pressed before module init');
});
