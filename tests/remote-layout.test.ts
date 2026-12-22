import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const html = readFileSync('client/remote.html', 'utf8');
const css = readFileSync('client/remote.css', 'utf8');
const js = readFileSync('client/remote.js', 'utf8');

test('remote has distinct, naturally sized navigation, cue, music and sticky safety sections', () => {
  const positions = ['navigation-pad', 'mode-pad', 'production-pad', 'live-pad', 'audio-pad', 'safety-pad']
    .map(name => html.indexOf(name));
  assert.ok(positions.every((p, i) => p >= 0 && (!i || p > positions[i - 1])));
  assert.match(css, /\.remote\s*\{[^}]*display:\s*flex;/);
  assert.match(css, /\.safety-pad\s*\{[^}]*position:\s*sticky;[^}]*bottom:\s*0;/);
  assert.match(css, /\[hidden\]\s*\{\s*display:\s*none\s*!important/);
  for (const verb of ['previous', 'next', 'toggle-mute', 'blackout']) {
    assert.equal((html.match(new RegExp(`"${verb}"`, 'g')) ?? []).length, verb === 'blackout' ? 2 : verb === 'next' ? 2 : 1);
  }
  assert.equal((html.match(/data-stop=/g) ?? []).length, 1);
});

test('remote hides only duplicate standard navigation and fences remaining production cues', () => {
  function element() {
    const children: any[] = [];
    return {
      hidden: false, disabled: false, dataset: {} as Record<string, string>,
      textContent: '', children, className: '',
      classList: { toggle() {}, add() {}, remove() {} },
      setAttribute() {}, addEventListener() {},
      appendChild(el: any) { children.push(el); },
      querySelectorAll() { return children; },
    };
  }
  const nodes = new Map<string, ReturnType<typeof element>>();
  const node = (id: string) => {
    if (!nodes.has(id)) nodes.set(id, element());
    return nodes.get(id)!;
  };
  const stop = element(); stop.dataset.stop = '1';
  const next = element(); next.dataset.cmd = '{"type":"next"}';
  const prev = element(); prev.dataset.cmd = '{"type":"previous"}';
  const sandbox: any = {
    document: { getElementById: node, querySelectorAll: () => [stop, next, prev], createElement: element },
  };
  runInNewContext(js.replace(/\nboot\(\);\s*$/, '\n') +
    '\nglobalThis.remoteTest = { render, renderLayout };', sandbox);
  const { render, renderLayout } = sandbox.remoteTest;
  render({ mode: 'slides', slide: 0, total: 2, muted: false, stopped: false });
  renderLayout({ active: true, revision: 7, title: 'Training', buttons: [
    { label: 'Next', action: { verb: 'next' } },
    { label: 'Previous', action: { verb: 'previous' } },
    { label: 'Next chapter', action: { verb: 'next' } },
    { label: 'Start', action: { verb: 'goto', sceneId: 'opening' } },
  ] });
  const cues = node('production-pad').children;
  assert.deepEqual(cues.map(c => c.textContent), ['Next chapter', 'Start']);
  assert.ok(cues.every(c => c.dataset.productionRevision === '7'));
  assert.ok(prev.disabled);
  assert.ok(!next.disabled);
  render({ mode: 'blackout', slide: 1, total: 2, muted: true, stopped: true });
  assert.ok(cues.every(c => c.disabled));
  assert.ok(!stop.disabled);
  render({ mode: 'slides', slide: 1, total: 2, muted: true, stopped: false });
  assert.ok(cues.every(c => !c.disabled));
  assert.ok(next.disabled);
  assert.ok(!prev.disabled);
});
