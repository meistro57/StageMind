// OWED REGRESSION TEST (Kepler, 2026-12-06) — a pre-existing releases/<sha>/ directory
// containing a WRONG tree must not be reused.
//
// The defect: activate() did `renameSync(staging, finalDir)`; when finalDir already
// existed, rename threw ENOTEMPTY, the catch tested only `existsSync(finalDir/package.json)`
// and REUSED the pre-existing directory. Result: ok:true, "Activated <v>", the tested
// staging copy abandoned, and the corrupt directory served.
//
// The assertion is on TREE CONTENTS, not on ok/version: both the correct and the broken
// code report ok:true and the same version string, because waitForHealth only compares
// body.version (updater.ts:205). Only a marker file present in the tested copy and absent
// from the corrupt directory can tell them apart.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { activate } from '../server/updater.ts';

const MARKER = 'marker-from-tested-staging.txt';
const CORRUPT_MARKER = 'marker-from-corrupt-dir.txt';

test('activate() REPLACES a pre-existing wrong releases/<sha>/ instead of reusing it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sm-activate-corrupt-'));
  const commit = 'abc123de';
  try {
    mkdirSync(join(root, 'releases'), { recursive: true });

    // 1. A pre-existing release dir under the candidate's commit name, with the RIGHT
    //    package.json (so the old catch's existence test passes) and the WRONG tree.
    const finalDir = join(root, 'releases', commit);
    mkdirSync(finalDir, { recursive: true });
    writeFileSync(join(finalDir, 'package.json'), JSON.stringify({ name: 'stagemind', version: '1.2.3' }));
    writeFileSync(join(finalDir, CORRUPT_MARKER), 'I am a half-installed tree\n');

    // 2. The freshly tested staging copy, which is what SHOULD end up being served.
    const staging = join(root, 'releases', '.staging-abc123de');
    mkdirSync(staging, { recursive: true });
    writeFileSync(join(staging, 'package.json'), JSON.stringify({ name: 'stagemind', version: '1.2.3' }));
    writeFileSync(join(staging, MARKER), 'this is the copy that was tested\n');

    // 3. A health server that always reports healthy for the expected version. Phase
    //    'done' and the version string are all the gate reads.
    const { createServer } = await import('node:http');
    const srv = createServer((_q, s) => {
      s.writeHead(200, { 'content-type': 'application/json' });
      s.end(JSON.stringify({ version: '1.2.3', updatePhase: 'done' }));
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    const port = (srv.address() as { port: number }).port;

    try {
      const result = await activate({
        root,
        candidate: { dir: staging, commit, version: '1.2.3' } as never,
        previousCommit: '',
        restart: { cmd: process.execPath, args: ['-e', 'process.exit(0)'] },
        healthUrl: `http://127.0.0.1:${port}/healthz`,
        healthTimeoutMs: 2000,
      });

      // The run may or may not report ok:true depending on restart wiring; the POINT is
      // which tree ends up at the commit path.
      assert.equal(existsSync(join(finalDir, MARKER)), true,
        `the TESTED staging copy was not placed at releases/<sha>/ (ok=${result.ok}: ${result.message})`);
      assert.equal(existsSync(join(finalDir, CORRUPT_MARKER)), false,
        'the pre-existing corrupt directory was REUSED — the defect is back');
      // And the tested copy should no longer be sitting in staging.
      assert.equal(existsSync(staging), false, 'the tested staging copy was left abandoned');
    } finally {
      srv.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
