import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { CanvasStudioController } from './canvas-studio.ts';
import { renderVisual } from '../client/visual.js';
import { inspectDrawing } from '../server/drawing-inspection.ts';
import { DEFAULT_GPT_LIVE_MODEL, GPT_LIVE_PRICING } from '../server/gpt-live-session.ts';
import type { VisualDocument } from '../server/visual.ts';

const EVIDENCE_DIR = resolve('.stagemind/mission-013');
const EVIDENCE_PATH = join(EVIDENCE_DIR, 'live-e2e-evidence.json');
const VISUAL_MEMORY_DIR = join(EVIDENCE_DIR, 'visual-memory');
const LIVE_MODEL = process.env.OPENAI_LIVE_MODEL?.trim() || DEFAULT_GPT_LIVE_MODEL;
const BACKEND_MODEL = process.env.OPENAI_BACKEND_MODEL?.trim() || 'gpt-5.4-mini';

interface RecordedStep {
  index: number;
  label: string;
  at: string;
  ok: boolean;
  detail?: string;
  input?: string;
  reply?: string;
  toolCalls?: number;
  tools?: unknown[];
  newTools?: unknown[];
  audio?: unknown;
  latencyMs?: number;
  controller: Record<string, unknown>;
  audience: Record<string, unknown>;
  extra?: Record<string, unknown>;
}

function textsOf(document: VisualDocument | null): string[] {
  if (!document) return [];
  const inspection = inspectDrawing(document);
  return inspection.elements
    .filter((entry) => typeof entry.text === 'string')
    .map((entry) => entry.text as string);
}

function elementIds(document: VisualDocument | null): string[] {
  if (!document) return [];
  const component = document.components.find((entry) => entry.kind === 'sketch');
  return component && component.kind === 'sketch'
    ? component.elements.map((element) => element.id)
    : [];
}

async function main(): Promise<void> {
  await mkdir(EVIDENCE_DIR, { recursive: true });
  await rm(VISUAL_MEMORY_DIR, { recursive: true, force: true });
  process.env.VISUAL_MEMORY_ENABLED = '1';
  process.env.VISUAL_MEMORY_DIR = VISUAL_MEMORY_DIR;

  if (!(process.env.OPENAI_API_KEY ?? '').trim()) {
    throw new Error('Run with OPENAI_API_KEY configured, for example: node --env-file=/home/mark/.env scripts/mission-013-live-check.ts');
  }

  const controller = new CanvasStudioController({
    gptLive: {
      liveModel: LIVE_MODEL,
      backendModel: BACKEND_MODEL,
      connectTimeoutMs: 20_000,
      messageTimeoutMs: 120_000,
      audioTimeoutMs: 20_000,
      terminateTimeoutMs: 8_000,
      silentFrameCount: 20,
      silentFrameIntervalMs: 80,
      speakQuietMs: 700,
    },
  });
  const loaded = controller.loadCustom({
    schemaVersion: 1,
    id: 'mission-013-rehearsal',
    title: 'Mission 013 isolated rehearsal production',
    description: 'Isolated production scope used only for the bounded Mission 013 GPT-Live demonstration.',
    illustrative: true,
    initial: {
      mode: 'explore',
      authoring: true,
      aiEnabled: true,
      productionId: 'rehearsal-m013',
      productionRevision: 1,
      activationEpoch: 1,
      sessionGeneration: 1,
    },
    steps: [{ kind: 'director', action: 'intent', value: 'Mission 013 bounded GPT-Live rehearsal', expect: { ok: true } }],
  });
  assert.equal(loaded.ok, true, 'isolated rehearsal production must load');

  const authorized = controller.performInteractive({ kind: 'director', action: 'working-draft-inspection', enabled: true });
  assert.equal(authorized.actual.ok, true, 'director must authorize working-draft inspection');

  const steps: RecordedStep[] = [];
  const startMark = performance.now();

  function controllerSummary() {
    const state = controller.state();
    return {
      approvedRevision: state.snapshot.approvedRevision,
      pendingRevision: state.snapshot.pendingRevision,
      approvedElementIds: state.snapshot.approvedElementIds,
      pendingElementIds: state.snapshot.pendingElementIds,
      approvedSummary: state.snapshot.approvedSummary,
      pendingSummary: state.snapshot.pendingSummary,
      workingDraftInspection: state.snapshot.workingDraftInspection,
      pendingHistoryLength: state.snapshot.pendingHistoryLength,
      scope: state.snapshot.scope,
      stageRevision: state.snapshot.stageRevision,
      stageCanvasId: state.snapshot.stageCanvasId,
      canvasVisible: state.snapshot.canvasVisible,
      historyTail: state.history.slice(-6).map((event) => ({ id: event.id, kind: event.kind, action: event.action, ok: event.ok, summary: event.summary })),
      live: {
        status: state.live.status,
        sessionId: state.live.sessionId,
        generation: state.live.generation,
        closeReason: state.live.closeReason,
        sessionClosed: state.live.sessionClosed,
        terminatedAt: state.live.terminatedAt,
        usage: state.live.usage,
        metrics: state.live.metrics,
        audio: state.live.audio,
        toolCount: state.live.toolActivity.length,
        recentTools: state.live.toolActivity.slice(-12),
      },
      conversation: {
        historicalDrawings: state.conversation.references.historicalDrawings,
        lastDrawingRevision: state.conversation.references.lastDrawingRevision,
        pendingApproval: state.conversation.pendingApproval,
      },
    };
  }

  function audienceSummary() {
    const audience = controller.audienceState();
    return {
      approvedRevision: audience.approvedRevision,
      hasDocument: Boolean(audience.document),
      documentId: audience.document?.id ?? null,
      elementIds: elementIds(audience.document),
      texts: textsOf(audience.document),
      stageCanvasId: audience.stageCanvasId,
      canvasVisible: audience.canvasVisible,
      stageRevision: audience.stageRevision,
      publicationCount: audience.publications.length,
      latestPublication: audience.publications.at(-1) ?? null,
    };
  }

  function record(step: Omit<RecordedStep, 'index' | 'at' | 'controller' | 'audience'>): RecordedStep {
    const full: RecordedStep = {
      index: steps.length + 1,
      at: new Date().toISOString(),
      controller: controllerSummary(),
      audience: audienceSummary(),
      ...step,
    };
    steps.push(full);
    console.log(`[step ${full.index}] ${full.label}${full.ok ? '' : ' FAILED'}${full.detail ? ` - ${full.detail}` : ''}`);
    return full;
  }

  async function liveSend(label: string, message: string, options: { speak?: boolean } = {}): Promise<RecordedStep & { result: Awaited<ReturnType<CanvasStudioController['liveMessage']>> }> {
    const toolsBefore = controller.state().live.toolActivity.length;
    const started = performance.now();
    const result = await controller.liveMessage({ message, ...(options.speak !== undefined ? { speak: options.speak } : {}) });
    const wallMs = Math.round(performance.now() - started);
    const state = controller.state();
    const newTools = state.live.toolActivity.slice(toolsBefore);
    const audio = result.audio
      ? {
          format: result.audio.format,
          rate: result.audio.rate,
          chunks: result.audio.chunks.length,
          bytes: result.audio.bytes,
          nonSilentChunks: result.audio.nonSilentChunks,
          peak: result.audio.peak,
          rms: result.audio.rms,
          transcript: result.audio.transcript,
          latencyMs: result.audio.latencyMs,
          timedOut: result.audio.timedOut,
        }
      : null;
    const entry = record({
      label,
      ok: result.ok,
      input: message,
      reply: result.reply,
      toolCalls: result.toolCalls,
      tools: result.tools,
      newTools,
      audio,
      latencyMs: result.latencyMs,
      detail: result.ok ? `${result.toolCalls} tool call(s), ${Math.round(result.latencyMs)}ms` : result.error ?? 'failed',
      extra: { wallMs, speakRequested: options.speak === true },
    });
    assert.equal(result.ok, true, `${label}: GPT-Live turn failed: ${result.error ?? 'unknown error'}`);
    return { ...entry, result };
  }

  let errorForEvidence: string | null = null;
  try {
    // Phase C step 0: connect.
    const connectStarted = performance.now();
    const connected = await controller.liveConnect();
    const connectWallMs = Math.round(performance.now() - connectStarted);
    assert.equal(connected.ok, true, `GPT-Live connect failed: ${connected.error ?? 'unknown error'}`);
    assert.equal(connected.live.status, 'connected');
    record({
      label: 'C0 connect GPT-Live typed WebSocket without microphone',
      ok: true,
      detail: `connected in ${connectWallMs}ms; generation ${connected.live.generation}`,
      extra: { connectWallMs, providerLatencyMs: connected.live.metrics.connectLatencyMs },
    });

    const initialApproved = controller.state().snapshot.approvedRevision;
    const initialPending = controller.state().snapshot.pendingRevision;
    assert.equal(initialApproved, 0);
    assert.equal(initialPending, null);

    // 1. Ask which drawing currently exists.
    const step1 = await liveSend('C1 ask GPT-Live which drawing currently exists', 'Use read_live_canvas and tell me which drawing currently exists on the live canvas. Answer in one short sentence.');
    assert.ok(step1.newTools.some((entry: any) => entry.tool === 'read_live_canvas' && entry.ok && entry.inspectionSource === 'approved'));
    assert.equal(controller.state().snapshot.approvedRevision, 0);
    assert.equal(controller.state().snapshot.pendingRevision, null);
    assert.equal(controller.audienceState().document, null);

    // 2. Request human feedback loop diagram with an intentional overlap to correct.
    const step2 = await liveSend(
      'C2 request human feedback loop diagram',
      'Draw an illustrative diagram of the human feedback loop on the live canvas with boxes, arrows, and labels. Include two short labels, "Feedback loop" and "Human feedback loop", placed close enough that they overlap at the top. Keep it as a pending working draft, not approved.',
    );
    const pendingAfterDraw = controller.state().snapshot.pendingRevision;
    assert.notEqual(pendingAfterDraw, null, 'provider canvas-patch must create a pending draft');
    assert.equal(controller.state().snapshot.approvedRevision, 0);
    assert.equal(controller.audienceState().document, null, 'pending draft must not be published to audience');
    const pendingDocAfterDraw = controller.state().documents.pending;
    assert.ok(textsOf(pendingDocAfterDraw).some((text) => /feedback/i.test(text)));
    assert.ok(textsOf(pendingDocAfterDraw).some((text) => /human feedback loop/i.test(text)));
    record({
      label: 'C2a verify pending draft isolation before approval',
      ok: true,
      detail: `pending r${pendingAfterDraw}, approved r0, audience has no document`,
      extra: { pendingTexts: textsOf(pendingDocAfterDraw), pendingElementCount: inspectDrawing(pendingDocAfterDraw).elementCount, drawingGenerationMs: controller.state().live.metrics.lastDrawingGenerationMs },
    });

    // 3. Inspect pending drawing.
    const step3 = await liveSend(
      'C3 inspect pending drawing',
      `Inspect the pending working draft using read_live_canvas with source pending and revision ${pendingAfterDraw}. Report the source, revision, and any overlapping-label findings.`,
    );
    assert.ok(
      step3.newTools.some((entry: any) => entry.tool === 'read_live_canvas' && entry.ok && entry.inspectionSource === 'pending' && entry.inspectionRevision === pendingAfterDraw),
      'GPT-Live pending inspection must return explicit source and revision identity',
    );
    const inspectionBeforeFix = inspectDrawing(controller.state().documents.pending);
    assert.ok(inspectionBeforeFix.findings.some((finding) => finding.code === 'inspection.overlap'), 'pending draft should contain an overlap finding to correct');
    assert.equal(controller.audienceState().document, null);
    record({
      label: 'C3a verify pending inspection source/revision and overlap finding',
      ok: true,
      detail: `source pending r${pendingAfterDraw}; findings ${inspectionBeforeFix.findings.map((entry) => entry.code).join(', ') || 'none'}`,
      extra: { findings: inspectionBeforeFix.findings, pendingRevision: pendingAfterDraw },
    });

    // 4. Correct overlapping labels (bounded iterative correction if a finding remains).
    let correctionAttempts = 1;
    let pendingBeforeCorrection = pendingAfterDraw;
    await liveSend(
      'C4 correct overlapping labels',
      `Inspect the pending draft if needed, then correct the overlapping labels by moving one label far enough that their text bounding boxes no longer overlap. Keep the change in the pending draft and report the new pending revision.`,
    );
    let pendingAfterFix = controller.state().snapshot.pendingRevision;
    assert.notEqual(pendingAfterFix, null);
    assert.notEqual(pendingAfterFix, pendingBeforeCorrection, 'correction must create a new pending revision');
    assert.equal(controller.state().snapshot.approvedRevision, 0, 'correction must not approve or publish');
    assert.equal(controller.audienceState().document, null, 'audience content stays unchanged during pending correction');
    let inspectionAfterFix = inspectDrawing(controller.state().documents.pending);
    while (inspectionAfterFix.findings.some((finding) => finding.code === 'inspection.overlap') && correctionAttempts < 3) {
      const overlaps = inspectionAfterFix.findings
        .filter((finding) => finding.code === 'inspection.overlap')
        .map((finding) => finding.message)
        .join('; ');
      pendingBeforeCorrection = pendingAfterFix;
      await liveSend(
        `C4b correct remaining overlapping labels (attempt ${correctionAttempts + 1})`,
        `Inspect the pending draft with read_live_canvas source pending and revision ${pendingBeforeCorrection}. The pending inspection still reports: ${overlaps}. Move one overlapping label to a clearly separate position far enough that the text bounding boxes no longer overlap. Keep it pending and report the new revision.`,
      );
      correctionAttempts += 1;
      pendingAfterFix = controller.state().snapshot.pendingRevision;
      assert.notEqual(pendingAfterFix, null);
      assert.notEqual(pendingAfterFix, pendingBeforeCorrection, 'follow-up correction must create a new pending revision');
      assert.equal(controller.state().snapshot.approvedRevision, 0, 'correction must not approve or publish');
      assert.equal(controller.audienceState().document, null, 'audience content stays unchanged during pending correction');
      inspectionAfterFix = inspectDrawing(controller.state().documents.pending);
    }
    assert.equal(inspectionAfterFix.findings.some((finding) => finding.code === 'inspection.overlap'), false, 'overlapping labels should be corrected');
    record({
      label: 'C4a verify corrected pending revision and preserved approved audience content',
      ok: true,
      detail: `pending r${pendingAfterDraw} -> r${pendingAfterFix}; attempts ${correctionAttempts}; approved r0; audience still empty`,
      extra: { pendingHistoryLength: controller.state().snapshot.pendingHistoryLength, findingsAfterFix: inspectionAfterFix.findings, pendingRevision: pendingAfterFix, correctionAttempts },
    });

    // 5. Add independent observer.
    const step5 = await liveSend(
      'C5 add independent observer',
      'Inspect the current pending drawing, then add an independent observer to the pending diagram: add a separate box and a label "Independent observer" positioned apart from the loop. Keep it pending and report the new revision.',
    );
    const pendingAfterObserver = controller.state().snapshot.pendingRevision;
    assert.notEqual(pendingAfterObserver, pendingAfterFix, 'adding observer must create a new pending revision');
    assert.equal(controller.state().snapshot.approvedRevision, 0);
    assert.equal(controller.audienceState().document, null);
    const pendingDocAfterObserver = controller.state().documents.pending;
    assert.ok(textsOf(pendingDocAfterObserver).some((text) => /observer/i.test(text)), 'pending draft must include an independent observer label');
    record({
      label: 'C5a verify independent observer pending-only',
      ok: true,
      detail: `pending r${pendingAfterObserver}; observer label present; approved r0; audience empty`,
      extra: { pendingTexts: textsOf(pendingDocAfterObserver), pendingRevision: pendingAfterObserver },
    });

    // 6. Reinspect modified drawing.
    const step6 = await liveSend(
      'C6 reinspect modified pending drawing',
      `Reinspect the modified pending drawing with read_live_canvas using source pending and revision ${pendingAfterObserver}. Confirm the revision and report remaining findings.`,
    );
    assert.ok(
      step6.newTools.some((entry: any) => entry.tool === 'read_live_canvas' && entry.ok && entry.inspectionSource === 'pending' && entry.inspectionRevision === pendingAfterObserver),
      'reinspection must return the current pending revision (stale inspection detection)',
    );
    assert.equal(controller.state().snapshot.pendingRevision, pendingAfterObserver);

    // 7. Approve through Director.
    const pendingToApprove = controller.state().snapshot.pendingRevision;
    const approvedStep = controller.performInteractive({ kind: 'director', action: 'approve', revision: pendingToApprove });
    assert.equal(approvedStep.actual.ok, true, 'director exact-revision approval must succeed');
    const approvedRevision = controller.state().snapshot.approvedRevision;
    assert.equal(approvedRevision, pendingToApprove);
    assert.equal(controller.state().snapshot.pendingRevision, null);
    record({
      label: 'C7 approve through Director',
      ok: true,
      detail: `approved exact pending revision ${pendingToApprove}; pending now none`,
      extra: { approvedRevision, approvalOutcome: approvedStep.actual.ok },
    });

    // 8. Verify actual audience publication.
    const audienceAfter = controller.audienceState();
    assert.ok(audienceAfter.document, 'approved document must be published to the audience state');
    assert.equal(audienceAfter.approvedRevision, approvedRevision);
    assert.equal(audienceAfter.stageCanvasId, 'live-sketch');
    assert.equal(audienceAfter.canvasVisible, true);
    assert.ok(audienceAfter.publications.some((publication) => publication.revision === approvedRevision && publication.documentPresent));
    const renderedSvg = renderVisual(audienceAfter.document);
    assert.match(renderedSvg, /Independent observer/);
    assert.equal(JSON.stringify(audienceAfter.document).includes('Rollover'), false);
    record({
      label: 'C8 verify actual audience publication',
      ok: true,
      detail: `audience approved r${audienceAfter.approvedRevision}, stage canvas ${audienceAfter.stageCanvasId}, visible ${audienceAfter.canvasVisible}, svg ${renderedSvg.length} chars`,
      extra: {
        audienceElementIds: elementIds(audienceAfter.document),
        audienceTexts: textsOf(audienceAfter.document),
        publicationCount: audienceAfter.publications.length,
        svgLength: renderedSvg.length,
      },
    });

    // 9. Ask GPT-Live to explain approved drawing and receive audible explanation.
    let explain = await liveSend(
      'C9 ask GPT-Live to explain approved drawing with audible response',
      'Explain the approved drawing on the live canvas in two short sentences. Use read_live_canvas first, then say the explanation aloud.',
      { speak: true },
    );
    assert.ok(explain.newTools.some((entry: any) => entry.tool === 'read_live_canvas' && entry.ok && entry.inspectionSource === 'approved'));
    assert.ok((explain.reply ?? '').trim().length > 0);
    let audioEvidence = explain.audio as any;
    if (!audioEvidence || audioEvidence.nonSilentChunks === 0) {
      explain = await liveSend(
        'C9b retry audible explanation',
        'Say this approved drawing explanation aloud now in two short sentences: the approved diagram shows the human feedback loop with its labelled stages and an independent observer connected beside it.',
        { speak: true },
      );
      audioEvidence = explain.audio as any;
    }
    assert.ok(audioEvidence && audioEvidence.nonSilentChunks > 0, 'audible explanation must contain non-silent PCM audio');
    assert.ok(audioEvidence.bytes > 0);
    record({
      label: 'C9a verify audible explanation audio response',
      ok: true,
      detail: `${audioEvidence.nonSilentChunks} non-silent chunks, ${audioEvidence.bytes} bytes, latency ${audioEvidence.latencyMs}ms, transcript "${String(audioEvidence.transcript ?? '').slice(0, 120)}"`,
      extra: { audio: audioEvidence },
    });

    // 10. Save drawing to visual memory.
    const saved = await controller.saveVisualMemory({
      title: 'Mission 013 human feedback loop',
      tags: 'mission-013, feedback loop, rehearsal',
    });
    assert.equal(saved.ok, true, `visual memory save failed: ${saved.error ?? 'unknown'}`);
    assert.ok(saved.drawingId);
    assert.ok(saved.recordId);
    record({
      label: 'C10 save approved drawing to visual memory',
      ok: true,
      detail: `drawing ${saved.drawingId} version ${saved.version} title "${saved.drawingTitle}"`,
      extra: { drawingId: saved.drawingId, drawingTitle: saved.drawingTitle, recordId: saved.recordId, version: saved.version, memoryEnabled: saved.memory.enabled },
    });

    // 11. Clear via GPT-Live.
    const approvedBeforeClear = controller.state().snapshot.approvedRevision;
    const cleared = await liveSend('C11 clear live canvas through GPT-Live', 'Clear the approved live canvas drawing completely using live-canvas-clear now.');
    assert.ok(
      cleared.newTools.some((entry: any) => entry.tool === 'request_show_action' && entry.ok && String(entry.argumentsPreview ?? '').includes('live-canvas-clear')),
      'GPT-Live must clear the live canvas drawing with live-canvas-clear',
    );
    assert.equal(controller.state().snapshot.approvedRevision, approvedBeforeClear + 1);
    assert.equal(controller.audienceState().document, null, 'audience canvas is cleared after approved clear');
    assert.equal(controller.audienceState().stageCanvasId, null, 'stage live canvas document is cleared');
    record({
      label: 'C11a verify actual audience clear publication',
      ok: true,
      detail: `approved r${controller.state().snapshot.approvedRevision}; audience document none`,
      extra: { audienceStageCanvasId: controller.audienceState().stageCanvasId },
    });

    // 12. Request restoration through Studio visual memory command.
    const restore = await controller.chat({ message: 'Bring back the Mission 013 human feedback loop into pending preview.' });
    assert.equal(restore.ok, true, `memory restore request failed: ${restore.error ?? restore.reply}`);
    assert.notEqual(controller.state().snapshot.pendingRevision, null, 'restore must create pending preview only');
    assert.equal(controller.audienceState().document, null, 'restored drawing stays in pending preview, not audience-visible');
    const restoredPending = controller.state().snapshot.pendingRevision;
    record({
      label: 'C12 request restoration from visual memory',
      ok: true,
      detail: `restored into pending r${restoredPending}; approved r${controller.state().snapshot.approvedRevision}; reply "${restore.reply.slice(0, 160)}"`,
      extra: { pendingRevision: restoredPending, textPresent: textsOf(controller.state().documents.pending).some((text) => /observer/i.test(text)) },
    });

    // Approve restored drawing so a current approved visual exists for rollover testing.
    const approveRestored = controller.performInteractive({ kind: 'director', action: 'approve', revision: restoredPending });
    assert.equal(approveRestored.actual.ok, true);
    const preRolloverApproved = controller.state().snapshot.approvedRevision;
    const preRolloverIds = controller.state().snapshot.approvedElementIds;
    assert.ok(controller.audienceState().document);

    // Phase D: create pending draft, terminate session, reconnect with rollover.
    const pendingCreate = controller.performInteractive({
      kind: 'tool',
      tool: 'canvas-patch',
      arguments: {
        baseRevision: preRolloverApproved,
        requestId: 'm013-rollover-pending-draft',
        ops: [{ op: 'add', element: { id: 'rollover-draft-note', kind: 'text', x: 60, y: 360, text: 'Rollover pending draft', size: 14, color: 'dim' } }],
      },
    });
    assert.equal(controller.state().snapshot.pendingRevision, preRolloverApproved + 1);
    record({
      label: 'D0 create pending draft before GPT-Live rollover',
      ok: true,
      detail: `approved r${preRolloverApproved}, pending r${controller.state().snapshot.pendingRevision}`,
      extra: { pendingElementIds: controller.state().snapshot.pendingElementIds },
    });

    const oldGeneration = controller.state().snapshot.scope.sessionGeneration;
    const terminated1 = await controller.liveTerminate();
    assert.equal(terminated1.ok, true, `first GPT-Live termination failed: ${terminated1.error ?? ''}`);
    assert.equal(terminated1.state.live.sessionClosed, true);
    assert.ok(terminated1.state.live.closeReason);
    record({
      label: 'D1 cleanly terminate typed GPT-Live session before rollover',
      ok: true,
      detail: `close reason ${terminated1.state.live.closeReason}; generation ${oldGeneration}`,
      extra: { sessionClosed: terminated1.state.live.sessionClosed, closeReason: terminated1.state.live.closeReason, terminatedAt: terminated1.state.live.terminatedAt },
    });

    const reconnect = await controller.liveConnect();
    assert.equal(reconnect.ok, true, `GPT-Live reconnect failed: ${reconnect.error ?? ''}`);
    const newGeneration = controller.state().snapshot.scope.sessionGeneration;
    assert.equal(newGeneration, oldGeneration + 1, 'reconnect rolls to a new session generation');
    assert.equal(controller.state().snapshot.approvedRevision, preRolloverApproved, 'approved visual continuity survives rollover');
    assert.deepEqual(controller.state().snapshot.approvedElementIds, preRolloverIds);
    assert.equal(controller.state().snapshot.pendingRevision, null, 'pending draft is dropped by rollover policy');
    assert.equal(controller.state().documents.pending, null);
    assert.ok(controller.audienceState().document, 'audience still sees the approved drawing after rollover');
    assert.ok((controller.conversationState().references.historicalDrawings?.length ?? 0) >= 1, 'historical drawing references remain available');
    record({
      label: 'D2 reconnect GPT-Live and verify rollover continuity policy',
      ok: true,
      detail: `generation ${oldGeneration} -> ${newGeneration}; approved r${preRolloverApproved} preserved; pending dropped; historical refs ${controller.conversationState().references.historicalDrawings?.length ?? 0}`,
      extra: {
        oldGeneration,
        newGeneration,
        approvedRevision: controller.state().snapshot.approvedRevision,
        pendingRevision: controller.state().snapshot.pendingRevision,
        historicalDrawings: controller.conversationState().references.historicalDrawings,
      },
    });

    const rolloverAsk = await liveSend(
      'D3 ask GPT-Live for accurate current canvas description after rollover',
      'Use read_live_canvas to inspect the currently approved drawing, then describe it accurately in one short sentence. Do not describe any dropped pending draft.',
    );
    const readTool = rolloverAsk.newTools.find((entry: any) => entry.tool === 'read_live_canvas' && entry.ok);
    assert.ok(readTool, 'rollover session must successfully read current canvas');
    assert.equal((readTool as any).inspectionSource, 'approved');
    assert.equal((readTool as any).inspectionRevision, preRolloverApproved);
    const approvedAfterAsk = controller.state().snapshot.approvedRevision;
    assert.equal(approvedAfterAsk, preRolloverApproved, 'no duplicate mutation during rollover read');
    assert.equal(controller.state().snapshot.pendingRevision, null, 'no duplicate pending mutation during rollover read');
    const callIds = controller.state().live.toolActivity.map((entry) => entry.callId);
    assert.equal(new Set(callIds).size, callIds.length, 'correlated tool results have unique call ids');
    record({
      label: 'D3a verify accurate current canvas description and no duplicate mutation',
      ok: true,
      detail: `read approved r${(readTool as any).inspectionRevision}; reply "${(rolloverAsk.reply ?? '').slice(0, 120)}"`,
      extra: { toolCallIds: callIds, approvedElementIds: controller.state().snapshot.approvedElementIds },
    });

    const terminated2 = await controller.liveTerminate();
    assert.equal(terminated2.ok, true, `second GPT-Live termination failed: ${terminated2.error ?? ''}`);
    assert.equal(terminated2.state.live.sessionClosed, true);
    assert.ok(terminated2.state.live.terminatedAt);
    record({
      label: 'D4 clean provider session termination after rollover',
      ok: true,
      detail: `close reason ${terminated2.state.live.closeReason}; session ${terminated2.state.live.sessionId}`,
      extra: {
        closeReason: terminated2.state.live.closeReason,
        sessionClosed: terminated2.state.live.sessionClosed,
        usage: terminated2.state.live.usage,
        metrics: terminated2.state.live.metrics,
      },
    });
  } catch (error) {
    errorForEvidence = error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error);
    throw error;
  } finally {
    try {
      const liveNow = controller.liveState();
      if (liveNow.status === 'connected' || liveNow.status === 'connecting' || liveNow.status === 'closing') {
        await controller.liveTerminate();
      }
    } catch {
      try { await controller.liveDisconnect(); } catch { /* ignore */ }
    }
    const finalLive = controller.liveState();
    const evidence = {
      schemaVersion: 1,
      createdAt: new Date().toISOString(),
      credentialSource: 'OPENAI_API_KEY loaded from /home/mark/.env via node --env-file; value never printed',
      transport: 'primary GPT-Live WebSocket wss://api.openai.com/v1/live/sessions, microphone-free typed input, optional audio response PCM playback',
      models: { live: LIVE_MODEL, backend: BACKEND_MODEL },
      isolatedProduction: {
        id: 'rehearsal-m013',
        revision: 1,
        activationEpoch: 1,
        sessionGeneration: controller.state().snapshot.scope.sessionGeneration,
      },
      pricing: GPT_LIVE_PRICING,
      totalWallMs: Math.round(performance.now() - startMark),
      finalLive: {
        status: finalLive.status,
        sessionId: finalLive.sessionId,
        generation: finalLive.generation,
        sessionClosed: finalLive.sessionClosed,
        closeReason: finalLive.closeReason,
        closeUsage: finalLive.closeUsage,
        terminatedAt: finalLive.terminatedAt,
        usage: finalLive.usage,
        metrics: finalLive.metrics,
        audio: finalLive.audio,
        counters: finalLive.counters,
        toolActivity: finalLive.toolActivity,
        messages: finalLive.messages.map((entry) => ({
          role: entry.role,
          content: entry.content,
          transcript: entry.transcript,
          audioChunks: entry.audioChunks,
          nonSilentAudioChunks: entry.nonSilentAudioChunks,
          latencyMs: entry.latencyMs,
          error: entry.error,
        })),
      },
      finalAudience: audienceSummary(),
      steps,
      error: errorForEvidence,
    };
    await writeFile(EVIDENCE_PATH, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
    console.log(JSON.stringify({
      ok: errorForEvidence === null,
      steps: steps.length,
      evidence: EVIDENCE_PATH,
      usage: finalLive.usage,
      metrics: finalLive.metrics,
      error: errorForEvidence?.split('\n')[0] ?? null,
    }, null, 2));
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
