// Offline side-by-side comparison harness for the authentic Effects Lab (mission 023).
//
// Renders the pinned original Eli Effects Lab source and the StageMind integrated
// renderer side by side at identical resolution, governing field and quality, then
// captures screenshots and motion evidence at equivalent transition stages. This is
// the mandatory visual-verification harness: passing `npm run check` does not
// establish visual parity; Mark's eye against this harness does.
//
// Requirements (not satisfied in every execution environment):
//   PLAYWRIGHT_MODULE       — path to an installed playwright/index.mjs
//   CHROMIUM_EXECUTABLE_PATH — (optional) path to a Chromium/Chrome binary
//   STAGE_EFFECTS_SOURCE     — (optional) path to the pinned stage-effects.html
//                              (defaults to .stagemind/effects-lab/stage-effects.html)
//
// Run:
//   PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs \
//   CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium \
//   node scripts/effects-lab-comparison-check.ts
//
// Evidence is written to .stagemind/effects-lab/screenshots and
// .stagemind/effects-lab/comparison-evidence.json. The harness never calls a
// provider and never touches the network beyond 127.0.0.1.

import { createServer } from 'node:http';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { launchChromium } from './browser-check-helpers.ts';

const EVIDENCE_DIR = resolve('.stagemind/effects-lab');
const SHOT_DIR = join(EVIDENCE_DIR, 'screenshots');
const SOURCE_PATH = process.env.STAGE_EFFECTS_SOURCE
  ? resolve(process.env.STAGE_EFFECTS_SOURCE)
  : join(EVIDENCE_DIR, 'stage-effects.html');

// The fields and transition stages the harness samples. Each entry drives both
// renderers to the same governing field at the same quality, so the pixels are
// directly comparable.
const FIELDS = ['stars', 'blackhole', 'em', 'cymatics', 'mycelium', 'membrane', 'microbes', 'glyph', 'fractal', 'aurora'] as const;
const TRANSITION_STAGES = [0, 0.25, 0.5, 0.75, 1];

function integratedPageHtml(origin: string) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;background:#000}.stage{width:1280px;height:720px;position:relative}
    .ws-living-frame{position:absolute;inset:0}.ws-living-frame canvas{position:absolute;inset:0;width:100%;height:100%}
    .ws-living-header,.ws-living-caption{display:none}
  </style></head><body><div class="stage" id="stage"></div>
  <script type="module">
    import { mountLivingLabBlock } from '${origin}/living-lab.js';
    const stage = document.getElementById('stage');
    const world = new URLSearchParams(location.search).get('world') || 'stars';
    const quality = new URLSearchParams(location.search).get('quality') || 'auto';
    const block = { id: 'cmp', kind: 'living-scene', region: 'main', props: {
      sceneId: 'lab-fields', world, density: 100, atmo: 75, speed: 1, frequency: 180,
      continuity: true, quality,
      transition: { style: 'living-morph', durationMs: 1800 },
    }};
    const inst = mountLivingLabBlock(document, block, {});
    stage.appendChild(inst.element);
    window.__lab = inst;
    window.__step = (n = 1) => { for (let i = 0; i < n; i++) inst.step(0.016); };
  </script></body></html>`;
}

async function main() {
  let sourceExists = false;
  try {
    sourceExists = (await stat(SOURCE_PATH)).isFile();
  } catch {
    sourceExists = false;
  }
  if (!sourceExists) {
    // The original source is not vendored (the upstream repository declares no
    // licence file). Point STAGE_EFFECTS_SOURCE at a locally pinned copy.
    throw new Error(`Pinned original source not found at ${SOURCE_PATH}. Set STAGE_EFFECTS_SOURCE.`);
  }

  await mkdir(SHOT_DIR, { recursive: true });
  const originalHtml = await readFile(SOURCE_PATH);
  const livingLabJs = await readFile(resolve('client/living-lab.js'));

  let origin = '';
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname === '/original') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': originalHtml.length });
      res.end(originalHtml);
      return;
    }
    if (url.pathname === '/integrated') {
      const html = Buffer.from(integratedPageHtml(origin), 'utf8');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': html.length });
      res.end(html);
      return;
    }
    if (url.pathname === '/living-lab.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'content-length': livingLabJs.length });
      res.end(livingLabJs);
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  origin = `http://127.0.0.1:${port}`;

  const { browser } = await launchChromium();
  const evidence: Record<string, unknown> = { origin, fields: {}, screenshots: [] };
  try {
    const originalPage = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    const integratedPage = await browser.newPage({ viewport: { width: 1280, height: 720 } });

    for (const field of FIELDS) {
      await originalPage.goto(`${origin}/original`, { waitUntil: 'networkidle' });
      await originalPage.selectOption('#world', field);
      await originalPage.evaluate(() => {
        const el = document.getElementById('auto');
        if (el) (el as HTMLInputElement).checked = false;
      });
      await originalPage.waitForTimeout(400);

      await integratedPage.goto(`${origin}/integrated?world=${encodeURIComponent(field)}&quality=auto`, { waitUntil: 'networkidle' });
      await integratedPage.waitForTimeout(400);

      for (const stage of TRANSITION_STAGES) {
        await originalPage.evaluate((p) => {
          const scrub = document.getElementById('scrub') as HTMLInputElement | null;
          if (scrub) {
            scrub.value = String(p * 100);
            scrub.dispatchEvent(new Event('input', { bubbles: true }));
          }
        }, stage);
        await integratedPage.evaluate((p) => {
          const inst = (window as unknown as { __lab: { update?: (b: unknown) => void } }).__lab;
          inst.update?.({ props: { world: 'orbit' } });
          const steps = Math.max(0, Math.round(p * 110));
          (window as unknown as { __step: (n: number) => void }).__step(steps);
        }, stage);

        const oShot = join(SHOT_DIR, `${field}-${stage}-original.png`);
        const iShot = join(SHOT_DIR, `${field}-${stage}-integrated.png`);
        await originalPage.screenshot({ path: oShot });
        await integratedPage.screenshot({ path: iShot });
        (evidence.screenshots as unknown[]).push({ field, stage, original: oShot, integrated: iShot });
      }
      (evidence.fields as Record<string, unknown>)[field] = { captured: true };
    }

    await writeFile(join(EVIDENCE_DIR, 'comparison-evidence.json'), JSON.stringify(evidence, null, 2));
    console.log(`Comparison evidence written to ${EVIDENCE_DIR}`);
  } finally {
    await browser.close();
    await new Promise<void>((r) => server.close(() => r()));
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
