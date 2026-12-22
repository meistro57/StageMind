// Offline browser regression for the pocket remote; uses the real fixture server.
// PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium node scripts/remote-browser-check.ts
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureManifest, launchChromium, startDirectorFixture } from './browser-check-helpers.ts';

const app = await startDirectorFixture({ withProduction: true });
const { browser } = await launchChromium();
try {
  const manifest = fixtureManifest();
  manifest.title = 'StageMind Training Academy';
  manifest.remoteLayout.buttons = [
    { label: 'Start', action: { verb: 'goto', sceneId: 'opening' }, order: 0 },
    { label: 'AI handoff', action: { verb: 'goto', sceneId: 'problem' }, order: 1 },
    { label: 'Previous', action: { verb: 'previous' }, order: 2 },
    { label: 'Next', action: { verb: 'next' }, order: 3 },
    { label: 'Next chapter', action: { verb: 'next' }, order: 4 },
  ] as typeof manifest.remoteLayout.buttons;
  await writeFile(join(app.productionsDir, 'alpha', 'production.json'), JSON.stringify(manifest));
  assert.ok((await app.runtime.activate('alpha')).ok);

  for (const [width, height] of [[320, 568], [390, 700], [430, 932], [844, 390], [1024, 768]]) {
    const page = await browser.newPage({ viewport: { width, height }, isMobile: true, hasTouch: true });
    const errors: string[] = [];
    page.on('pageerror', (error: Error) => errors.push(error.message));
    await page.goto(app.base + '/remote');
    await page.waitForSelector('#production-pad button');
    assert.equal(await page.locator('#gate').isVisible(), false);
    assert.deepEqual(await page.locator('#production-pad button').allTextContents(), ['Start', 'AI handoff', 'Next chapter']);
    assert.equal(await page.getByRole('button', { name: 'Next', exact: true }).count(), 1);
    assert.equal(await page.getByRole('button', { name: 'Previous', exact: true }).count(), 1);
    const layout = await page.evaluate(() => {
      const sections = [...document.querySelectorAll<HTMLElement>('.navigation-pad, .control-section, .device-actions')].filter(el => !el.hidden);
      const rects = sections.map(el => el.getBoundingClientRect());
      const stop = document.querySelector<HTMLElement>('[data-stop]')!.getBoundingClientRect();
      return {
        noOverflow: document.documentElement.scrollWidth <= innerWidth,
        noOverlap: rects.every((r, i) => !i || r.top >= rects[i - 1].bottom),
        stopVisible: stop.top >= 0 && stop.bottom <= innerHeight,
        minTargets: [...document.querySelectorAll<HTMLElement>('.key')].every(el => el.getBoundingClientRect().height >= 56),
      };
    });
    assert.deepEqual(layout, { noOverflow: true, noOverlap: true, stopVisible: true, minTargets: true }, `${width}x${height}`);

    await page.getByRole('button', { name: 'Start', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('#slide-info')?.textContent === '1 / 2');
    assert.ok(await page.getByRole('button', { name: 'Previous', exact: true }).isDisabled());
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('#slide-info')?.textContent === '2 / 2');
    assert.ok(await page.getByRole('button', { name: 'Next', exact: true }).isDisabled());
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const stop = page.getByRole('button', { name: 'STOP', exact: true });
    assert.ok(await stop.isVisible());
    await stop.click();
    await page.waitForSelector('#badge-stopped:not([hidden])');
    assert.ok(await page.getByRole('button', { name: 'AI handoff', exact: true }).isDisabled());
    await stop.click();
    await page.waitForSelector('#badge-stopped', { state: 'hidden' });
    assert.deepEqual(errors, []);
    await page.close();
    console.log(`PASS ${width}×${height}: layout, navigation, dynamic cues and STOP`);
  }
} finally {
  await browser.close();
  await app.close();
}
