import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const script = resolve('scripts/stage-kiosk.sh');

function run(args: string[]) {
  return spawnSync('bash', [script, ...args], { encoding: 'utf8' });
}

test('the kiosk launcher is syntactically valid and documents its exit', () => {
  assert.equal(spawnSync('bash', ['-n', script]).status, 0);
  const help = run(['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Alt\+F4/);
  assert.match(help.stdout, /Normal browser\s+mode remains available/i);
});

test('dry-run prints a safe, local argv with a dedicated profile', () => {
  const profile = mkdtempSync(join(tmpdir(), 'stagemind-kiosk-'));
  try {
    const out = run([
      '--dry-run',
      '--browser', '/bin/true',
      '--profile', profile,
      '--window-position', '1920,0',
      '--window-size', '1920x1080',
    ]);
    assert.equal(out.status, 0, out.stderr);
    const lines = out.stdout.trim().split('\n');
    assert.equal(lines[0], '/bin/true');
    assert.ok(lines.includes('--kiosk'));
    assert.ok(lines.includes('--app=http://127.0.0.1:3000/stage'));
    assert.ok(lines.includes(`--user-data-dir=${profile}`));
    assert.ok(lines.includes('--window-position=1920,0'));
    assert.ok(lines.includes('--window-size=1920x1080'));
    assert.ok(!lines.some((line) => line.includes('--no-sandbox')), 'security must not be relaxed');
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
});

test('the launcher refuses remote URLs, non-stage paths and unknown flags', () => {
  for (const args of [
    ['--dry-run', '--browser', '/bin/true', '--url', 'http://example.com/stage'],
    ['--dry-run', '--browser', '/bin/true', '--url', 'http://127.0.0.1:3000/director'],
    ['--dry-run', '--browser', '/bin/true', '--window-position', 'left,top'],
    ['--dry-run', '--browser', '/bin/true', '--window-size', 'big'],
    ['--dry-run', '--browser', '/bin/true', '--unknown'],
    ['--dry-run', '--browser', '/definitely/not/executable'],
  ]) {
    const out = run(args);
    assert.equal(out.status, 2, `${args.join(' ')} must be refused`);
    assert.match(out.stderr, /refusing/);
  }
});

test('the launcher never uses root, eval, or network download tools', () => {
  const text = readFileSync(script, 'utf8');
  assert.doesNotMatch(text, /\bsudo\b/);
  assert.doesNotMatch(text, /\beval\b/);
  assert.doesNotMatch(text, /\b(curl|wget)\b/);
  assert.match(text, /--kiosk/);
  assert.match(text, /--user-data-dir/);
});
