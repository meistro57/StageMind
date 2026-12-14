import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  builtInScenarios,
  executeScenario,
  loadScenarioFile,
  runPlayground,
  validateScenario,
  type AggregateResult,
  type PlaygroundScenario,
} from '../scripts/canvas-playground.ts';

const execFileAsync = promisify(execFile);

async function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'stagemind-canvas-playground-'));
}

function customScenario(): PlaygroundScenario {
  return {
    schemaVersion: 1,
    id: 'custom-json',
    title: 'Custom JSON scenario',
    description: 'A small validated external scenario.',
    illustrative: true,
    initial: { mode: 'explore', authoring: true, aiEnabled: true },
    steps: [
      {
        kind: 'tool',
        tool: 'canvas-patch',
        arguments: {
          baseRevision: 0,
          requestId: 'custom-1',
          ops: [{ op: 'add', element: { id: 'box', kind: 'rect', x: 10, y: 10, w: 50, h: 50, fill: 'accent' } }],
        },
        expect: { ok: true, pendingRevision: 1 },
      },
      { kind: 'director', action: 'approve', revision: 1, expect: { ok: true, approvedRevision: 1, pendingRevision: null } },
    ],
  };
}

test('built-in scenarios validate and all ten pass with safe SVG and gallery output', async () => {
  const scenarios = builtInScenarios();
  assert.equal(scenarios.length, 10);
  for (const scenario of scenarios) {
    const validation = validateScenario(scenario);
    assert.equal(validation.ok, true, `${scenario.id} must validate`);
  }
  const dir = await tempDir();
  try {
    const run = await runPlayground(scenarios, { outDir: dir });
    assert.equal(run.aggregate.status, 'passed');
    assert.equal(run.aggregate.scenarioCount, 10);
    assert.equal(run.aggregate.passed, 10);
    assert.equal(run.aggregate.failed, 0);

    const results = JSON.parse(await readFile(join(dir, 'results.json'), 'utf8')) as AggregateResult;
    assert.equal(results.status, 'passed');
    const gallery = await readFile(join(dir, 'index.html'), 'utf8');
    assert.match(gallery, /<img src="scenarios\//);
    assert.doesNotMatch(gallery, /<script/i);
    assert.match(gallery, /Illustrative solar-system model/);
    const summary = await readFile(join(dir, 'summary.txt'), 'utf8');
    assert.match(summary, /Status: PASSED/);

    for (const scenario of results.scenarios) {
      assert.equal(scenario.status, 'passed', scenario.id);
      assert.ok(scenario.stepCount > 0, `${scenario.id} has steps`);
      for (const step of scenario.steps) {
        assert.ok(step.before && step.after, `${scenario.id} step ${step.step} records before/after state`);
      }
      for (const group of [scenario.previews.approved, scenario.previews.pending]) {
        if (!group) continue;
        for (const relative of [group.animated, group.reducedMotion]) {
          const svg = await readFile(join(dir, relative), 'utf8');
          assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/, `${relative} has an SVG root`);
          assert.match(svg, /class="visual-scene"/, `${relative} is a visual scene`);
          assert.doesNotMatch(svg, /<script/i);
          assert.doesNotMatch(svg, /<foreignObject/i);
          assert.doesNotMatch(svg, /\son[a-z]+\s*=/i);
        }
      }
    }

    const solar = results.scenarios.find((scenario) => scenario.id === '02-animated-solar-system');
    assert.ok(solar);
    assert.equal(solar.illustrative, true);
    assert.match(solar.disclaimer ?? '', /not to scale/i);
    const solarAnimated = await readFile(join(dir, solar.previews.approved!.animated), 'utf8');
    const solarReduced = await readFile(join(dir, solar.previews.approved!.reducedMotion), 'utf8');
    assert.match(solarAnimated, /<animate(?:Transform)?\b/);
    assert.doesNotMatch(solarReduced, /<animate/);

    const pending = results.scenarios.find((scenario) => scenario.id === '06-pending-approved-isolation');
    assert.ok(pending);
    assert.ok(pending.previews.approved);
    assert.ok(pending.previews.pending);
    assert.notEqual(pending.previews.approved!.animated, pending.previews.pending!.animated);
    assert.equal(pending.final.approvedRevision, 1);
    assert.equal(pending.final.pendingRevision, 2);
    const pendingSvg = await readFile(join(dir, pending.previews.pending!.animated), 'utf8');
    assert.match(pendingSvg, /Pending draft/);
    const approvedSvg = await readFile(join(dir, pending.previews.approved!.animated), 'utf8');
    assert.doesNotMatch(approvedSvg, /Pending draft/);

    const incremental = results.scenarios.find((scenario) => scenario.id === '04-incremental-modification');
    assert.ok(incremental);
    assert.equal(incremental.steps[0]!.after.pendingRevision, 1);
    assert.equal(incremental.steps[1]!.after.approvedRevision, 1);
    assert.equal(incremental.steps[2]!.after.pendingRevision, 2);
    assert.equal(incremental.steps[3]!.after.approvedRevision, 2);

    const findingCodes = (id: string) => new Set(results.scenarios.find((scenario) => scenario.id === id)!.findings.map((finding) => finding.code));
    assert.ok(findingCodes('07-invalid-geometry-paths').has('component.invalid_bounds'));
    assert.ok(findingCodes('07-invalid-geometry-paths').has('component.invalid_path'));
    assert.ok(findingCodes('08-stale-revisions-duplicates').has('revision.stale'));
    assert.ok(findingCodes('08-stale-revisions-duplicates').has('request.replay'));
    assert.ok(findingCodes('08-stale-revisions-duplicates').has('scope.stale'));
    assert.ok(findingCodes('09-stop-blackout-recovery').has('safety.stop'));
    assert.ok(findingCodes('10-session-rollover-continuity').has('generation.stale'));

    const rollover = results.scenarios.find((scenario) => scenario.id === '10-session-rollover-continuity');
    assert.ok(rollover);
    const rolloverStep = rollover.steps.find((step) => step.kind === 'rollover');
    assert.ok(rolloverStep);
    assert.equal(rolloverStep.passed, true);
    assert.match(JSON.stringify(rolloverStep.actual.result), /Unfinished intent retained by the director/);
    await stat(join(dir, 'scenarios', '01-basic-shapes', 'result.json'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('identical inputs produce byte-identical output and scenario state is isolated between runs', async () => {
  const dirA = await tempDir();
  const dirB = await tempDir();
  try {
    const runA = await runPlayground(builtInScenarios(), { outDir: dirA });
    const runB = await runPlayground(builtInScenarios(), { outDir: dirB });
    assert.deepEqual(runA.aggregate, runB.aggregate);
    const files = [
      'results.json',
      'summary.txt',
      'index.html',
      'scenarios/01-basic-shapes/result.json',
      'scenarios/02-animated-solar-system/approved.animated.svg',
      'scenarios/06-pending-approved-isolation/pending.reduced-motion.svg',
    ];
    for (const file of files) {
      assert.equal(await readFile(join(dirA, file), 'utf8'), await readFile(join(dirB, file), 'utf8'), `${file} must be deterministic`);
    }
    const single = builtInScenarios()[0]!;
    const first = executeScenario(single);
    const second = executeScenario(single);
    assert.deepEqual(first.result, second.result);
    assert.equal(first.result.final.approvedRevision, 1);
    assert.equal(second.result.final.approvedRevision, 1);
  } finally {
    await rm(dirA, { recursive: true, force: true });
    await rm(dirB, { recursive: true, force: true });
  }
});

test('validated JSON input runs through the CLI and writes a standalone gallery', async () => {
  const dir = await tempDir();
  try {
    const inputPath = join(dir, 'scenario.json');
    const outDir = join(dir, 'out');
    await writeFile(inputPath, JSON.stringify(customScenario()), 'utf8');
    const loaded = await loadScenarioFile(inputPath);
    assert.equal(loaded.ok, true);
    const result = await execFileAsync(process.execPath, ['scripts/canvas-playground.ts', '--input', inputPath, '--out', outDir]);
    assert.match(result.stdout, /PASSED \(1\/1 passed\)/);
    const aggregate = JSON.parse(await readFile(join(outDir, 'results.json'), 'utf8')) as AggregateResult;
    assert.equal(aggregate.status, 'passed');
    assert.equal(aggregate.scenarioCount, 1);
    assert.equal(aggregate.scenarios[0]!.id, 'custom-json');
    assert.equal(aggregate.scenarios[0]!.final.approvedRevision, 1);
    const gallery = await readFile(join(outDir, 'index.html'), 'utf8');
    assert.match(gallery, /Custom JSON scenario/);
    assert.doesNotMatch(gallery, /<script/i);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('expected rejection passes while unmet expectations fail and exit nonzero', async () => {
  const expectedReject: PlaygroundScenario = {
    schemaVersion: 1,
    id: 'expected-rejection',
    title: 'Expected rejection',
    description: 'A malformed path is expected to be refused with a named finding.',
    initial: { mode: 'explore', authoring: true, aiEnabled: true },
    steps: [
      {
        kind: 'tool',
        tool: 'canvas-patch',
        arguments: {
          baseRevision: 0,
          requestId: 'expected-1',
          ops: [{ op: 'add', element: { id: 'bad', kind: 'path', d: 'H 2000' } }],
        },
        expect: { ok: false, findingCodes: ['component.invalid_bounds'] },
      },
    ],
  };
  const expectedRun = executeScenario(expectedReject);
  assert.equal(expectedRun.result.status, 'passed');
  assert.equal(expectedRun.result.steps[0]!.passed, true);
  assert.ok(expectedRun.result.steps[0]!.actual.findings.some((finding) => finding.code === 'component.invalid_bounds'));

  const unexpectedFailure: PlaygroundScenario = {
    ...expectedReject,
    id: 'unexpected-failure',
    title: 'Unmet expectation',
    steps: [
      {
        kind: 'tool',
        tool: 'canvas-patch',
        arguments: {
          baseRevision: 0,
          requestId: 'unexpected-1',
          ops: [{ op: 'add', element: { id: 'good', kind: 'rect', x: 10, y: 10, w: 20, h: 20 } }],
        },
        expect: { ok: false, findingCodes: ['component.invalid_bounds'] },
      },
    ],
  };
  const failedRun = executeScenario(unexpectedFailure);
  assert.equal(failedRun.result.status, 'failed');
  assert.equal(failedRun.result.steps[0]!.passed, false);
  assert.ok(failedRun.result.steps[0]!.failureReasons.length > 0);

  const dir = await tempDir();
  try {
    const inputPath = join(dir, 'unexpected.json');
    const outDir = join(dir, 'out');
    await writeFile(inputPath, JSON.stringify(unexpectedFailure), 'utf8');
    await assert.rejects(
      execFileAsync(process.execPath, ['scripts/canvas-playground.ts', '--input', inputPath, '--out', outDir]),
      (error: unknown) => {
        const failure = error as { code?: number; stderr?: string };
        assert.notEqual(failure.code, 0);
        assert.match(String(failure.stderr), /FAIL unexpected-failure/);
        return true;
      },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('scenario validation refuses executable or unknown content and malformed CLI input exits nonzero', async () => {
  const base = customScenario();
  assert.equal(validateScenario(base).ok, true);
  assert.equal(validateScenario({ ...base, extra: 'not allowed' }).ok, false);
  assert.equal(validateScenario({ ...base, steps: [{ kind: 'eval', code: 'process.exit(1)' }] }).ok, false);
  assert.equal(validateScenario({ ...base, steps: [{ kind: 'tool', tool: 'read_show_state', arguments: { fn: () => 1 } }] }).ok, false);
  assert.equal(validateScenario({ ...base, steps: [{ kind: 'tool', tool: 'not-a-tool', arguments: {} }] }).ok, false);
  assert.equal(validateScenario({ ...base, steps: [{ kind: 'stage', command: { type: 'unknown' } }] }).ok, false);

  const dir = await tempDir();
  try {
    const badPath = join(dir, 'bad.json');
    await writeFile(badPath, '{"schemaVersion":1,"id":"bad"}', 'utf8');
    const loaded = await loadScenarioFile(badPath);
    assert.equal(loaded.ok, false);
    await assert.rejects(
      execFileAsync(process.execPath, ['scripts/canvas-playground.ts', '--input', badPath, '--out', join(dir, 'out')]),
      (error: unknown) => {
        const failure = error as { code?: number; stderr?: string };
        assert.notEqual(failure.code, 0);
        assert.match(String(failure.stderr), /scenario input refused/);
        return true;
      },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
