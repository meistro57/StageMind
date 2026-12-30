// Chromium/Playwright deterministic regression suite for Mission 031.1 —
// Studio Playback Lifecycle Hardening.
//
// Inspects ACTUAL HTMLAudioElement instances (not just status badges) and
// server-side rehearsal sessions to prove all four Eli-identified defects stay
// closed:
//   1. Every locally playing audio element (bed, narration, SFX, timed music,
//      timed narration) obeys Pause, Stop, Mute, Draft switch, Rehearsal
//      termination, Playback completion, Page teardown, and assetless stop cues.
//   2. Rehearsal session isolation across draft switching (old rehearsal
//      stopped on client + server; never mutates new draft preview/audio).
//   3. Async response integrity across delayed/out-of-order starts, polls,
//      controls, stops, rapid mode switching, A -> B -> A switching, and stale
//      audio play/error callbacks.
//   4. Exclusive playback ownership between local transport and server-backed
//      rehearsal (they never run or compete simultaneously).
//   5. Live audience /stage remains completely untouched throughout.
//
// Offline only — no paid API calls or external network requests.
// Run with:
//   PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/studio-playback-lifecycle-browser-check.ts

import assert from 'node:assert/strict';
import { cp, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { launchChromium, startDirectorFixture } from './browser-check-helpers.ts';

async function postJson(base: string, path: string, body: unknown) {
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { origin: base, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

async function getJson(base: string, path: string) {
  const res = await fetch(`${base}${path}`);
  return { status: res.status, body: await res.json() };
}

const fixture = await startDirectorFixture('sm-playback-lifecycle-');
await cp(
  resolve('examples/productions/curiosity-engine-studio'),
  join(fixture.productionsDir, 'curiosity-engine-studio'),
  { recursive: true },
);
await cp(
  resolve('examples/productions/awakening-minds-practice'),
  join(fixture.productionsDir, 'awakening-minds-practice'),
  { recursive: true },
);

const { browser } = await launchChromium();
const results: Array<{ name: string; status: 'passed' | 'failed'; detail: unknown }> = [];

async function record(name: string, fn: () => Promise<unknown>) {
  try {
    const detail = await fn();
    results.push({ name, status: 'passed', detail });
    console.log(`PASS ${name}`);
  } catch (error) {
    results.push({ name, status: 'failed', detail: String((error as Error)?.stack ?? error) });
    console.error(`FAIL ${name}:`, error);
    throw error;
  }
}

try {
  // Capture baseline live /stage state before any Studio actions.
  const stageBefore = await getJson(fixture.base, '/api/stage/state');

  // Create Draft A (Curiosity Engine with timed music/narration/sfx + assetless stop cue),
  // Draft B (Awakening Minds), and Draft C (short 600ms timed draft for completion tests).
  const openA = await postJson(fixture.base, '/api/studio/drafts/from-production', {
    productionId: 'curiosity-engine-studio',
  });
  assert.equal(openA.status, 200);
  const draftA = openA.body.draft.draftId as string;
  const manifestA = openA.body.view.manifest;
  const musicAssets = (manifestA.audio?.assets ?? []).filter((a: any) => a.kind === 'music');
  const sfxAssets = (manifestA.audio?.assets ?? []).filter((a: any) => a.kind === 'sfx');
  const altMusicAsset = musicAssets[1]?.id ?? musicAssets[0]?.id;
  const sfxAsset = sfxAssets[0]?.id ?? musicAssets[0]?.id;
  const musicTrackId = manifestA.studio?.tracks?.find((t: any) => t.kind === 'music')?.id ?? 'track-music';
  const narrTrackId = manifestA.studio?.tracks?.find((t: any) => t.kind === 'narration')?.id ?? 'track-narration';
  const sfxTrackId = manifestA.studio?.tracks?.find((t: any) => t.kind === 'sfx')?.id ?? 'track-sfx';

  // Ensure scene 0 has timed music cue (100ms), timed narration cue (120ms), timed sfx cue (140ms),
  // and an assetless stop cue (480ms) with NO assetId.
  manifestA.studio = manifestA.studio ?? {};
  manifestA.studio.cues = [
    ...(manifestA.studio.cues ?? []).filter((c: any) => !String(c.id).startsWith('lc-')),
    { id: 'lc-timed-music', trackId: musicTrackId, kind: 'music', label: 'LC Timed Music', startMs: 100, durationMs: 3000, assetId: altMusicAsset, loop: true },
    { id: 'lc-timed-narr', trackId: narrTrackId, kind: 'narration', label: 'LC Timed Narration', startMs: 120, durationMs: 3000, assetId: altMusicAsset, loop: true },
    { id: 'lc-timed-sfx', trackId: sfxTrackId, kind: 'sfx', label: 'LC Timed SFX', startMs: 140, durationMs: 3000, assetId: sfxAsset, loop: true },
    { id: 'lc-assetless-stop', trackId: musicTrackId, kind: 'music', label: 'LC Assetless Stop', startMs: 480, durationMs: 500, action: 'stop' },
  ];
  const saveA = await postJson(fixture.base, `/api/studio/drafts/${draftA}/save`, {
    manifest: manifestA,
    expectedRevision: openA.body.view.draft.revision,
  });
  assert.equal(saveA.status, 200);

  const openB = await postJson(fixture.base, '/api/studio/drafts/from-production', {
    productionId: 'awakening-minds-practice',
  });
  assert.equal(openB.status, 200);
  const draftB = openB.body.draft.draftId as string;

  // Draft C: short 550ms single-scene timed draft with music bed + looping SFX for playback completion tests
  const openC = await postJson(fixture.base, '/api/studio/drafts/from-production', {
    productionId: 'curiosity-engine-studio',
  });
  assert.equal(openC.status, 200);
  const draftC = openC.body.draft.draftId as string;
  const manifestC = openC.body.view.manifest;
  manifestC.id = 'curiosity-short-completion';
  manifestC.title = 'Short Completion Draft';
  manifestC.scenes = [manifestC.scenes[0]];
  manifestC.cues = [];
  manifestC.remoteLayout = [];
  manifestC.studio.scenes = {
    [manifestC.scenes[0].id]: {
      ...(manifestC.studio.scenes?.[manifestC.scenes[0].id] ?? {}),
      durationMs: 550,
      advance: 'timed',
    },
  };
  manifestC.studio.cues = [
    { id: 'lc-comp-sfx', trackId: sfxTrackId, kind: 'sfx', label: 'Completion SFX', startMs: 80, durationMs: 300, assetId: sfxAsset, loop: true },
  ];
  manifestC.audio.cues = [];
  const saveC = await postJson(fixture.base, `/api/studio/drafts/${draftC}/save`, {
    manifest: manifestC,
    expectedRevision: openC.body.view.draft.revision,
  });
  assert.equal(saveC.status, 200);

  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();

  // Instrument EVERY HTMLAudioElement ever created so assertions inspect real DOM audio state.
  await page.addInitScript(() => {
    const origCreate = Document.prototype.createElement;
    (window as any).__audios = [] as HTMLAudioElement[];
    Document.prototype.createElement = function (tagName: string, options?: any) {
      const el = origCreate.call(this, tagName, options);
      if (String(tagName).toLowerCase() === 'audio') {
        (window as any).__audios.push(el);
      }
      return el;
    } as any;
  });

  const audioStats = () =>
    page.evaluate(() => {
      const all = ((window as any).__audios as HTMLAudioElement[]) ?? [];
      const playing = all.filter((el) => !el.paused && !el.ended);
      return {
        totalCreated: all.length,
        playingCount: playing.length,
        unmutedPlayingCount: playing.filter((el) => !el.muted).length,
        mutedPlayingCount: playing.filter((el) => el.muted).length,
        trackedActiveSize: (window as any).__studio?.state?.playbackAudio?.activeElements?.size ?? -1,
        playingSrcs: playing.map((el) => el.src),
        lastError: (window as any).__studio?.state?.playbackAudio?.lastError ?? null,
      };
    });

  await page.goto(`${fixture.base}/studio?draft=${encodeURIComponent(draftA)}`, { waitUntil: 'networkidle' });
  await page.waitForFunction((id) => (window as any).__studio?.state?.draftId === id, draftA);

  // -------------------------------------------------------------------------
  // 1. Tracked audio lifecycle: Pause, Stop, Mute, Assetless Stop Cue,
  //    Draft Switch, Rehearsal Termination, Playback Completion, Page Teardown
  // -------------------------------------------------------------------------
  await record('1a-audio-tracking-mute-pause-stop-and-assetless-stop-cue', async () => {
    await page.evaluate(() => {
      (window as any).__audios.length = 0;
      (window as any).__studio.transportPlay();
    });
    // Wait past 100/120/140ms cues, BEFORE 480ms assetless stop cue
    await page.waitForTimeout(280);
    const duringPlay = await audioStats();
    assert.ok(duringPlay.totalCreated >= 5, `expected bed + narration + 3 timed cues created, got ${duringPlay.totalCreated}`);
    assert.ok(duringPlay.playingCount >= 3, `expected >= 3 active playing elements (music, narration, sfx), got ${duringPlay.playingCount}`);
    assert.equal(duringPlay.trackedActiveSize, duringPlay.playingCount, 'every playing element must be in activeElements');

    // Mute must mute EVERY playing element (including timed music/narration/sfx)
    await page.click('#studio-audio-mute');
    const afterMute = await audioStats();
    assert.equal(afterMute.unmutedPlayingCount, 0, 'all playing elements must be muted');
    assert.equal(afterMute.mutedPlayingCount, duringPlay.playingCount);

    // Unmute restores unmuted state
    await page.click('#studio-audio-mute');
    const afterUnmute = await audioStats();
    assert.equal(afterUnmute.unmutedPlayingCount, duringPlay.playingCount);

    // Pause must pause EVERY playing element (0 escaping)
    await page.click('#studio-transport-pause');
    const afterPause = await audioStats();
    assert.equal(afterPause.playingCount, 0, 'no audio element may keep playing after Pause');
    assert.equal(afterPause.trackedActiveSize, 0);

    // Resume past 480ms assetless stop cue — must silence ALL playing audio even without assetId
    await page.click('#studio-transport-play');
    await page.waitForTimeout(320);
    const afterAssetlessStop = await audioStats();
    assert.equal(afterAssetlessStop.playingCount, 0, 'assetless stop cue must silence all playing audio elements');
    const stopEvent = await page.evaluate(() =>
      (window as any).__studio.state.playbackAudio.firedHistory.find((e: any) => e.id === 'lc-assetless-stop'),
    );
    assert.equal(stopEvent?.status, 'stopped', 'assetless stop cue must record stopped event');

    // Stop clears everything cleanly
    await page.click('#studio-transport-stop');
    const afterStop = await audioStats();
    assert.equal(afterStop.playingCount, 0);
    assert.equal(afterStop.trackedActiveSize, 0);

    return { duringPlay, afterMute, afterPause, afterAssetlessStop, stopEvent };
  });

  await record('1b-assetless-stop-cue-in-timed-rehearsal-and-rehearsal-termination', async () => {
    await page.evaluate(() => {
      (window as any).__audios.length = 0;
      (window as any).__studio.toggleMode('rehearse');
    });
    await page.selectOption('#studio-rehearsal-mode', 'timed');
    await page.click('#studio-rehearsal-start');
    await page.waitForFunction(() => Boolean((window as any).__studio?.state?.rehearsal?.sessionId));
    const sessionId = await page.evaluate(() => (window as any).__studio.state.rehearsal.sessionId as string);
    // Wait past 100/120/140ms cues before 480ms stop cue
    await page.waitForTimeout(260);
    const midRehearsal = await audioStats();
    assert.ok(midRehearsal.playingCount >= 1, 'rehearsal must have active playing audio');

    // Wait past 480ms assetless stop cue (plus one 150ms poll interval)
    await page.waitForTimeout(450);
    const afterRehearsalStopCue = await audioStats();
    assert.equal(afterRehearsalStopCue.playingCount, 0, 'assetless stop cue in rehearsal must silence all playing elements');

    // Pause then resume on another scene, then terminate rehearsal
    await page.click('#studio-rehearsal-next');
    await page.waitForTimeout(250);
    await page.click('#studio-rehearsal-stop');
    await page.waitForTimeout(100);
    const afterTerminate = await audioStats();
    assert.equal(afterTerminate.playingCount, 0);
    assert.equal(afterTerminate.trackedActiveSize, 0);
    const serverAfterStop = await getJson(fixture.base, `/api/studio/rehearsal?sessionId=${encodeURIComponent(sessionId)}`);
    assert.equal(serverAfterStop.status, 404, 'terminated rehearsal session must be deleted on server');
    return { midRehearsal, afterRehearsalStopCue, afterTerminate, serverStatus: serverAfterStop.status };
  });

  await record('1c-playback-completion-stops-all-audio-in-transport-and-rehearsal', async () => {
    // Load short 550ms draft C
    await page.evaluate((id) => (window as any).__studio.loadDraft(id), draftC);
    await page.waitForFunction((id) => (window as any).__studio?.state?.draftId === id, draftC);
    await page.evaluate(() => {
      (window as any).__audios.length = 0;
      (window as any).__studio.toggleMode('author');
      (window as any).__studio.transportPlay();
    });
    await page.waitForTimeout(200);
    const midTransport = await audioStats();
    assert.ok(midTransport.playingCount >= 2, 'short draft should play bed + looping sfx');
    // Wait past 550ms completion
    await page.waitForTimeout(600);
    const afterTransportComplete = await page.evaluate(() => ({
      clockPlaying: (window as any).__studio.clock.isPlaying(),
      owner: (window as any).__studio.state.playbackOwner,
      ticker: Boolean((window as any).__studio.state.transportTicker),
    }));
    const audioAfterTransportComplete = await audioStats();
    assert.equal(afterTransportComplete.clockPlaying, false);
    assert.equal(afterTransportComplete.owner, 'none');
    assert.equal(audioAfterTransportComplete.playingCount, 0, 'transport completion must stop all playing audio elements');

    // Now verify timed rehearsal completion stops all audio elements too
    await page.evaluate(() => {
      (window as any).__audios.length = 0;
      (window as any).__studio.toggleMode('rehearse');
    });
    await page.selectOption('#studio-rehearsal-mode', 'timed');
    await page.click('#studio-rehearsal-start');
    await page.waitForFunction(() => Boolean((window as any).__studio?.state?.rehearsal?.sessionId));
    await page.waitForTimeout(220);
    const midReh = await audioStats();
    assert.ok(midReh.playingCount >= 1);
    await page.waitForTimeout(750);
    const rehAfterComplete = await page.evaluate(() => ({
      playing: (window as any).__studio.state.rehearsal.snapshot?.playing ?? null,
    }));
    const audioAfterRehComplete = await audioStats();
    assert.equal(rehAfterComplete.playing, false, 'timed rehearsal must complete');
    assert.equal(audioAfterRehComplete.playingCount, 0, 'rehearsal completion must stop all playing audio elements');
    await page.click('#studio-rehearsal-stop');
    return { midTransport, audioAfterTransportComplete, midReh, audioAfterRehComplete };
  });

  // -------------------------------------------------------------------------
  // 2. Rehearsal session isolation across draft switch
  // -------------------------------------------------------------------------
  await record('2-rehearsal-session-isolation-across-draft-switch', async () => {
    await page.evaluate((id) => (window as any).__studio.loadDraft(id), draftA);
    await page.waitForFunction((id) => (window as any).__studio?.state?.draftId === id, draftA);
    await page.evaluate(() => {
      (window as any).__audios.length = 0;
      (window as any).__studio.toggleMode('rehearse');
    });
    await page.selectOption('#studio-rehearsal-mode', 'timed');
    await page.click('#studio-rehearsal-start');
    await page.waitForFunction(() => Boolean((window as any).__studio?.state?.rehearsal?.sessionId));
    const oldSessionId = await page.evaluate(() => (window as any).__studio.state.rehearsal.sessionId as string);
    await page.waitForTimeout(180);

    // Switch to Draft B during active rehearsal
    await page.evaluate((id) => (window as any).__studio.loadDraft(id), draftB);
    await page.waitForFunction((id) => (window as any).__studio?.state?.draftId === id, draftB);
    await page.waitForTimeout(450); // 3+ poll intervals

    const afterSwitch = await page.evaluate(() => ({
      draftId: (window as any).__studio.state.draftId,
      selectedSceneId: (window as any).__studio.state.selectedSceneId,
      sessionId: (window as any).__studio.state.rehearsal.sessionId,
      pollTimer: Boolean((window as any).__studio.state.rehearsal.pollTimer),
      snapshot: (window as any).__studio.state.rehearsal.snapshot,
      owner: (window as any).__studio.state.playbackOwner,
      rehearsalSceneText: document.querySelector('#studio-rehearsal-scene')?.textContent ?? '',
    }));
    const audiosAfterSwitch = await audioStats();
    const serverOldSession = await getJson(fixture.base, `/api/studio/rehearsal?sessionId=${encodeURIComponent(oldSessionId)}`);

    assert.equal(afterSwitch.draftId, draftB);
    assert.equal(afterSwitch.selectedSceneId, 'spark', 'Draft B selected scene must not be overwritten by Draft A');
    assert.equal(afterSwitch.sessionId, null);
    assert.equal(afterSwitch.pollTimer, false);
    assert.equal(afterSwitch.snapshot, null);
    assert.equal(afterSwitch.owner, 'none');
    assert.match(afterSwitch.rehearsalSceneText, /No active rehearsal/);
    assert.equal(audiosAfterSwitch.playingCount, 0, 'all Draft A audio elements must stop on draft switch');
    assert.equal(serverOldSession.status, 404, 'Draft A server rehearsal session must be terminated on draft switch');
    return { afterSwitch, audiosAfterSwitch, serverOldSessionStatus: serverOldSession.status };
  });

  // -------------------------------------------------------------------------
  // 3. Async response integrity: delayed start + draft switch, A -> B -> A,
  //    rapid mode switching, out-of-order poll vs control, delayed stop,
  //    and stale audio callbacks
  // -------------------------------------------------------------------------
  await record('3a-delayed-rehearsal-start-across-A-to-B-and-A-B-A-switches', async () => {
    const startedServerIds: string[] = [];
    await page.route('**/api/studio/rehearsal/start', async (route) => {
      await new Promise((r) => setTimeout(r, 380));
      const response = await route.fetch();
      const json = await response.json();
      if (json?.sessionId) startedServerIds.push(json.sessionId);
      await route.fulfill({ response, body: JSON.stringify(json) });
    });

    try {
      // Scenario i: A -> B while startRehearsal on A is in flight
      await page.evaluate((id) => (window as any).__studio.loadDraft(id), draftA);
      await page.waitForFunction((id) => (window as any).__studio?.state?.draftId === id, draftA);
      await page.evaluate(() => {
        (window as any).__audios.length = 0;
        (window as any).__studio.toggleMode('rehearse');
        void (window as any).__studio.startRehearsal();
      });
      await page.waitForTimeout(40);
      await page.evaluate((id) => (window as any).__studio.loadDraft(id), draftB);
      await page.waitForFunction((id) => (window as any).__studio?.state?.draftId === id, draftB);
      await page.waitForTimeout(500);

      const afterAB = await page.evaluate(() => ({
        draftId: (window as any).__studio.state.draftId,
        sessionId: (window as any).__studio.state.rehearsal.sessionId,
        selectedSceneId: (window as any).__studio.state.selectedSceneId,
        owner: (window as any).__studio.state.playbackOwner,
      }));
      assert.equal(afterAB.draftId, draftB);
      assert.equal(afterAB.sessionId, null, 'delayed Draft A rehearsal start must not hijack Draft B');
      assert.equal(afterAB.selectedSceneId, 'spark');
      assert.equal((await audioStats()).playingCount, 0);

      // Scenario ii: A -> B -> A while startRehearsal on first visit to A is in flight
      await page.evaluate((id) => (window as any).__studio.loadDraft(id), draftA);
      await page.waitForFunction((id) => (window as any).__studio?.state?.draftId === id, draftA);
      await page.evaluate(() => {
        (window as any).__audios.length = 0;
        void (window as any).__studio.startRehearsal();
      });
      await page.waitForTimeout(40);
      await page.evaluate((id) => (window as any).__studio.loadDraft(id), draftB);
      await page.waitForFunction((id) => (window as any).__studio?.state?.draftId === id, draftB);
      await page.evaluate((id) => (window as any).__studio.loadDraft(id), draftA);
      await page.waitForFunction((id) => (window as any).__studio?.state?.draftId === id, draftA);
      await page.waitForTimeout(500);

      const afterABA = await page.evaluate(() => ({
        draftId: (window as any).__studio.state.draftId,
        sessionId: (window as any).__studio.state.rehearsal.sessionId,
        owner: (window as any).__studio.state.playbackOwner,
      }));
      assert.equal(afterABA.draftId, draftA);
      assert.equal(afterABA.sessionId, null, 'A -> B -> A must reject stale rehearsal start from first visit to A');
      assert.equal(afterABA.owner, 'none');
      assert.equal((await audioStats()).playingCount, 0);

      // Verify BOTH orphaned server sessions were stopped automatically
      await page.waitForTimeout(100);
      assert.ok(startedServerIds.length >= 2);
      for (const sid of startedServerIds) {
        const check = await getJson(fixture.base, `/api/studio/rehearsal?sessionId=${encodeURIComponent(sid)}`);
        assert.equal(check.status, 404, `orphaned rehearsal session ${sid} must be stopped on server`);
      }
      return { afterAB, afterABA, orphanedCleaned: startedServerIds.length };
    } finally {
      await page.unroute('**/api/studio/rehearsal/start');
    }
  });

  await record('3b-rapid-mode-switching-out-of-order-polls-and-delayed-stop', async () => {
    // Rapid mode switching: Start #1 (delayed 420ms) -> Author -> Rehearse -> Start #2 (fast)
    let startCall = 0;
    const seenStartIds: string[] = [];
    await page.route('**/api/studio/rehearsal/start', async (route) => {
      startCall += 1;
      const myCall = startCall;
      if (myCall === 1) await new Promise((r) => setTimeout(r, 420));
      const response = await route.fetch();
      const json = await response.json();
      if (json?.sessionId) seenStartIds.push(json.sessionId);
      await route.fulfill({ response, body: JSON.stringify(json) });
    });

    try {
      await page.evaluate(() => {
        (window as any).__audios.length = 0;
        (window as any).__studio.toggleMode('rehearse');
        void (window as any).__studio.startRehearsal();
      });
      await page.waitForTimeout(40);
      await page.evaluate(() => {
        (window as any).__studio.toggleMode('author');
        (window as any).__studio.toggleMode('rehearse');
      });
      await page.evaluate(() => (window as any).__studio.startRehearsal());
      const session2 = await page.evaluate(() => (window as any).__studio.state.rehearsal.sessionId as string);
      assert.ok(session2, 'second startRehearsal must succeed immediately');
      await page.waitForTimeout(500); // let delayed Start #1 resolve
      const afterDelayedStart1 = await page.evaluate(() => (window as any).__studio.state.rehearsal.sessionId as string);
      assert.equal(afterDelayedStart1, session2, 'late Start #1 must not overwrite Start #2');
      const orphanSession1 = seenStartIds.find((id) => id !== session2);
      assert.ok(orphanSession1, 'Start #1 server session should have been captured');
      const orphanStatus = await getJson(fixture.base, `/api/studio/rehearsal?sessionId=${encodeURIComponent(orphanSession1)}`);
      assert.equal(orphanStatus.status, 404, 'orphaned Start #1 session must be stopped on server');
    } finally {
      await page.unroute('**/api/studio/rehearsal/start');
    }

    // Out-of-order poll vs pause control: delay one poll (playing=true) by 420ms, pause immediately
    let delayedOnePoll = false;
    await page.route('**/api/studio/rehearsal?sessionId=*', async (route) => {
      if (!delayedOnePoll) {
        delayedOnePoll = true;
        const response = await route.fetch();
        const body = await response.text();
        await new Promise((r) => setTimeout(r, 420));
        await route.fulfill({ response, body });
        return;
      }
      await route.continue();
    });

    try {
      await page.waitForTimeout(180); // let the delayed poll start while playing === true
      assert.equal(delayedOnePoll, true, 'delayed poll should have been intercepted');
      await page.click('#studio-rehearsal-pause');
      await page.waitForFunction(() => (window as any).__studio.state.rehearsal.snapshot?.playing === false);
      assert.equal((await audioStats()).playingCount, 0, 'pause must immediately silence all audio');
      await page.waitForTimeout(500); // wait for stale playing=true poll to arrive
      const afterStalePoll = await page.evaluate(() => (window as any).__studio.state.rehearsal.snapshot?.playing);
      assert.equal(afterStalePoll, false, 'stale in-flight playing=true poll must not overwrite paused state');
      assert.equal((await audioStats()).playingCount, 0, 'stale poll must not restart audio');
    } finally {
      await page.unroute('**/api/studio/rehearsal?sessionId=*');
    }

    // Out-of-order control responses: delay 'next' (issued first while resuming) behind 'pause' (issued second)
    let delayedNextControl = false;
    await page.route('**/api/studio/rehearsal/control', async (route) => {
      const post = route.request().postDataJSON?.() as { action?: string } | undefined;
      if (!delayedNextControl && post?.action === 'next') {
        delayedNextControl = true;
        const response = await route.fetch();
        const body = await response.text();
        await new Promise((r) => setTimeout(r, 380));
        await route.fulfill({ response, body });
        return;
      }
      await route.continue();
    });

    try {
      await page.evaluate(() => (window as any).__studio.controlRehearsal('resume'));
      await page.waitForFunction(() => (window as any).__studio.state.rehearsal.snapshot?.playing === true);
      await page.evaluate(() => {
        void (window as any).__studio.controlRehearsal('next');
        void (window as any).__studio.controlRehearsal('pause');
      });
      await page.waitForFunction(() => (window as any).__studio.state.rehearsal.snapshot?.playing === false);
      assert.equal((await audioStats()).playingCount, 0);
      await page.waitForTimeout(460); // wait for delayed 'next' (with playing:true) to arrive out of order
      const afterDelayedNext = await page.evaluate(() => (window as any).__studio.state.rehearsal.snapshot?.playing);
      assert.equal(delayedNextControl, true, 'delayed next control should have been intercepted');
      assert.equal(afterDelayedNext, false, 'older out-of-order control response must not overwrite newer pause');
      assert.equal((await audioStats()).playingCount, 0, 'older out-of-order control response must not restart audio');
    } finally {
      await page.unroute('**/api/studio/rehearsal/control');
    }

    // Delayed /api/studio/rehearsal/stop must not clobber a newly started rehearsal session
    let delayedStop = false;
    await page.route('**/api/studio/rehearsal/stop', async (route) => {
      if (!delayedStop) {
        delayedStop = true;
        await new Promise((r) => setTimeout(r, 380));
      }
      await route.continue();
    });

    try {
      await page.evaluate(() => {
        void (window as any).__studio.stopRehearsal();
      });
      await page.waitForTimeout(30);
      await page.evaluate(() => (window as any).__studio.startRehearsal());
      const newSessionId = await page.evaluate(() => (window as any).__studio.state.rehearsal.sessionId as string);
      assert.ok(newSessionId, 'new rehearsal session must start even while previous stop is in flight');
      await page.waitForTimeout(480); // let delayed stop resolve
      const afterDelayedStop = await page.evaluate(() => ({
        sessionId: (window as any).__studio.state.rehearsal.sessionId,
        pollTimer: Boolean((window as any).__studio.state.rehearsal.pollTimer),
        owner: (window as any).__studio.state.playbackOwner,
      }));
      assert.equal(afterDelayedStop.sessionId, newSessionId, 'delayed stop from old session must not clear new session');
      assert.equal(afterDelayedStop.pollTimer, true);
      assert.equal(afterDelayedStop.owner, 'rehearsal');
      await page.evaluate(() => (window as any).__studio.stopRehearsal());
      return { delayedOnePoll, delayedStop, afterDelayedStop };
    } finally {
      await page.unroute('**/api/studio/rehearsal/stop');
    }
  });

  await record('3c-stale-audio-play-and-error-callbacks-bound-to-originating-session', async () => {
    // Inject a delayed audio.play() resolution & delayed rejection on Draft A, then switch to Draft B before they settle
    await page.evaluate(() => {
      const origPlay = HTMLMediaElement.prototype.play;
      (window as any).__origMediaPlay = origPlay;
      let count = 0;
      HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
        count += 1;
        const n = count;
        if (n === 1) {
          return new Promise<void>((resolvePlay) => {
            setTimeout(() => {
              // Simulate media element starting late after stop/switch
              Object.defineProperty(this, 'paused', { value: false, configurable: true });
              const origPause = this.pause.bind(this);
              this.pause = () => {
                Object.defineProperty(this, 'paused', { value: true, configurable: true });
                origPause();
              };
              resolvePlay();
            }, 220);
          });
        }
        if (n === 2) {
          return new Promise<void>((_resolvePlay, rejectPlay) => {
            setTimeout(() => rejectPlay(new Error('late stale decode failure')), 240);
          });
        }
        return origPlay.call(this);
      };
    });

    try {
      await page.evaluate((id) => (window as any).__studio.loadDraft(id), draftA);
      await page.waitForFunction((id) => (window as any).__studio?.state?.draftId === id, draftA);
      await page.evaluate(() => {
        (window as any).__audios.length = 0;
        (window as any).__studio.toggleMode('author');
        (window as any).__studio.transportPlay();
      });
      await page.waitForTimeout(40);
      // Switch to Draft B before the 220ms/240ms play promises settle
      await page.evaluate((id) => (window as any).__studio.loadDraft(id), draftB);
      await page.waitForFunction((id) => (window as any).__studio?.state?.draftId === id, draftB);
      await page.waitForTimeout(340);

      const afterStaleCallbacks = await audioStats();
      assert.equal(afterStaleCallbacks.playingCount, 0, 'late-resolving play() from previous draft must be immediately paused');
      assert.equal(afterStaleCallbacks.lastError, null, 'late-rejecting play() from previous draft must not pollute new draft lastError');
      return afterStaleCallbacks;
    } finally {
      await page.evaluate(() => {
        if ((window as any).__origMediaPlay) {
          HTMLMediaElement.prototype.play = (window as any).__origMediaPlay;
          delete (window as any).__origMediaPlay;
        }
      });
    }
  });

  // -------------------------------------------------------------------------
  // 4. Exclusive playback ownership (transport <-> rehearsal)
  // -------------------------------------------------------------------------
  await record('4-exclusive-playback-ownership-transport-vs-rehearsal', async () => {
    await page.evaluate((id) => (window as any).__studio.loadDraft(id), draftA);
    await page.waitForFunction((id) => (window as any).__studio?.state?.draftId === id, draftA);

    // A) Transport playing -> start Rehearsal must immediately stop local transport
    await page.evaluate(() => {
      (window as any).__audios.length = 0;
      (window as any).__studio.toggleMode('author');
      (window as any).__studio.transportPlay();
    });
    await page.waitForTimeout(120);
    const transportOnly = await page.evaluate(() => ({
      owner: (window as any).__studio.state.playbackOwner,
      clockPlaying: (window as any).__studio.clock.isPlaying(),
      ticker: Boolean((window as any).__studio.state.transportTicker),
      rehSession: (window as any).__studio.state.rehearsal.sessionId,
      rehPoll: Boolean((window as any).__studio.state.rehearsal.pollTimer),
    }));
    assert.equal(transportOnly.owner, 'transport');
    assert.equal(transportOnly.clockPlaying, true);
    assert.equal(transportOnly.ticker, true);
    assert.equal(transportOnly.rehSession, null);
    assert.equal(transportOnly.rehPoll, false);

    // Start rehearsal directly while transport is playing
    await page.evaluate(() => (window as any).__studio.startRehearsal());
    const rehOnly = await page.evaluate(() => ({
      owner: (window as any).__studio.state.playbackOwner,
      clockPlaying: (window as any).__studio.clock.isPlaying(),
      ticker: Boolean((window as any).__studio.state.transportTicker),
      rehSession: (window as any).__studio.state.rehearsal.sessionId as string | null,
      rehPoll: Boolean((window as any).__studio.state.rehearsal.pollTimer),
    }));
    assert.equal(rehOnly.owner, 'rehearsal');
    assert.equal(rehOnly.clockPlaying, false, 'starting rehearsal must stop local transport clock');
    assert.equal(rehOnly.ticker, false, 'starting rehearsal must stop local transport ticker');
    assert.ok(rehOnly.rehSession);
    assert.equal(rehOnly.rehPoll, true);

    // Space key while rehearsal owns playback must pause rehearsal without starting local clock
    await page.keyboard.press('Space');
    await page.waitForFunction(() => (window as any).__studio.state.rehearsal.snapshot?.playing === false);
    const afterSpace = await page.evaluate(() => ({
      owner: (window as any).__studio.state.playbackOwner,
      clockPlaying: (window as any).__studio.clock.isPlaying(),
      ticker: Boolean((window as any).__studio.state.transportTicker),
      rehPlaying: (window as any).__studio.state.rehearsal.snapshot?.playing,
    }));
    assert.equal(afterSpace.owner, 'rehearsal');
    assert.equal(afterSpace.clockPlaying, false);
    assert.equal(afterSpace.ticker, false);
    assert.equal(afterSpace.rehPlaying, false);

    // B) Rehearsal active -> clicking Transport Play must terminate rehearsal cleanly
    const prevRehId = rehOnly.rehSession!;
    await page.click('#studio-transport-play');
    await page.waitForTimeout(120);
    const backToTransport = await page.evaluate(() => ({
      owner: (window as any).__studio.state.playbackOwner,
      clockPlaying: (window as any).__studio.clock.isPlaying(),
      ticker: Boolean((window as any).__studio.state.transportTicker),
      rehSession: (window as any).__studio.state.rehearsal.sessionId,
      rehPoll: Boolean((window as any).__studio.state.rehearsal.pollTimer),
    }));
    assert.equal(backToTransport.owner, 'transport');
    assert.equal(backToTransport.clockPlaying, true);
    assert.equal(backToTransport.ticker, true);
    assert.equal(backToTransport.rehSession, null, 'clicking Transport Play must terminate rehearsal');
    assert.equal(backToTransport.rehPoll, false);
    const prevRehServer = await getJson(fixture.base, `/api/studio/rehearsal?sessionId=${encodeURIComponent(prevRehId)}`);
    assert.equal(prevRehServer.status, 404, 'terminated rehearsal session must be deleted on server');
    await page.click('#studio-transport-stop');

    // C) Timeline ruler scrub during active rehearsal must terminate rehearsal so they never fight
    await page.evaluate(() => (window as any).__studio.startRehearsal());
    const scrubRehId = await page.evaluate(() => (window as any).__studio.state.rehearsal.sessionId as string);
    assert.ok(scrubRehId);
    const rulerBox = await page.locator('#studio-timeline-ruler').boundingBox();
    assert.ok(rulerBox);
    await page.mouse.click(rulerBox.x + 220, rulerBox.y + rulerBox.height / 2);
    await page.waitForTimeout(100);
    const afterScrub = await page.evaluate(() => ({
      owner: (window as any).__studio.state.playbackOwner,
      rehSession: (window as any).__studio.state.rehearsal.sessionId,
      rehPoll: Boolean((window as any).__studio.state.rehearsal.pollTimer),
    }));
    assert.equal(afterScrub.rehSession, null, 'timeline scrub must terminate active rehearsal');
    assert.equal(afterScrub.rehPoll, false);
    const scrubRehServer = await getJson(fixture.base, `/api/studio/rehearsal?sessionId=${encodeURIComponent(scrubRehId)}`);
    assert.equal(scrubRehServer.status, 404, 'scrub-terminated rehearsal session must be deleted on server');

    return { transportOnly, rehOnly, afterSpace, backToTransport, prevRehServerStatus: prevRehServer.status, afterScrub };
  });

  // -------------------------------------------------------------------------
  // 5. Page teardown (pagehide) silences audio and terminates rehearsal
  // -------------------------------------------------------------------------
  await record('5-page-teardown-stops-audio-and-terminates-rehearsal', async () => {
    await page.evaluate(() => {
      (window as any).__audios.length = 0;
      (window as any).__studio.toggleMode('rehearse');
    });
    await page.click('#studio-rehearsal-start');
    await page.waitForFunction(() => Boolean((window as any).__studio?.state?.rehearsal?.sessionId));
    const sid = await page.evaluate(() => (window as any).__studio.state.rehearsal.sessionId as string);
    await page.waitForTimeout(180);
    assert.ok((await audioStats()).playingCount >= 1);

    // Fire pagehide as browser does on navigation / tab close
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
    await page.waitForTimeout(150);
    const afterTeardownAudio = await audioStats();
    const afterTeardownState = await page.evaluate(() => ({
      owner: (window as any).__studio.state.playbackOwner,
      sessionId: (window as any).__studio.state.rehearsal.sessionId,
      pollTimer: Boolean((window as any).__studio.state.rehearsal.pollTimer),
    }));
    const serverAfterTeardown = await getJson(fixture.base, `/api/studio/rehearsal?sessionId=${encodeURIComponent(sid)}`);
    assert.equal(afterTeardownAudio.playingCount, 0, 'pagehide must stop every playing audio element');
    assert.equal(afterTeardownState.owner, 'none');
    assert.equal(afterTeardownState.sessionId, null);
    assert.equal(afterTeardownState.pollTimer, false);
    assert.equal(serverAfterTeardown.status, 404, 'pagehide must terminate server rehearsal session');
    return { afterTeardownAudio, afterTeardownState, serverStatus: serverAfterTeardown.status };
  });

  // -------------------------------------------------------------------------
  // 6. StageMind safety boundary: live /stage completely untouched
  // -------------------------------------------------------------------------
  await record('6-live-stage-completely-untouched', async () => {
    const stageAfter = await getJson(fixture.base, '/api/stage/state');
    assert.deepEqual(stageAfter.body, stageBefore.body, 'live /stage state must be byte-identical before and after Studio playback lifecycle tests');
    return { stageRevision: stageAfter.body.revision, mode: stageAfter.body.mode };
  });

  await context.close();
} finally {
  await browser.close();
  await fixture.close();
}

await mkdir(resolve('docs'), { recursive: true });
const evidence = {
  mission: '031.1-playback-lifecycle-hardening',
  recordedAt: new Date().toISOString(),
  environment: 'loopback Chromium/Playwright; offline; no paid API calls, microphone, or physical speakers',
  passed: results.filter((r) => r.status === 'passed').length,
  failed: results.filter((r) => r.status === 'failed').length,
  results,
};
await writeFile(resolve('docs/studio-playback-lifecycle-browser-evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
console.log(`${evidence.passed}/${results.length} playback lifecycle browser checks passed.`);
if (evidence.failed > 0) process.exitCode = 1;
