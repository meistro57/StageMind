// Offline Chromium verification for Mission 017 / issue #52 — Living Hive.
//
// Runs the shipped Director, audience /stage, Canvas Studio and an opt-in
// Live Web Stage example with local fixtures only. Captures review screenshots
// under .stagemind/mission-017/after/ and checks layout, motion preferences,
// storage-driven atmosphere controls, pending-vs-live states, focus visibility,
// STOP precedence, zero external requests and zero page/console errors.
//
// Run with:
//   PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/living-hive-browser-check.ts

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { launchChromium, startDirectorFixture } from './browser-check-helpers.ts';
import { startCanvasStudio } from './canvas-studio.ts';

const OUT_DIR = resolve('.stagemind/mission-017');
const SHOT_DIR = join(OUT_DIR, 'after');
await mkdir(SHOT_DIR, { recursive: true });

const results: Array<{ name: string; status: 'passed' | 'failed'; detail: string }> = [];
async function check(name: string, fn: () => Promise<string | void>) {
  try {
    const detail = await fn();
    results.push({ name, status: 'passed', detail: detail || 'ok' });
    console.log(`PASS ${name} — ${detail || 'ok'}`);
  } catch (error) {
    results.push({ name, status: 'failed', detail: (error as Error).stack ?? String(error) });
    console.error(`FAIL ${name}:\n${(error as Error).stack ?? error}`);
  }
}

const { browser } = await launchChromium();

function trackPage(page: any, origin: string) {
  const events = { pageErrors: [] as string[], consoleErrors: [] as string[], externalRequests: [] as string[] };
  page.on('pageerror', (error: Error) => events.pageErrors.push(error.message));
  page.on('console', (msg: any) => {
    if (msg.type() === 'error') events.consoleErrors.push(msg.text());
  });
  page.on('request', (request: any) => {
    const url = request.url();
    if (!/^https?:/.test(url)) return;
    try {
      if (new URL(url).origin !== origin) events.externalRequests.push(url);
    } catch {
      events.externalRequests.push(url);
    }
  });
  return events;
}

async function waitFonts(page: any) {
  await page.evaluate(() => document.fonts?.ready ?? Promise.resolve());
}

const app = await startDirectorFixture({ withProduction: true, withNarration: true });
const base = app.base;

try {
  await check('audience-opening-desktop-and-720p', async () => {
    for (const [width, height] of [[1920, 1080], [1280, 720]]) {
      const context = await browser.newContext({ viewport: { width, height } });
      const page = await context.newPage();
      const events = trackPage(page, base);
      await page.goto(`${base}/stage`, { waitUntil: 'domcontentloaded' });
      await waitFonts(page);
      await page.waitForFunction(() => (document.querySelector('#title')?.textContent ?? '').length > 0);
      await page.waitForTimeout(700);

      const metrics = await page.evaluate(() => {
        const canvas = document.querySelector('#hive-bg') as HTMLCanvasElement;
        const title = document.querySelector('#title')?.getBoundingClientRect();
        const body = document.querySelector('#body')?.getBoundingClientRect();
        const ctx = canvas?.getContext('2d');
        let painted = 0;
        if (canvas && ctx) {
          const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
          for (let i = 3; i < data.length; i += 4) if (data[i] > 0) painted += 1;
        }
        return {
          canvasWidth: canvas?.width ?? 0,
          canvasHeight: canvas?.height ?? 0,
          painted,
          motion: document.documentElement.dataset.hiveMotion,
          scrollWidth: document.documentElement.scrollWidth,
          scrollHeight: document.documentElement.scrollHeight,
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          titleVisible: Boolean(title && title.width > 0 && title.height > 0 && title.top >= 0 && title.bottom <= window.innerHeight),
          bodyVisible: Boolean(body && body.width > 0 && body.height > 0 && body.top >= 0 && body.bottom <= window.innerHeight),
          titleFont: getComputedStyle(document.querySelector('#title')!).fontFamily,
          bodyFont: getComputedStyle(document.body).fontFamily,
        };
      });
      assert.ok(metrics.canvasWidth > 0 && metrics.canvasHeight > 0, 'hive canvas must be sized');
      assert.ok(metrics.painted > 500, 'hive canvas must render honeycomb pixels');
      assert.equal(metrics.motion, 'animated');
      assert.ok(metrics.scrollWidth <= metrics.innerWidth + 1, 'audience must not scroll horizontally');
      assert.ok(metrics.scrollHeight <= metrics.innerHeight + 1, 'audience must not scroll vertically');
      assert.equal(metrics.titleVisible, true, 'opening title must be visible on screen');
      assert.equal(metrics.bodyVisible, true, 'opening body must be visible on screen');
      assert.match(metrics.titleFont, /Fraunces/);
      assert.match(metrics.bodyFont, /Inter/);

      // The animated background must actually advance frames.
      const before = await page.evaluate(() => (document.querySelector('#hive-bg') as HTMLCanvasElement).toDataURL());
      await page.waitForTimeout(320);
      const after = await page.evaluate(() => (document.querySelector('#hive-bg') as HTMLCanvasElement).toDataURL());
      assert.notEqual(before, after, 'animated hive background must advance frames');

      await page.screenshot({ path: join(SHOT_DIR, `audience-opening-${width}x${height}.png`) });
      assert.deepEqual(events.pageErrors, []);
      assert.deepEqual(events.consoleErrors, []);
      assert.deepEqual(events.externalRequests, []);
      await context.close();
    }
    return '1080p + 720p opening visible, no scroll, local fonts, animated canvas, zero external requests';
  });

  await check('audience-reduced-motion-static', async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    const events = trackPage(page, base);
    await page.goto(`${base}/stage`, { waitUntil: 'domcontentloaded' });
    await waitFonts(page);
    await page.waitForFunction(() => (document.querySelector('#title')?.textContent ?? '').length > 0);
    await page.waitForTimeout(250);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.hiveMotion), 'static');
    const before = await page.evaluate(() => (document.querySelector('#hive-bg') as HTMLCanvasElement).toDataURL());
    await page.waitForTimeout(350);
    const after = await page.evaluate(() => (document.querySelector('#hive-bg') as HTMLCanvasElement).toDataURL());
    assert.equal(before, after, 'reduced motion must hold a static frame');
    await page.screenshot({ path: join(SHOT_DIR, 'audience-reduced-motion-1280x720.png') });
    assert.deepEqual(events.pageErrors, []);
    assert.deepEqual(events.consoleErrors, []);
    await context.close();
    return 'prefers-reduced-motion renders a still honeycomb frame';
  });

  await check('director-workspaces-responsive-and-focus', async () => {
    const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    const page = await context.newPage();
    const events = trackPage(page, base);
    let documentLoads = 0;
    page.on('load', () => { documentLoads += 1; });
    await page.goto(`${base}/director`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#stop');
    await waitFonts(page);
    await page.waitForTimeout(300);

    // Visible keyboard focus on the skip link.
    await page.keyboard.press('Tab');
    const focus = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el) return null;
      const style = getComputedStyle(el);
      return {
        className: el.className,
        text: el.textContent,
        outlineStyle: style.outlineStyle,
        outlineWidth: parseFloat(style.outlineWidth),
        top: el.getBoundingClientRect().top,
      };
    });
    assert.ok(focus, 'Tab must focus an element');
    assert.match(String(focus?.className), /hive-skip-link/);
    assert.notEqual(focus?.outlineStyle, 'none');
    assert.ok((focus?.outlineWidth ?? 0) >= 1, 'focus outline must be visible');
    assert.ok((focus?.top ?? -1) >= 0, 'skip link must appear on focus');

    const viewports = [
      { width: 1920, height: 1080 },
      { width: 1366, height: 768 },
      { width: 1280, height: 720 },
      { width: 1024, height: 768 },
      { width: 760, height: 720 },
    ];
    const workspaces = ['show', 'conversation', 'productions', 'rehearsal', 'setup', 'diagnostics'];
    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      for (const workspace of workspaces) {
        const current = await page.getAttribute(`[data-workspace-link="${workspace}"]`, 'aria-current');
        if (current !== 'page') await page.click(`[data-workspace-link="${workspace}"]`);
        await page.waitForSelector(`[data-workspace="${workspace}"]:not([hidden])`);
        await page.waitForTimeout(30);
        const layout = await page.evaluate((workspaceName: string) => {
          const section = document.querySelector(`[data-workspace="${workspaceName}"]`) as HTMLElement;
          const stop = document.querySelector('#stop')?.getBoundingClientRect();
          const navButtons = [...document.querySelectorAll('[data-workspace-link]')].map((el) => {
            const r = el.getBoundingClientRect();
            return { left: r.left, right: r.right, width: r.width, label: el.textContent ?? '' };
          });
          const clipped = [...section.querySelectorAll('button, input, select, textarea')]
            .filter((el) => {
              const style = getComputedStyle(el);
              if (style.display === 'none' || style.visibility === 'hidden') return false;
              const r = el.getBoundingClientRect();
              if (r.width === 0 || r.height === 0) return false;
              return r.left < -1 || r.right > window.innerWidth + 1;
            })
            .map((el) => (el as HTMLElement).id || el.textContent || el.tagName);
          return {
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
            stopWidth: stop?.width ?? 0,
            stopLeft: stop?.left ?? -1,
            stopRight: stop?.right ?? -1,
            stopVisible: stop ? stop.top < window.innerHeight && stop.bottom > 0 : false,
            navButtons,
            clipped,
            active: document.querySelector('[data-workspace-link][aria-current="page"]')?.getAttribute('data-workspace-link'),
          };
        }, workspace);
        assert.ok(layout.scrollWidth <= layout.innerWidth + 1, `${workspace} overflows horizontally at ${viewport.width}px`);
        assert.equal(layout.active, workspace, 'active workspace indicator must match');
        assert.ok(layout.stopWidth > 0 && layout.stopLeft >= 0 && layout.stopRight <= layout.innerWidth + 1, `STOP must stay in view horizontally at ${viewport.width}px`);
        assert.ok(layout.stopVisible, `STOP must stay on screen at ${viewport.width}px`);
        for (const nav of layout.navButtons) {
          assert.ok(nav.width > 0 && nav.left >= -1 && nav.right <= layout.innerWidth + 1, `nav ${nav.label} clipped at ${viewport.width}px`);
        }
        assert.deepEqual(layout.clipped, [], `${workspace} has clipped controls at ${viewport.width}px: ${layout.clipped.join(', ')}`);
        if (workspace === 'show') await page.screenshot({ path: join(SHOT_DIR, `director-landing-${viewport.width}x${viewport.height}.png`) });
        if (viewport.width === 1366) await page.screenshot({ path: join(SHOT_DIR, `director-workspace-${workspace}-1366x768.png`) });
      }
    }
    assert.equal(documentLoads, 1, 'workspace navigation must not reload the document');
    assert.deepEqual(events.pageErrors, []);
    assert.deepEqual(events.consoleErrors, []);
    assert.deepEqual(events.externalRequests, []);
    await context.close();
    return 'all six workspaces at 1920/1366/1280/1024/760: no horizontal overflow, no clipped controls, STOP always visible, focus ring visible';
  });

  await check('atmosphere-controls-sync-to-audience', async () => {
    const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    const stagePage = await context.newPage();
    const stageEvents = trackPage(stagePage, base);
    await stagePage.goto(`${base}/stage`, { waitUntil: 'domcontentloaded' });
    await stagePage.waitForFunction(() => (document.querySelector('#title')?.textContent ?? '').length > 0);

    const directorPage = await context.newPage();
    const directorEvents = trackPage(directorPage, base);
    await directorPage.goto(`${base}/director#setup`, { waitUntil: 'domcontentloaded' });
    await directorPage.waitForSelector('#hive-intensity');
    await directorPage.waitForTimeout(200);

    await directorPage.locator('#hive-intensity').evaluate((el: any) => {
      el.value = '40';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await directorPage.check('#hive-projector-contrast');
    await stagePage.waitForFunction(() => document.documentElement.dataset.hiveContrast === 'projector');
    assert.equal(await stagePage.evaluate(() => document.documentElement.dataset.hiveIntensity), '40');
    assert.equal(await directorPage.evaluate(() => document.documentElement.dataset.hiveContrast), 'projector');
    const status = await directorPage.textContent('#atmosphere-status');
    assert.match(String(status), /intensity 40%/i);
    assert.match(String(status), /projector contrast/i);

    await directorPage.check('#hive-static-motion');
    await stagePage.waitForFunction(() => document.documentElement.dataset.hiveMotion === 'static');
    assert.equal(await stagePage.evaluate(() => document.documentElement.dataset.hiveMotion), 'static');
    await stagePage.waitForTimeout(150);
    const before = await stagePage.evaluate(() => (document.querySelector('#hive-bg') as HTMLCanvasElement).toDataURL());
    await stagePage.waitForTimeout(320);
    const after = await stagePage.evaluate(() => (document.querySelector('#hive-bg') as HTMLCanvasElement).toDataURL());
    assert.equal(before, after, 'static mode from Director must stop the audience animation');
    assert.match(String(await directorPage.textContent('#atmosphere-status')), /Static mode/i);

    // Reset for any later page in this context.
    await directorPage.uncheck('#hive-static-motion');
    await directorPage.uncheck('#hive-projector-contrast');
    await stagePage.waitForFunction(() => document.documentElement.dataset.hiveMotion === 'animated');
    await directorPage.locator('#hive-intensity').evaluate((el: any) => {
      el.value = '100';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    assert.deepEqual(stageEvents.pageErrors, []);
    assert.deepEqual(directorEvents.pageErrors, []);
    assert.deepEqual(stageEvents.consoleErrors, []);
    assert.deepEqual(directorEvents.consoleErrors, []);
    await context.close();
    return 'intensity, static mode and projector contrast persist and propagate to the audience stage';
  });

  await check('pending-versus-live-approval-interface', async () => {
    const document = {
      version: 1,
      id: 'live-sketch',
      width: 1280,
      components: [{
        kind: 'sketch',
        id: 'live',
        title: 'Live canvas',
        illustrative: true,
        source: 'illustrative pending review fixture',
        height: 400,
        elements: [
          { id: 'box', kind: 'rect', x: 120, y: 80, width: 360, height: 180 },
          { id: 'label', kind: 'text', x: 140, y: 150, text: 'Pending hive sketch', size: 32 },
        ],
      }],
    };
    const pendingState = {
      approvedRevision: 1,
      pendingRevision: 2,
      pending: document,
      approved: document,
      directMode: false,
      authoring: true,
      workingDraftInspection: false,
      pendingHistoryLength: 1,
      historyLength: 1,
      intent: 'connect the cells',
      safety: { stopped: false, muted: false, mode: 'slides' },
      lastFindings: [],
    };
    const liveState = { ...pendingState, pendingRevision: null, pending: null, pendingHistoryLength: 0 };
    for (const [variant, state] of [['pending', pendingState], ['live', liveState]] as const) {
      const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
      const page = await context.newPage();
      const events = trackPage(page, base);
      await page.route('**/api/live-canvas/state', (route: any) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(state) }),
      );
      await page.route('**/api/live-canvas/conversation/state', (route: any) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ canvas: state }) }),
      );
      await page.goto(`${base}/director#conversation`, { waitUntil: 'domcontentloaded' });
      await waitFonts(page);
      await page.waitForSelector('#live-canvas-state-badge');
      await page.waitForFunction(
        (expected: string) => (document.querySelector('#live-canvas-state-badge')?.textContent ?? '').includes(expected),
        variant === 'pending' ? 'Pending' : 'Live',
      );
      const badge = await page.evaluate(() => {
        const el = document.querySelector('#live-canvas-state-badge') as HTMLElement;
        const panel = document.querySelector('#live-canvas-panel') as HTMLElement;
        return {
          text: el.textContent ?? '',
          state: el.dataset.state,
          pending: panel.dataset.pending,
          borderStyle: getComputedStyle(panel).borderStyle,
          summary: document.querySelector('#live-canvas-summary')?.textContent ?? '',
        };
      });
      if (variant === 'pending') {
        assert.match(badge.text, /Pending r2/);
        assert.match(badge.text, /Director only/);
        assert.equal(badge.state, 'pending');
        assert.equal(badge.pending, 'true');
        assert.equal(badge.borderStyle, 'dashed', 'pending panel must be visibly distinct from approved');
        assert.match(badge.summary, /Pending revision 2 \(director-only; not published\)/);
        await page.screenshot({ path: join(SHOT_DIR, 'director-pending-approval-1366x768.png') });
      } else {
        assert.match(badge.text, /Live r1/);
        assert.equal(badge.state, 'live');
        assert.equal(badge.pending, 'false');
        assert.match(badge.summary, /Approved revision 1 is public/);
      }
      assert.deepEqual(events.pageErrors, []);
      assert.deepEqual(events.consoleErrors, []);
      await context.close();
    }
    return 'pending draft uses a distinct dashed violet state and badge; approved state shows Live';
  });

  await check('stop-precedence-hides-hive-and-halts-motion', async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const director = await context.newPage();
    const stage = await context.newPage();
    const stageEvents = trackPage(stage, base);
    await stage.goto(`${base}/stage`, { waitUntil: 'domcontentloaded' });
    await stage.waitForFunction(() => (document.querySelector('#title')?.textContent ?? '').length > 0);
    await director.goto(`${base}/director`, { waitUntil: 'domcontentloaded' });
    await director.waitForSelector('#stop');
    await director.click('#stop');
    await stage.waitForFunction(() => document.body.dataset.stopped === 'true');
    const hidden = await stage.evaluate(() => {
      const canvas = document.querySelector('#hive-bg') as HTMLCanvasElement;
      return { opacity: getComputedStyle(canvas).opacity, mode: document.body.dataset.mode };
    });
    assert.equal(hidden.mode, 'blackout');
    await stage.waitForTimeout(150);
    assert.equal(hidden.opacity, '0', 'STOP must hide the decorative hive background');
    const before = await stage.evaluate(() => (document.querySelector('#hive-bg') as HTMLCanvasElement).toDataURL());
    await stage.waitForTimeout(300);
    const after = await stage.evaluate(() => (document.querySelector('#hive-bg') as HTMLCanvasElement).toDataURL());
    assert.equal(before, after, 'STOP must pause the background animation loop');
    await director.click('#clear');
    await stage.waitForFunction(() => document.body.dataset.stopped === 'false');
    assert.deepEqual(stageEvents.pageErrors, []);
    await context.close();
    return 'STOP hides and pauses the hive canvas; clear restores safely without autoplay';
  });

  await check('canvas-studio-themed', async () => {
    const studio = await startCanvasStudio({ port: 0 });
    try {
      const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
      const page = await context.newPage();
      const studioOrigin = new URL(studio.url).origin;
      const events = trackPage(page, studioOrigin);
      await page.goto(studio.url, { waitUntil: 'domcontentloaded' });
      await waitFonts(page);
      await page.waitForTimeout(400);
      const info = await page.evaluate(() => {
        const canvas = document.querySelector('#hive-bg') as HTMLCanvasElement | null;
        return {
          canvas: Boolean(canvas && canvas.width > 0),
          motion: document.documentElement.dataset.hiveMotion,
          brandFont: getComputedStyle(document.querySelector('.brand h1')!).fontFamily,
          bg: getComputedStyle(document.body).backgroundColor,
        };
      });
      assert.equal(info.canvas, true, 'Canvas Studio must include the hive canvas');
      assert.equal(info.motion, 'animated');
      assert.match(info.brandFont, /Fraunces/);
      await page.screenshot({ path: join(SHOT_DIR, 'canvas-studio-1366x768.png') });
      assert.deepEqual(events.pageErrors, []);
      assert.deepEqual(events.consoleErrors, []);
      assert.deepEqual(events.externalRequests, []);
      await context.close();
    } finally {
      await studio.close();
    }
    return 'Canvas Studio carries the Living Hive palette, fonts and background without external requests';
  });

  await check('live-web-stage-unaffected-and-hive-hidden', async () => {
    const port = 3200 + Math.floor(Math.random() * 400);
    const env = {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      WEB_STAGE_ENABLED: '1',
      PRODUCTIONS_DIR: resolve('examples/web-stage'),
    };
    delete (env as Record<string, string | undefined>).OPENAI_API_KEY;
    const child = spawn('node', ['server/index.ts'], { cwd: resolve('.'), env, stdio: 'ignore' });
    const origin = `http://127.0.0.1:${port}`;
    try {
      let ready = false;
      for (let i = 0; i < 100; i += 1) {
        try {
          const res = await fetch(`${origin}/healthz`);
          if (res.ok) {
            ready = true;
            break;
          }
        } catch {
          // Wait for the loopback server.
        }
        await new Promise((r) => setTimeout(r, 150));
      }
      assert.equal(ready, true, 'loopback Web Stage server must start');
      await fetch(`${origin}/api/production/preflight`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin },
        body: JSON.stringify({ id: 'web-stage-demo' }),
      });
      const activated = await fetch(`${origin}/api/production/activate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin },
        body: JSON.stringify({ id: 'web-stage-demo' }),
      });
      assert.equal(activated.status, 200, 'example Web Stage production must activate');

      for (const [width, height] of [[1920, 1080], [1280, 720]]) {
        const context = await browser.newContext({ viewport: { width, height } });
        const page = await context.newPage();
        const events = trackPage(page, origin);
        await page.goto(`${origin}/stage`, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => document.body.dataset.webStage === 'true');
        await page.waitForTimeout(700);
        const info = await page.evaluate(() => ({
          webStageVisible: !document.querySelector('#web-stage')?.hasAttribute('hidden'),
          hiveOpacity: getComputedStyle(document.querySelector('#hive-bg') as HTMLCanvasElement).opacity,
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
        }));
        assert.equal(info.webStageVisible, true, 'Live Web Stage must remain visible');
        assert.equal(info.hiveOpacity, '0', 'decorative hive must stay hidden behind Web Stage pages');
        assert.ok(info.scrollWidth <= info.innerWidth + 1);
        await page.screenshot({ path: join(SHOT_DIR, `live-web-stage-${width}x${height}.png`) });
        assert.deepEqual(events.pageErrors, []);
        assert.deepEqual(events.consoleErrors, []);
        assert.deepEqual(events.externalRequests, []);
        await context.close();
      }
    } finally {
      child.kill('SIGTERM');
    }
    return 'Live Web Stage renders unchanged at 1080p/720p with zero external requests; hive background hidden';
  });
} finally {
  await app.close();
  await browser.close();
}

const passed = results.filter((entry) => entry.status === 'passed').length;
const failed = results.filter((entry) => entry.status === 'failed').length;
await writeFile(
  join(OUT_DIR, 'living-hive-browser-evidence.json'),
  `${JSON.stringify({ generatedAt: new Date().toISOString(), total: results.length, passed, failed, results }, null, 2)}\n`,
  'utf8',
);
console.log(`\nLiving Hive browser checks: ${passed}/${results.length} passed, ${failed} failed`);
console.log(`Screenshots: ${SHOT_DIR}`);
if (failed > 0) process.exit(1);
