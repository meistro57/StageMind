import { mountVisual } from '/studio/visual.js';
import {
  buildVisualQualityReport,
  evaluateSpatialExpectations,
  hitTestSpatialPoint,
  measureSpatialScene,
  measureSpatialTimeline,
  waitForSpatialReady,
} from '/studio/spatial.js';
import { runCorrectionProposalEngine } from '/studio/corrections.js';

const $ = (id) => document.getElementById(id);

const topScenario = $('top-scenario');
const topApproval = $('top-approval');
const topStage = $('top-stage');
const topScope = $('top-scope');
const scenarioList = $('scenario-list');
const scenarioMessage = $('scenario-message');
const customScenarioJson = $('custom-scenario-json');
const customScenarioFile = $('custom-scenario-file');
const centerPanel = $('center-panel');
const canvasViewport = $('canvas-viewport');
const canvasStage = $('canvas-stage');
const canvasMount = $('canvas-mount');
const spatialOverlay = $('spatial-overlay');
const gridLayer = $('grid-layer');
const canvasEmpty = $('canvas-empty');
const visibilityBanner = $('visibility-banner');
const canvasDocLabel = $('canvas-doc-label');
const canvasSelectionLabel = $('canvas-selection-label');
const sourceApproved = $('source-approved');
const sourcePending = $('source-pending');
const toggleMotion = $('toggle-motion');
const togglePauseAnimation = $('toggle-pause-animation');
const animationTime = $('animation-time');
const animationTimeLabel = $('animation-time-label');
const sampleAnimation = $('sample-animation');
const zoomLabel = $('zoom-label');
const gridToggle = $('grid-toggle');
const fullscreenCanvas = $('fullscreen-canvas');
const overlayButtons = {
  bboxes: $('overlay-bboxes'),
  centers: $('overlay-centers'),
  ids: $('overlay-ids'),
  rulers: $('overlay-rulers'),
  collisions: $('overlay-collisions'),
  overflow: $('overlay-overflow'),
  dimensions: $('overlay-dimensions'),
};
const inspectorSource = $('inspector-source');
const inspectorDocument = $('inspector-document');
const elementTree = $('element-tree');
const elementProperties = $('element-properties');
const spatialInspector = $('spatial-inspector');
const spatialDiagnostics = $('spatial-diagnostics');
const spatialReportStatus = $('spatial-report-status');
const exportSpatialReport = $('export-spatial-report');
const timelineInterval = $('timeline-interval');
const runTimeline = $('run-timeline');
const timelineStatus = $('timeline-status');
const timelineSummary = $('timeline-summary');
const clearanceInput = $('clearance-input');
const applyClearance = $('apply-clearance');
const freeSpaceSummary = $('free-space-summary');
const hitTestResult = $('hit-test-result');
const qualitySummary = $('quality-summary');
const exportQualityReport = $('export-quality-report');
const inspectDrawing = $('inspect-drawing');
const generateProposals = $('generate-proposals');
const correctionStatus = $('correction-status');
const correctionBeforePreview = $('correction-before-preview');
const correctionAfterPreview = $('correction-after-preview');
const correctionProposals = $('correction-proposals');
const correctionSummary = $('correction-summary');
const correctionExplanation = $('correction-explanation');
const acceptProposal = $('accept-proposal');
const rejectProposal = $('reject-proposal');
const undoCorrection = $('undo-correction');
const exportCorrectionReport = $('export-correction-report');
const correctionMessage = $('correction-message');
const findingsList = $('findings-list');
const stageState = $('stage-state');
const scopeState = $('scope-state');
const approvalState = $('approval-state');
const scenarioStatus = $('scenario-status');
const controlMessage = $('control-message');
const eventHistory = $('event-history');
const patchExamples = $('patch-examples');
const patchJson = $('patch-json');
const patchMessage = $('patch-message');
const patchFindings = $('patch-findings');
const authoringToggle = $('authoring-toggle');
const directToggle = $('direct-toggle');
const draftInspectionToggle = $('draft-inspection-toggle');
const chatPanel = $('chat-panel');
const chatScroll = $('chat-scroll');
const chatProviderBadge = $('chat-provider-badge');
const toggleChat = $('toggle-chat');
const chatProviderStatus = $('chat-provider-status');
const chatProviderSelect = $('chat-provider-select');
const chatModelSelect = $('chat-model-select');
const chatRefreshModels = $('chat-refresh-models');
const chatConversation = $('chat-conversation');
const chatPendingIndicator = $('chat-pending-indicator');
const chatRevisionIndicator = $('chat-revision-indicator');
const chatReferenceIndicator = $('chat-reference-indicator');
const chatToolActivity = $('chat-tool-activity');
const chatToolCount = $('chat-tool-count');
const chatInput = $('chat-input');
const chatSend = $('chat-send');
const chatStop = $('chat-stop');
const chatClear = $('chat-clear');
const chatMessage = $('chat-message');
const chatExamples = $('chat-examples');
const livePanel = $('live-panel');
const liveStatusBadge = $('live-status-badge');
const liveSessionStatus = $('live-session-status');
const liveConnect = $('live-connect');
const liveDisconnect = $('live-disconnect');
const liveTerminate = $('live-terminate');
const liveSpeakToggle = $('live-speak-toggle');
const liveMessage = $('live-message');
const liveMessageCount = $('live-message-count');
const liveTranscript = $('live-transcript');
const liveToolActivity = $('live-tool-activity');
const liveToolCount = $('live-tool-count');
const liveUsage = $('live-usage');
const liveMetrics = $('live-metrics');
const memoryPanel = $('memory-panel');
const memoryStatusBadge = $('memory-status-badge');
const memoryMessage = $('memory-message');
const memoryTitle = $('memory-title');
const memoryTags = $('memory-tags');
const memorySave = $('memory-save');
const memorySaveNew = $('memory-save-new');
const memorySearch = $('memory-search');
const memoryRefresh = $('memory-refresh');
const memoryList = $('memory-list');

let state = null;
let scenarios = [];
let selectedSource = 'approved';
let selectedElementKey = null;
let reducedMotion = false;
let zoom = 1;
let panX = 0;
let panY = 0;
let gridVisible = false;
let svgSize = { width: 1280, height: 400 };
let lastScenarioId = null;
let lastSource = null;
let lastHadDoc = false;
let lastHistoryCount = 0;
let patchInitialized = false;
let lastAutoPatch = '';
let suppressCanvasClick = false;
let drag = null;
let animationPaused = false;
let sampleTimeMs = null;
let deterministicSample = false;
let spatialReport = null;
let spatialReadiness = null;
let spatialLoading = false;
let spatialError = null;
let spatialRenderSeq = 0;
let minimumClearance = 12;
let timelineReport = null;
let timelineLoading = false;
let timelineError = null;
let lastHitTest = null;
let qualityReport = null;
let correctionReport = null;
let correctionSelectedId = null;
let correctionLoading = false;
let correctionError = null;
let correctionAcceptedPendingRevision = null;
let correctionAcceptedBaselineRevision = null;
let correctionBaselineDocument = null;
let providerStatuses = [];
let conversationState = null;
let liveState = null;
let liveSelected = false;
let chatSending = false;
let liveAudioContext = null;
let chatCollapsed = false;
let chatStickToBottom = true;
let chatRenderedOnce = false;
let memoryState = null;
let memorySearchTimer = null;
const chatModelSelections = {};
const CHAT_EXAMPLE_COMMANDS = [
  'Draw a rectangle.',
  'Add a circle.',
  'Draw the solar system.',
  'Show the AI memory diagram.',
  'Move the selected object.',
  'Change its colour.',
  'Undo the last change.',
  'Inspect the drawing.',
  'Clear the canvas.',
];
const overlayState = {
  bboxes: true,
  centers: false,
  ids: false,
  rulers: false,
  collisions: true,
  overflow: true,
  dimensions: true,
};

async function http(path, options = {}) {
  const method = options.method ?? 'GET';
  const init = { method, headers: {} };
  if (method !== 'GET') {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(options.body ?? {});
  }
  const response = await fetch(path, init);
  const data = await response.json().catch(() => ({}));
  return { response, data, ok: response.ok };
}

function setMessage(element, text, tone = '') {
  if (!element) return;
  element.textContent = text ?? '';
  if (tone) element.dataset.tone = tone;
  else delete element.dataset.tone;
}

function formatFindings(findings) {
  if (!Array.isArray(findings) || findings.length === 0) return '';
  return findings.map((finding) => `${finding.code}: ${finding.message}`).join('; ');
}

function responseMessage(data, fallback) {
  if (data && typeof data.message === 'string' && data.message) return data.message;
  if (data && typeof data.error === 'string' && data.error) return data.error;
  const formatted = formatFindings(data?.findings);
  return formatted || fallback;
}

function selectedDocument() {
  if (!state) return null;
  return state.documents?.[selectedSource] ?? null;
}

function selectedRevision() {
  if (!state) return null;
  return selectedSource === 'pending' ? state.snapshot.pendingRevision : state.snapshot.approvedRevision;
}

function sketchComponents(visualDocument) {
  if (!visualDocument) return [];
  return (visualDocument.components ?? []).filter((entry) => entry.kind === 'sketch');
}

function elementKey(componentId, elementId) {
  return `${componentId}:${elementId}`;
}

function flattenDocumentElements(visualDocument) {
  const entries = [];
  const components = sketchComponents(visualDocument);
  components.forEach((component, componentIndex) => {
    const walk = (elements, parentId, depth, basePath) => {
      (Array.isArray(elements) ? elements : []).forEach((element, index) => {
        if (!element || typeof element !== 'object') return;
        const path = `${basePath}[${index}]`;
        entries.push({
          key: elementKey(component.id, element.id),
          componentId: component.id,
          element,
          path,
          parentId,
          depth,
        });
        if (element.kind === 'group' && Array.isArray(element.children)) {
          walk(element.children, element.id, depth + 1, `${path}.children`);
        }
      });
    };
    walk(component.elements ?? [], null, 0, `components[${componentIndex}].elements`);
  });
  return entries;
}

function findElementByKey(visualDocument, key) {
  if (!key) return null;
  const entry = flattenDocumentElements(visualDocument).find((candidate) => candidate.key === key);
  return entry ? entry.element : null;
}

function currentSvg() {
  return canvasMount.querySelector('svg');
}

function createKV(container, entries) {
  container.textContent = '';
  for (const [key, value] of entries) {
    const keyEl = document.createElement('div');
    keyEl.className = 'k';
    keyEl.textContent = key;
    const valueEl = document.createElement('div');
    valueEl.className = 'v';
    valueEl.textContent = value === undefined || value === null ? 'none' : String(value);
    container.append(keyEl, valueEl);
  }
}

function renderScenarioList() {
  scenarioList.textContent = '';
  for (const scenario of scenarios) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `scenario-card${state?.scenario?.id === scenario.id ? ' active' : ''}`;
    const title = document.createElement('div');
    title.className = 'scenario-card-title';
    const titleText = document.createElement('span');
    titleText.textContent = scenario.title;
    const stepBadge = document.createElement('span');
    stepBadge.className = 'badge';
    stepBadge.textContent = `${scenario.stepCount} steps`;
    title.append(titleText, stepBadge);
    const id = document.createElement('div');
    id.className = 'scenario-card-id';
    id.textContent = scenario.id;
    const desc = document.createElement('div');
    desc.className = 'scenario-card-desc';
    desc.textContent = scenario.description;
    const meta = document.createElement('div');
    meta.className = 'scenario-card-steps';
    meta.textContent = scenario.disclaimer ? 'Illustrative - disclaimer attached' : 'Live-canvas scenario';
    button.append(title, id, desc, meta);
    button.addEventListener('click', () => {
      void loadBuiltInScenario(scenario.id);
    });
    scenarioList.appendChild(button);
  }
}

function applyTransform() {
  canvasStage.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`;
  zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
}

function fitCanvas() {
  const rect = canvasViewport.getBoundingClientRect();
  const width = rect.width || 900;
  const height = rect.height || 520;
  if (!svgSize.width || !svgSize.height) return;
  const padding = 36;
  const scale = Math.min((width - padding * 2) / svgSize.width, (height - padding * 2) / svgSize.height);
  zoom = Math.max(0.1, Math.min(4, scale));
  panX = (width - svgSize.width * zoom) / 2;
  panY = (height - svgSize.height * zoom) / 2;
  applyTransform();
  renderOverlay();
}

function setZoom(nextZoom, clientX, clientY) {
  const clamped = Math.max(0.1, Math.min(4, nextZoom));
  if (clamped === zoom) return;
  const rect = canvasViewport.getBoundingClientRect();
  const pointX = clientX !== undefined ? clientX - rect.left : rect.width / 2;
  const pointY = clientY !== undefined ? clientY - rect.top : rect.height / 2;
  const oldZoom = zoom;
  panX = pointX - ((pointX - panX) / oldZoom) * clamped;
  panY = pointY - ((pointY - panY) / oldZoom) * clamped;
  zoom = clamped;
  applyTransform();
  renderOverlay();
}

function highlightSelected() {
  if (!canvasMount) return;
  const groups = canvasMount.querySelectorAll('[data-sketch-id]');
  for (const group of groups) {
    const componentEl = group.closest ? group.closest('[data-component-id]') : null;
    const componentId = componentEl ? componentEl.getAttribute('data-component-id') : null;
    const id = group.getAttribute('data-sketch-id') || '';
    const key = elementKey(componentId || '', id);
    if (selectedElementKey && key === selectedElementKey) group.classList.add('sketch-selected');
    else group.classList.remove('sketch-selected');
  }
}

function svgCreate(tagName, attributes = {}) {
  const element = document.createElementNS('http://www.w3.org/2000/svg', tagName);
  for (const [name, value] of Object.entries(attributes)) {
    if (value !== undefined && value !== null) element.setAttribute(name, String(value));
  }
  return element;
}

function renderOverlay() {
  if (!spatialOverlay) return;
  spatialOverlay.textContent = '';
  if (!spatialReport || !selectedDocument()) return;
  const width = svgSize.width || spatialReport.document.width || 1280;
  const height = svgSize.height || spatialReport.document.height || 400;
  spatialOverlay.setAttribute('width', String(width));
  spatialOverlay.setAttribute('height', String(height));
  spatialOverlay.setAttribute('viewBox', `0 0 ${width} ${height}`);
  spatialOverlay.style.width = `${width}px`;
  spatialOverlay.style.height = `${height}px`;
  spatialOverlay.style.pointerEvents = 'none';

  const elements = (spatialReport.elements ?? []).filter((entry) => entry.document && entry.confidence !== 'unsupported');
  const selected = elements.find((entry) => entry.key === selectedElementKey) || null;
  const labelSize = Math.max(8, Math.min(22, 12 / Math.max(zoom || 1, 0.15)));
  const strokeBase = {
    'vector-effect': 'non-scaling-stroke',
    'pointer-events': 'none',
  };

  if (overlayState.bboxes) {
    for (const element of elements) {
      const box = element.document;
      const rect = svgCreate('rect', {
        x: box.x,
        y: box.y,
        width: box.width,
        height: box.height,
        fill: 'none',
        stroke: element.kind === 'group' ? '#67d7c4' : '#5b8cff',
        'stroke-width': 1,
        'stroke-dasharray': element.kind === 'group' ? '4 3' : undefined,
        opacity: 0.85,
        'data-overlay': 'bbox',
        ...strokeBase,
      });
      spatialOverlay.appendChild(rect);
    }
  }

  if (overlayState.centers) {
    for (const element of elements) {
      const center = element.document.center;
      const size = 5 / Math.max(zoom || 1, 0.2);
      const circle = svgCreate('circle', {
        cx: center.x,
        cy: center.y,
        r: Math.max(2, size),
        fill: '#ffd166',
        stroke: '#0b0d12',
        'stroke-width': 1,
        'data-overlay': 'center',
        ...strokeBase,
      });
      spatialOverlay.appendChild(circle);
      spatialOverlay.appendChild(svgCreate('line', {
        x1: center.x - size * 1.8,
        y1: center.y,
        x2: center.x + size * 1.8,
        y2: center.y,
        stroke: '#ffd166',
        'stroke-width': 1,
        'data-overlay': 'center',
        ...strokeBase,
      }));
      spatialOverlay.appendChild(svgCreate('line', {
        x1: center.x,
        y1: center.y - size * 1.8,
        x2: center.x,
        y2: center.y + size * 1.8,
        stroke: '#ffd166',
        'stroke-width': 1,
        'data-overlay': 'center',
        ...strokeBase,
      }));
    }
  }

  if (overlayState.ids) {
    for (const element of elements) {
      const box = element.document;
      const label = svgCreate('text', {
        x: box.x + 3,
        y: Math.max(labelSize + 2, box.y - 3),
        fill: '#e7efff',
        stroke: '#070a10',
        'stroke-width': 3,
        'paint-order': 'stroke',
        'font-family': 'monospace',
        'font-size': labelSize,
        'data-overlay': 'id',
      });
      label.textContent = element.id;
      spatialOverlay.appendChild(label);
    }
  }

  if (overlayState.rulers) {
    const step = width > 2000 ? 200 : width > 800 ? 100 : 50;
    const rulerTop = [];
    for (let x = 0; x <= width; x += step) {
      const tick = svgCreate('line', {
        x1: x,
        y1: 0,
        x2: x,
        y2: 9,
        stroke: '#8fa8d8',
        'stroke-width': 1,
        'data-overlay': 'ruler',
        ...strokeBase,
      });
      spatialOverlay.appendChild(tick);
      if (x < width) {
        const label = svgCreate('text', {
          x: x + 2,
          y: labelSize + 2,
          fill: '#a8bbdf',
          'font-family': 'monospace',
          'font-size': labelSize * 0.82,
          'data-overlay': 'ruler',
        });
        label.textContent = String(x);
        spatialOverlay.appendChild(label);
      }
    }
    spatialOverlay.appendChild(svgCreate('line', {
      x1: 0,
      y1: 0,
      x2: width,
      y2: 0,
      stroke: '#8fa8d8',
      'stroke-width': 1,
      'data-overlay': 'ruler',
      ...strokeBase,
    }));
    for (let y = 0; y <= height; y += step) {
      spatialOverlay.appendChild(svgCreate('line', {
        x1: 0,
        y1: y,
        x2: 9,
        y2: y,
        stroke: '#8fa8d8',
        'stroke-width': 1,
        'data-overlay': 'ruler',
        ...strokeBase,
      }));
      if (y > 0 && y < height) {
        const label = svgCreate('text', {
          x: 11,
          y: y - 2,
          fill: '#a8bbdf',
          'font-family': 'monospace',
          'font-size': labelSize * 0.82,
          'data-overlay': 'ruler',
        });
        label.textContent = String(y);
        spatialOverlay.appendChild(label);
      }
    }
    spatialOverlay.appendChild(svgCreate('line', {
      x1: 0,
      y1: 0,
      x2: 0,
      y2: height,
      stroke: '#8fa8d8',
      'stroke-width': 1,
      'data-overlay': 'ruler',
      ...strokeBase,
    }));
    void rulerTop;
  }

  if (overlayState.collisions) {
    for (const relationship of spatialReport.relationships ?? []) {
      if (!['text-to-text-overlap', 'text-to-object-overlap', 'object-overlap'].includes(relationship.type)) continue;
      const overlap = relationship.overlapBox;
      if (!overlap) continue;
      spatialOverlay.appendChild(svgCreate('rect', {
        x: overlap.x,
        y: overlap.y,
        width: overlap.width,
        height: overlap.height,
        fill: 'rgba(229, 72, 77, 0.18)',
        stroke: '#e5484d',
        'stroke-width': 1.5,
        'stroke-dasharray': '5 3',
        'data-overlay': 'collision',
        ...strokeBase,
      }));
    }
  }

  if (overlayState.overflow) {
    const overflowCodes = new Set([
      'spatial.viewport-clipping',
      'spatial.document-overflow',
      'spatial.artboard-overflow',
      'spatial.transformed-group-overflow',
      'spatial.text-overflow',
      'spatial.stroke-extent-overflow',
    ]);
    const seen = new Set();
    for (const finding of spatialReport.diagnostics ?? []) {
      if (!overflowCodes.has(finding.code) || !finding.elementKey) continue;
      const element = elements.find((entry) => entry.key === finding.elementKey);
      if (!element || seen.has(element.key)) continue;
      seen.add(element.key);
      const box = element.document;
      spatialOverlay.appendChild(svgCreate('rect', {
        x: box.x - 2,
        y: box.y - 2,
        width: box.width + 4,
        height: box.height + 4,
        fill: 'none',
        stroke: '#f08c2e',
        'stroke-width': 1.5,
        'stroke-dasharray': '3 2',
        'data-overlay': 'overflow',
        ...strokeBase,
      }));
      const label = svgCreate('text', {
        x: box.x + 3,
        y: box.y + box.height + labelSize,
        fill: '#ffb86c',
        stroke: '#070a10',
        'stroke-width': 3,
        'paint-order': 'stroke',
        'font-family': 'monospace',
        'font-size': labelSize * 0.82,
        'data-overlay': 'overflow',
      });
      label.textContent = 'overflow';
      spatialOverlay.appendChild(label);
    }
  }

  if (overlayState.dimensions && selected) {
    const box = selected.document;
    spatialOverlay.appendChild(svgCreate('rect', {
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      fill: 'rgba(103, 215, 196, 0.08)',
      stroke: '#67d7c4',
      'stroke-width': 2,
      'data-overlay': 'selected-dimensions',
      ...strokeBase,
    }));
    const widthLabel = svgCreate('text', {
      x: box.x + box.width / 2,
      y: box.y + box.height + labelSize + 2,
      'text-anchor': 'middle',
      fill: '#9af2e3',
      stroke: '#070a10',
      'stroke-width': 3,
      'paint-order': 'stroke',
      'font-family': 'monospace',
      'font-size': labelSize,
      'data-overlay': 'selected-dimensions',
    });
    widthLabel.textContent = `W ${selected.width}`;
    spatialOverlay.appendChild(widthLabel);
    const heightLabel = svgCreate('text', {
      x: box.x + box.width + 4,
      y: box.y + box.height / 2,
      fill: '#9af2e3',
      stroke: '#070a10',
      'stroke-width': 3,
      'paint-order': 'stroke',
      'font-family': 'monospace',
      'font-size': labelSize,
      'data-overlay': 'selected-dimensions',
    });
    heightLabel.textContent = `H ${selected.height}`;
    spatialOverlay.appendChild(heightLabel);
  }
}

async function updateSpatialMeasurement() {
  const seq = ++spatialRenderSeq;
  const visualDocument = selectedDocument();
  const svg = currentSvg();
  if (!visualDocument || !svg) {
    spatialReport = null;
    spatialLoading = false;
    spatialError = null;
    renderSpatialInspector();
    renderSpatialDiagnostics();
    updateSpatialReportStatus();
    renderTimelinePanel();
    renderFreeSpaceInspector();
    refreshQualityReport();
    renderCorrectionPanel();
    return;
  }
  spatialLoading = true;
  spatialError = null;
  renderSpatialInspector();
  renderSpatialDiagnostics();
  updateSpatialReportStatus();
  renderTimelinePanel();
  renderFreeSpaceInspector();
  refreshQualityReport();
  try {
    const readiness = await waitForSpatialReady(document);
    if (seq !== spatialRenderSeq) return;
    const liveSvg = currentSvg();
    if (!liveSvg || liveSvg !== svg || !liveSvg.isConnected) return;
    spatialReadiness = readiness;
    const report = measureSpatialScene(liveSvg, visualDocument, {
      revision: selectedRevision(),
      source: selectedSource,
      reducedMotion,
      paused: animationPaused,
      ...(sampleTimeMs !== null ? { sampleTimeMs } : {}),
      deterministicSample,
      readiness,
      minimumClearance,
    });
    if (seq !== spatialRenderSeq) return;
    spatialReport = report;
    spatialLoading = false;
    spatialError = null;
    renderSpatialInspector();
    renderSpatialDiagnostics();
    updateSpatialReportStatus();
    renderOverlay();
    renderTimelinePanel();
    renderFreeSpaceInspector();
    refreshQualityReport();
    renderCorrectionPanel();
  } catch (error) {
    if (seq !== spatialRenderSeq) return;
    spatialLoading = false;
    spatialError = error instanceof Error ? error.message : String(error);
    spatialReport = null;
    renderSpatialInspector();
    renderSpatialDiagnostics();
    updateSpatialReportStatus();
    renderOverlay();
    renderTimelinePanel();
    renderFreeSpaceInspector();
    refreshQualityReport();
    renderCorrectionPanel();
  }
}

function renderSpatialInspector() {
  if (!spatialInspector) return;
  spatialInspector.textContent = '';
  if (spatialLoading) {
    const loading = document.createElement('div');
    loading.className = 'findings-empty';
    loading.textContent = 'Measuring native SVG geometry...';
    spatialInspector.appendChild(loading);
    return;
  }
  if (!spatialReport) {
    const empty = document.createElement('div');
    empty.className = 'findings-empty';
    empty.textContent = spatialError ? `Spatial measurement failed: ${spatialError}` : 'No spatial report for the current document.';
    spatialInspector.appendChild(empty);
    return;
  }
  const selected = (spatialReport.elements ?? []).find((entry) => entry.key === selectedElementKey);
  if (!selected) {
    const empty = document.createElement('div');
    empty.className = 'findings-empty';
    empty.textContent = 'Select an element in the hierarchy or canvas to inspect its spatial geometry.';
    spatialInspector.appendChild(empty);
    return;
  }
  const local = selected.local;
  const docBox = selected.document;
  const view = selected.viewport;
  const parentHierarchy = selected.ancestors.length > 0
    ? selected.ancestors.map((ancestor) => `${ancestor.kind} ${ancestor.id}`).join(' > ')
    : 'none (top-level)';
  const edges = selected.distanceToArtboardEdges;
  const sketchEdges = selected.distanceToSketchArtboardEdges;
  const nearby = selected.nearby.length > 0
    ? selected.nearby.map((entry) => `${entry.id} (${entry.distance})`).join(', ')
    : 'none within proximity threshold';
  const overlapTypes = new Set(['text-to-text-overlap', 'text-to-object-overlap', 'object-overlap']);
  const overlaps = (spatialReport.relationships ?? [])
    .filter((relationship) => overlapTypes.has(relationship.type))
    .filter((relationship) => [relationship.aKey, relationship.bKey, relationship.textKey, relationship.objectKey].includes(selected.key))
    .map((relationship) => {
      const other = relationship.aKey === selected.key ? relationship.bId
        : relationship.bKey === selected.key ? relationship.aId
          : relationship.textKey === selected.key ? relationship.objectId
            : relationship.textId;
      return `${relationship.type} with ${other}`;
    });
  const associations = (spatialReport.relationships ?? [])
    .filter((relationship) => ['contains', 'parent-child'].includes(relationship.type))
    .filter((relationship) => [relationship.containerKey, relationship.containedKey, relationship.parentKey, relationship.childKey].includes(selected.key))
    .map((relationship) => relationship.type === 'contains'
      ? `${relationship.containerId} contains ${relationship.containedId} (intentional: ${relationship.intentionalContainment})`
      : `${relationship.parentId} parent of ${relationship.childId}`);
  const limitations = selected.limitations.length > 0 ? selected.limitations.join(' ') : 'none';
  createKV(spatialInspector, [
    ['ID', selected.id],
    ['Primitive type', selected.kind],
    ['Component', selected.componentId],
    ['Local x / y / w / h', local ? `${local.x}, ${local.y}, ${local.width} x ${local.height}` : 'unavailable'],
    ['Transformed x / y / w / h', `${docBox.x}, ${docBox.y}, ${docBox.width} x ${docBox.height}`],
    ['Viewport x / y / w / h', view ? `${view.x}, ${view.y}, ${view.width} x ${view.height}` : 'unavailable'],
    ['Width x height', `${selected.width} x ${selected.height}`],
    ['Centre point', `${selected.center.x}, ${selected.center.y}`],
    ['Parent hierarchy', parentHierarchy],
    ['Distance to artboard edges', edges ? `L ${edges.left} / T ${edges.top} / R ${edges.right} / B ${edges.bottom}` : 'unavailable'],
    ['Distance to sketch edges', sketchEdges ? `L ${sketchEdges.left} / T ${sketchEdges.top} / R ${sketchEdges.right} / B ${sketchEdges.bottom}` : 'not a sketch element'],
    ['Nearby objects', nearby],
    ['Potential overlaps', overlaps.length > 0 ? overlaps.join('; ') : 'none'],
    ['Containment / hierarchy', associations.length > 0 ? associations.join('; ') : 'none'],
    ['Text metrics', selected.text ? `${selected.text.fontSize}px ${selected.text.anchor}; bbox ${selected.text.bboxWidth} x ${selected.text.bboxHeight}; advance ${selected.text.computedTextLength ?? 'unavailable'}` : 'not a text element'],
    ['Stroke extent', selected.stroke ? (selected.stroke.hasStroke ? `width ${selected.stroke.width}; adjusted bounds are approximate` : 'no stroke') : 'not applicable'],
    ['Measurement confidence', selected.confidence],
    ['Limitations', limitations],
  ]);
}

function renderSpatialDiagnostics() {
  if (!spatialDiagnostics) return;
  spatialDiagnostics.textContent = '';
  if (spatialLoading) {
    const item = document.createElement('div');
    item.className = 'findings-empty';
    item.textContent = 'Measuring spatial diagnostics...';
    spatialDiagnostics.appendChild(item);
    return;
  }
  if (spatialError) {
    const item = document.createElement('div');
    item.className = 'finding-item warning';
    item.textContent = spatialError;
    spatialDiagnostics.appendChild(item);
    return;
  }
  const diagnostics = spatialReport?.diagnostics ?? [];
  if (diagnostics.length === 0) {
    const item = document.createElement('div');
    item.className = 'findings-empty';
    item.textContent = spatialReport ? 'No spatial diagnostics in the current frame.' : 'No spatial report available.';
    spatialDiagnostics.appendChild(item);
    return;
  }
  for (const diagnostic of diagnostics) {
    const item = document.createElement('div');
    item.className = `finding-item ${diagnostic.severity === 'info' ? 'info' : 'warning'}`;
    const code = document.createElement('code');
    code.textContent = diagnostic.code;
    item.append(code, document.createTextNode(` ${diagnostic.message}`));
    spatialDiagnostics.appendChild(item);
  }
}

function updateSpatialReportStatus() {
  if (!spatialReportStatus) return;
  if (exportSpatialReport) exportSpatialReport.disabled = !spatialReport;
  if (spatialLoading) {
    spatialReportStatus.textContent = 'Measuring native SVG geometry...';
    return;
  }
  if (spatialError) {
    spatialReportStatus.textContent = `Spatial measurement failed: ${spatialError}`;
    return;
  }
  if (!spatialReport) {
    spatialReportStatus.textContent = 'Waiting for a mounted drawing.';
    return;
  }
  const summary = spatialReport.measurement.confidenceSummary;
  const animation = spatialReport.animation;
  const animationState = animation.hasAnimation
    ? animation.deterministicSample
      ? `sampled ${animation.sampleTimeMs} ms`
      : animation.paused
        ? 'paused'
        : 'live frame'
    : 'no active animation';
  spatialReportStatus.textContent = `Report v${spatialReport.schemaVersion} - ${spatialReport.document.source ?? 'unknown'} r${spatialReport.document.revision ?? '?'} - ${summary.measuredElements} measured, ${summary.approximateElements} approximate, ${summary.unsupportedElements} unsupported - ${spatialReport.diagnostics.length} finding(s) - ${animation.mode} (${animationState})${spatialReadiness ? ' - fonts ' + spatialReadiness.fontsStatus : ''}`;
}

function updateAnimationControls() {
  const svg = currentSvg();
  const hasAnimation = Boolean(svg && svg.querySelector('animate,animateTransform,animateMotion'));
  const disabled = reducedMotion || !svg || !hasAnimation;
  if (togglePauseAnimation) {
    togglePauseAnimation.disabled = disabled;
    togglePauseAnimation.textContent = animationPaused ? 'Resume' : 'Pause';
  }
  if (sampleAnimation) sampleAnimation.disabled = disabled;
  if (animationTime) animationTime.disabled = disabled;
  if (animationTimeLabel) animationTimeLabel.textContent = `${animationTime ? animationTime.value : 0} ms`;
}

function toggleAnimationPause() {
  const svg = currentSvg();
  if (!svg || reducedMotion) return;
  try {
    if (typeof svg.animationsPaused === 'function' && svg.animationsPaused()) {
      if (typeof svg.unpauseAnimations === 'function') svg.unpauseAnimations();
      animationPaused = false;
      sampleTimeMs = null;
      deterministicSample = false;
    } else if (typeof svg.pauseAnimations === 'function') {
      svg.pauseAnimations();
      animationPaused = true;
    }
  } catch (error) {
    setMessage(controlMessage, `Animation control unavailable: ${error instanceof Error ? error.message : String(error)}`, 'error');
    return;
  }
  updateAnimationControls();
  void updateSpatialMeasurement();
}

function sampleAnimationAt(timeMs) {
  const svg = currentSvg();
  if (!svg || reducedMotion) return;
  const clamped = Math.max(0, Math.min(5000, Number.isFinite(timeMs) ? timeMs : 0));
  try {
    if (typeof svg.pauseAnimations === 'function') svg.pauseAnimations();
    if (typeof svg.setCurrentTime === 'function') svg.setCurrentTime(clamped / 1000);
  } catch (error) {
    setMessage(controlMessage, `Deterministic sampling unavailable: ${error instanceof Error ? error.message : String(error)}`, 'error');
    return;
  }
  animationPaused = true;
  sampleTimeMs = clamped;
  deterministicSample = true;
  if (animationTime) animationTime.value = String(clamped);
  updateAnimationControls();
  void updateSpatialMeasurement();
}

function downloadSpatialReport() {
  if (!spatialReport) {
    setMessage(controlMessage, 'No spatial report is available for the current document.', 'error');
    return;
  }
  const filename = `spatial-report-${state?.scenario?.id ?? 'scenario'}-${selectedSource}-r${selectedRevision() ?? 0}.json`;
  const payload = {
    ...spatialReport,
    ...(timelineReport ? { timeline: timelineReport } : {}),
    ...(lastHitTest ? { hitTest: lastHitTest } : {}),
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
  setMessage(controlMessage, `Exported ${filename}.`, 'ok');
}

function renderTimelinePanel() {
  if (!timelineStatus || !timelineSummary) return;
  if (runTimeline) runTimeline.disabled = !spatialReport || spatialLoading || timelineLoading;
  if (timelineLoading) {
    timelineStatus.textContent = 'Sampling deterministic animation frames...';
    timelineSummary.textContent = '';
    return;
  }
  if (timelineError) {
    timelineStatus.textContent = `Timeline inspection failed: ${timelineError}`;
    timelineSummary.textContent = '';
    return;
  }
  if (!spatialReport) {
    timelineStatus.textContent = 'No mounted drawing for timeline inspection.';
    timelineSummary.textContent = '';
    return;
  }
  if (!timelineReport) {
    timelineStatus.textContent = 'No multi-frame sample yet. Run timeline to inspect start, intermediate and final frames.';
    timelineSummary.textContent = '';
    return;
  }
  const sampling = timelineReport.sampling;
  timelineStatus.textContent = `Sampled ${sampling.sampleCount} frame(s) across ${sampling.durationMs} ms (requested ${sampling.requestedIntervalMs} ms, effective ${sampling.effectiveIntervalMs} ms). Coverage: sampled, not mathematically guaranteed.`;
  createKV(timelineSummary, [
    ['Sample times', sampling.sampleTimesMs.join(', ') + ' ms'],
    ['Coverage', `${sampling.coverage.type}; guaranteed: ${sampling.coverage.mathematicallyGuaranteed}`],
    ['Scale-origin candidates', timelineReport.scaleOriginDisplacements.map((entry) => entry.id).join(', ') || 'none'],
    ['Time-indexed collisions', timelineReport.timeIndexedCollisions.length > 0 ? timelineReport.timeIndexedCollisions.map((entry) => `${entry.aId || entry.textId}/${entry.bId || entry.objectId}@${entry.sampleCount}`).join('; ') : 'none'],
    ['Separation changes', timelineReport.textObjectSeparationChanges.length > 0 ? `${timelineReport.textObjectSeparationChanges.length} pair(s), max ${timelineReport.textObjectSeparationChanges[0].maxChange}` : 'none'],
    ['Frames compressed', sampling.framesCompressed],
  ]);
}

async function runTimelineInspection() {
  const svg = currentSvg();
  const visualDocument = selectedDocument();
  if (!svg || !visualDocument) return;
  const seq = spatialRenderSeq;
  const intervalRaw = Number(timelineInterval?.value);
  const intervalMs = Number.isFinite(intervalRaw) ? Math.max(25, Math.min(5000, intervalRaw)) : 250;
  if (timelineInterval) timelineInterval.value = String(Math.round(intervalMs));
  timelineLoading = true;
  timelineError = null;
  renderTimelinePanel();
  try {
    const report = await measureSpatialTimeline(svg, visualDocument, {
      revision: selectedRevision(),
      source: selectedSource,
      reducedMotion,
      intervalMs,
      maxFrames: 24,
      minimumClearance,
    });
    if (seq !== spatialRenderSeq || currentSvg() !== svg) return;
    timelineReport = report;
    timelineLoading = false;
    timelineError = null;
    renderTimelinePanel();
    renderFreeSpaceInspector();
    refreshQualityReport();
    setMessage(controlMessage, `Sampled ${report.sampling.sampleCount} deterministic timeline frame(s) across ${report.sampling.durationMs} ms.`, 'ok');
  } catch (error) {
    if (seq !== spatialRenderSeq) return;
    timelineLoading = false;
    timelineError = error instanceof Error ? error.message : String(error);
    renderTimelinePanel();
    setMessage(controlMessage, `Timeline inspection failed: ${timelineError}`, 'error');
  }
}

function renderFreeSpaceInspector() {
  if (!freeSpaceSummary || !hitTestResult) return;
  freeSpaceSummary.textContent = '';
  hitTestResult.textContent = '';
  if (spatialLoading) {
    const loading = document.createElement('div');
    loading.className = 'findings-empty';
    loading.textContent = 'Measuring free space...';
    freeSpaceSummary.appendChild(loading);
  } else if (!spatialReport?.freeSpace) {
    const empty = document.createElement('div');
    empty.className = 'findings-empty';
    empty.textContent = 'No free-space report for the current document.';
    freeSpaceSummary.appendChild(empty);
  } else {
    const free = spatialReport.freeSpace;
    const suggestions = free.suggestedLabelRegions ?? [];
    createKV(freeSpaceSummary, [
      ['Approximate', `${free.approximate} (${free.method})`],
      ['Minimum clearance', free.minimumClearance],
      ['Grid', `${free.grid.columns} x ${free.grid.rowCount} cells @ ${free.grid.cellSize}, ${Math.round(free.grid.blockedRatio * 100)}% blocked`],
      ['Candidate regions', `${free.candidateEmptyRegions.length}`],
      ['Suggested label regions', suggestions.length > 0 ? suggestions.map((region) => `${region.bbox.x},${region.bbox.y} ${region.bbox.width}x${region.bbox.height}`).join('; ') : 'none fitting minimum label size'],
    ]);
  }
  if (lastHitTest) {
    const hit = lastHitTest;
    createKV(hitTestResult, [
      ['Hit test point', `${hit.point.document.x}, ${hit.point.document.y} (document)`],
      ['Top candidate', hit.topCandidate ? `${hit.topCandidate.kind} ${hit.topCandidate.id} [${hit.topCandidate.componentId}]` : 'none'],
      ['All candidates', hit.hits.length > 0 ? hit.hits.map((entry) => entry.id).join(', ') : 'none'],
      ['Nearest object', hit.nearestObject ? `${hit.nearestObject.id} at ${hit.nearestObject.distance}${hit.nearestObject.inside ? ' (inside bbox)' : ''}` : 'none'],
      ['Approximation', 'Bounding-box candidate hit test; exact shape intersection is not established.'],
    ]);
  } else {
    const empty = document.createElement('div');
    empty.className = 'findings-empty';
    empty.textContent = 'Click the canvas to run a point hit test and nearest-object query.';
    hitTestResult.appendChild(empty);
  }
}

function refreshQualityReport() {
  if (!spatialReport) {
    qualityReport = null;
    renderQualitySummary();
    return;
  }
  qualityReport = buildVisualQualityReport(spatialReport, {
    timelineReport,
    expectationsReport: null,
    hitTest: lastHitTest,
  });
  renderQualitySummary();
}

function renderQualitySummary() {
  if (!qualitySummary) return;
  if (exportQualityReport) exportQualityReport.disabled = !qualityReport;
  if (!qualityReport) {
    qualitySummary.textContent = 'No quality report built.';
    return;
  }
  const summary = qualityReport.summary;
  const counts = summary.counts;
  qualitySummary.textContent = `Status ${summary.status.toUpperCase()} - geometry ${counts.geometryFindings}, boundary ${counts.boundaryViolations}, animation ${counts.animationFindings}, collisions ${counts.potentialCollisions}, placement ${counts.suggestedLabelRegions}, semantic ${counts.semanticFailed} failed / ${counts.semanticPassed} passed, actions ${counts.suggestedActions}.`;
}

function downloadQualityReport() {
  if (!qualityReport) {
    setMessage(controlMessage, 'No visual quality report is available for the current document.', 'error');
    return;
  }
  const filename = `visual-quality-report-${state?.scenario?.id ?? 'scenario'}-${selectedSource}-r${selectedRevision() ?? 0}.json`;
  const blob = new Blob([JSON.stringify(qualityReport, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
  setMessage(controlMessage, `Exported ${filename}.`, 'ok');
}


function ensureCorrectionMeasureHost() {
  let host = document.getElementById('correction-measure-host');
  if (!host) {
    host = document.createElement('div');
    host.id = 'correction-measure-host';
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText = 'position:fixed;left:-200000px;top:0;width:1600px;height:1200px;overflow:hidden;opacity:0;pointer-events:none;';
    document.body.appendChild(host);
  }
  return host;
}

async function simulateCorrectionCandidate(candidate) {
  const { data, ok } = await http('/api/studio/corrections/simulate', {
    method: 'POST',
    body: candidate.patchEnvelope,
  });
  return {
    ok: ok && data.ok !== false,
    message: responseMessage(data, 'Candidate simulation rejected.'),
    findings: Array.isArray(data.findings) ? data.findings : [],
    resultingDocument: data.resultingDocument ?? null,
    beforeSnapshot: data.beforeSnapshot ?? null,
    snapshot: data.snapshot ?? null,
  };
}

async function measureCorrectionCandidateDocument(visualDocument, candidate, baseline) {
  const host = ensureCorrectionMeasureHost();
  host.textContent = '';
  const mount = document.createElement('div');
  host.appendChild(mount);
  let svg = null;
  try {
    svg = mountVisual(mount, visualDocument, { reducedMotion: false });
    if (!svg) throw new Error('Candidate document could not be mounted.');
    const readiness = await waitForSpatialReady(document);
    const revision = candidate?.simulation?.snapshot?.pendingRevision ?? candidate?.patchEnvelope?.baseRevision ?? baseline.baseRevision;
    const spatial = measureSpatialScene(svg, visualDocument, {
      revision,
      source: 'correction-candidate',
      reducedMotion: false,
      readiness,
      minimumClearance,
    });
    let timeline = null;
    if (baseline.timelineReport) {
      try {
        timeline = await measureSpatialTimeline(svg, visualDocument, {
          revision,
          source: 'correction-candidate',
          reducedMotion: false,
          intervalMs: baseline.timelineReport.sampling?.requestedIntervalMs ?? 250,
          maxFrames: baseline.timelineReport.sampling?.maxFrames ?? 24,
          minimumClearance,
          readiness,
        });
      } catch {
        timeline = null;
      }
    }
    const expectationsReport = timeline && Array.isArray(baseline.expectations) && baseline.expectations.length > 0
      ? evaluateSpatialExpectations(timeline, baseline.expectations, { source: 'correction-candidate' })
      : null;
    const quality = buildVisualQualityReport(spatial, {
      timelineReport: timeline,
      expectationsReport,
      hitTest: null,
    });
    return {
      document: visualDocument,
      spatialReport: spatial,
      timelineReport: timeline,
      expectationsReport,
      qualityReport: quality,
    };
  } finally {
    host.textContent = '';
  }
}

function currentCorrectionProposalId() {
  return correctionSelectedId || correctionReport?.selectedProposalId || null;
}

function selectedCorrectionProposal() {
  if (!correctionReport) return null;
  const id = currentCorrectionProposalId();
  if (!id) return null;
  const found = (correctionReport.proposals ?? []).find((proposal) => proposal.id === id);
  if (!found) return null;
  const candidateRecord = (correctionReport.candidates ?? []).find((candidate) => candidate.id === id);
  const previewProposal = correctionReport.selectedProposal?.id === id ? correctionReport.selectedProposal : null;
  return {
    ...found,
    beforePreviewDocument: previewProposal?.beforePreviewDocument || correctionReport.selectedProposal?.beforePreviewDocument || correctionBaselineDocument || null,
    afterPreviewDocument: candidateRecord?.measurementDocument || previewProposal?.afterPreviewDocument || null,
  };
}

function correctionReportForExport() {
  if (!correctionReport) return null;
  const copy = JSON.parse(JSON.stringify(correctionReport));
  for (const candidate of copy.candidates ?? []) delete candidate.measurementDocument;
  if (copy.selectedProposal) {
    delete copy.selectedProposal.beforePreviewDocument;
    delete copy.selectedProposal.afterPreviewDocument;
  }
  return copy;
}

function renderCorrectionPreviews() {
  if (!correctionBeforePreview || !correctionAfterPreview) return;
  const proposal = selectedCorrectionProposal();
  const beforeDocument = proposal?.beforePreviewDocument || correctionBaselineDocument || selectedDocument();
  const afterDocument = proposal?.afterPreviewDocument || null;
  correctionBeforePreview.textContent = '';
  if (beforeDocument) mountVisual(correctionBeforePreview, beforeDocument, { reducedMotion: true });
  else {
    const empty = document.createElement('div');
    empty.className = 'findings-empty';
    empty.textContent = 'No baseline drawing.';
    correctionBeforePreview.appendChild(empty);
  }
  correctionAfterPreview.textContent = '';
  if (afterDocument) mountVisual(correctionAfterPreview, afterDocument, { reducedMotion: true });
  else {
    const empty = document.createElement('div');
    empty.className = 'findings-empty';
    empty.textContent = correctionLoading ? 'Evaluating candidates...' : 'No selected proposal preview.';
    correctionAfterPreview.appendChild(empty);
  }
}

function renderCorrectionPanel() {
  if (!correctionStatus) return;
  const canInspect = Boolean(selectedDocument()) && !spatialLoading;
  const canGenerate = Boolean(state?.documents?.approved) && state?.snapshot?.pendingRevision === null && !spatialLoading && !correctionLoading;
  const proposal = selectedCorrectionProposal();
  if (inspectDrawing) inspectDrawing.disabled = !canInspect;
  if (generateProposals) generateProposals.disabled = !canGenerate;
  if (acceptProposal) acceptProposal.disabled = !proposal || correctionLoading || state?.snapshot?.pendingRevision !== null;
  if (rejectProposal) rejectProposal.disabled = !proposal || correctionLoading;
  if (undoCorrection) undoCorrection.disabled = correctionLoading || (correctionAcceptedPendingRevision === null && !correctionReport);
  if (exportCorrectionReport) exportCorrectionReport.disabled = !correctionReport;

  if (!correctionStatus) return;
  if (correctionLoading) {
    correctionStatus.textContent = 'Running bounded inspection and correction loop on isolated copies...';
  } else if (correctionError) {
    correctionStatus.textContent = `Correction engine failed: ${correctionError}`;
  } else if (!correctionReport) {
    correctionStatus.textContent = 'No correction proposals yet. Inspect the drawing, then generate bounded proposals.';
  } else {
    const generation = correctionReport.generation;
    correctionStatus.textContent = `Report v${correctionReport.schemaVersion} - ${correctionReport.status} - ${generation.generatedCount} generated, ${generation.acceptedCount} accepted, ${generation.rejectedCount} rejected, ${generation.iterationsUsed} iteration(s) - automatic publication: ${correctionReport.acceptance?.automaticPublication === true}`;
  }

  if (correctionProposals) {
    correctionProposals.textContent = '';
    const proposals = correctionReport?.proposals ?? [];
    if (proposals.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'findings-empty';
      empty.textContent = correctionReport
        ? 'No safe improvement proposal survived acceptance rules; see unresolved findings.'
        : 'No proposals generated.';
      correctionProposals.appendChild(empty);
    } else {
      for (const entry of proposals) {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = `proposal-item${entry.id === currentCorrectionProposalId() ? ' selected' : ''}`;
        item.dataset.proposalId = entry.id;
        const rank = document.createElement('span');
        rank.className = 'proposal-rank';
        rank.textContent = `#${entry.rank}`;
        const label = document.createElement('span');
        label.textContent = `${entry.type}: ${entry.title}`;
        item.append(rank, label);
        item.addEventListener('click', () => {
          correctionSelectedId = entry.id;
          if (correctionReport) correctionReport.selectedProposalId = entry.id;
          renderCorrectionPanel();
        });
        correctionProposals.appendChild(item);
      }
    }
  }

  renderCorrectionPreviews();

  if (correctionSummary) {
    if (!correctionReport) {
      correctionSummary.textContent = '';
    } else if (proposal) {
      const decisions = (correctionReport.operatorDecisions ?? []).filter((decision) => decision.proposalId === proposal.id);
      const lastDecision = decisions.length > 0 ? decisions[decisions.length - 1] : null;
      createKV(correctionSummary, [
        ['Status', correctionReport.status],
        ['Selected proposal', `${proposal.id} (rank ${proposal.rank})`],
        ['Type', proposal.type],
        ['Findings resolved', proposal.resolvedFindings.length > 0 ? proposal.resolvedFindings.map((finding) => finding.code).join(', ') : 'none'],
        ['New findings introduced', proposal.introducedFindings.length > 0 ? proposal.introducedFindings.map((finding) => finding.code).join(', ') : 'none'],
        ['Remaining unresolved', proposal.remainingUnresolvedFindings.length > 0 ? proposal.remainingUnresolvedFindings.map((finding) => finding.code).join(', ') : 'none'],
        ['Semantic constraints', proposal.semanticPreservation?.passed === true ? 'preserved' : 'review required'],
        ['Candidate operations', JSON.stringify(proposal.ops)],
        ['Automatic publication', 'never - explicit operator acceptance required'],
        ['Operator decision', lastDecision ? `${lastDecision.decision}${lastDecision.pendingRevision ? ` (pending r${lastDecision.pendingRevision})` : ''}` : 'none'],
        ['Baseline revision', `approved r${correctionReport.baseline?.baseRevision ?? '?'}`],
      ]);
    } else {
      createKV(correctionSummary, [
        ['Status', correctionReport.status],
        ['Candidates evaluated', correctionReport.generation?.evaluatedCount ?? 0],
        ['Candidates rejected', correctionReport.generation?.rejectedCount ?? 0],
        ['Repeated candidate rejections', correctionReport.generation?.repeatedCandidatesRejected ?? 0],
        ['Oscillation detections', correctionReport.generation?.oscillationDetections ?? 0],
        ['Remaining unresolved', (correctionReport.unresolvedFindings ?? []).length],
        ['Automatic publication', 'never'],
      ]);
    }
  }
  if (correctionExplanation) {
    if (correctionError) {
      correctionExplanation.textContent = correctionError;
    } else if (proposal) {
      const limitations = Array.isArray(proposal.limitations) && proposal.limitations.length > 0 ? ` Limitations: ${proposal.limitations.join(' ')}` : '';
      correctionExplanation.textContent = `${proposal.explanation}${limitations}`;
    } else if (correctionReport) {
      const unresolved = (correctionReport.unresolvedFindings ?? []).slice(0, 6).map((finding) => `${finding.code}: ${finding.message || ''}`).join(' | ');
      correctionExplanation.textContent = correctionReport.status === 'unresolved'
        ? `No safe candidate survived acceptance rules. ${unresolved || 'No further bounded correction is available.'}`
        : 'Select a proposal to compare before and after previews.';
    } else {
      correctionExplanation.textContent = '';
    }
  }
}

async function inspectCorrectionDrawing() {
  if (!selectedDocument()) {
    setMessage(correctionMessage, 'No drawing is selected for inspection.', 'error');
    return;
  }
  setMessage(correctionMessage, 'Inspecting native SVG geometry and recording baseline quality report...', '');
  await updateSpatialMeasurement();
  if (!spatialReport) {
    setMessage(correctionMessage, `Baseline inspection failed: ${spatialError || 'no spatial report'}`, 'error');
    renderCorrectionPanel();
    return;
  }
  refreshQualityReport();
  correctionReport = null;
  correctionSelectedId = null;
  correctionError = null;
  correctionAcceptedPendingRevision = null;
  correctionAcceptedBaselineRevision = null;
  correctionBaselineDocument = selectedDocument() ? JSON.parse(JSON.stringify(selectedDocument())) : null;
  renderCorrectionPanel();
  const summary = qualityReport?.summary;
  const counts = summary?.counts;
  setMessage(correctionMessage, `Baseline inspected: status ${summary?.status ?? 'unknown'}, geometry ${counts?.geometryFindings ?? 0}, boundary ${counts?.boundaryViolations ?? 0}, collisions ${counts?.potentialCollisions ?? 0}, suggested actions ${counts?.suggestedActions ?? 0}.`, 'ok');
}

async function ensureCorrectionBaselineTimeline(visualDocument, svg) {
  if (timelineReport || !svg || !svg.querySelector('animate,animateTransform,animateMotion') || reducedMotion) return;
  const intervalRaw = Number(timelineInterval?.value);
  const intervalMs = Number.isFinite(intervalRaw) ? Math.max(25, Math.min(5000, intervalRaw)) : 250;
  try {
    timelineReport = await measureSpatialTimeline(svg, visualDocument, {
      revision: selectedRevision(),
      source: selectedSource,
      reducedMotion: false,
      intervalMs,
      maxFrames: 24,
      minimumClearance,
    });
    timelineError = null;
    renderTimelinePanel();
    refreshQualityReport();
  } catch (error) {
    timelineError = error instanceof Error ? error.message : String(error);
    timelineReport = null;
    renderTimelinePanel();
  }
}

async function generateCorrectionProposals() {
  if (!state || correctionLoading) return;
  if (state.snapshot.pendingRevision !== null) {
    setMessage(correctionMessage, 'Resolve or approve the pending draft before generating corrections; proposals start from the approved drawing only.', 'error');
    renderCorrectionPanel();
    return;
  }
  if (!state.documents?.approved) {
    setMessage(correctionMessage, 'No approved drawing is available to inspect.', 'error');
    return;
  }
  if (selectedSource !== 'approved') {
    selectedSource = 'approved';
    renderCanvas({ fit: false });
    renderInspector();
    renderControls();
  }
  if (!currentSvg()) renderCanvas({ fit: false });
  await updateSpatialMeasurement();
  if (!spatialReport) {
    setMessage(correctionMessage, 'Cannot generate corrections without a spatial baseline report.', 'error');
    renderCorrectionPanel();
    return;
  }
  await ensureCorrectionBaselineTimeline(state.documents.approved, currentSvg());
  refreshQualityReport();
  const baselineDocument = JSON.parse(JSON.stringify(state.documents.approved));
  const baselineSpatial = spatialReport;
  const baselineTimeline = timelineReport;
  const baselineQuality = qualityReport;
  const baselineRevision = state.snapshot.approvedRevision;
  const baselineScope = { ...state.snapshot.scope };
  correctionLoading = true;
  correctionError = null;
  correctionReport = null;
  correctionSelectedId = null;
  correctionAcceptedPendingRevision = null;
  correctionAcceptedBaselineRevision = null;
  correctionBaselineDocument = JSON.parse(JSON.stringify(baselineDocument));
  renderCorrectionPanel();
  setMessage(correctionMessage, 'Generating bounded correction candidates and evaluating isolated copies...', '');
  try {
    const report = await runCorrectionProposalEngine({
      document: baselineDocument,
      spatialReport: baselineSpatial,
      timelineReport: baselineTimeline,
      qualityReport: baselineQuality,
      expectations: [],
      baseRevision: baselineRevision,
      scope: baselineScope,
      maxCandidates: 8,
      maxIterations: 1,
      minimumClearance,
      stageRevision: state.snapshot.stageRevision,
      requestPrefix: `corr-r${baselineRevision}-${(state.history?.length ?? 0)}`,
      ...(selectedElementKey ? { selectedElementKey } : {}),
      simulateCandidate: simulateCorrectionCandidate,
      measureCandidate: measureCorrectionCandidateDocument,
    });
    report.operatorDecisions = [];
    correctionLoading = false;
    correctionError = null;
    correctionReport = report;
    correctionSelectedId = report.selectedProposalId;
    renderCorrectionPanel();
    if (report.status === 'proposals-ready') {
      setMessage(correctionMessage, `Generated ${report.generation.generatedCount} candidate(s): ${report.generation.acceptedCount} proposal(s) survived acceptance rules, ${report.generation.rejectedCount} rejected. Preview and explicitly accept one into pending preview.`, 'ok');
    } else {
      setMessage(correctionMessage, `No safe improvement found after evaluating ${report.generation.evaluatedCount} candidate(s); ${report.generation.rejectedCount} rejected. Unresolved findings remain in the report.`, 'error');
    }
  } catch (error) {
    correctionLoading = false;
    correctionError = error instanceof Error ? error.message : String(error);
    correctionReport = null;
    correctionSelectedId = null;
    renderCorrectionPanel();
    setMessage(correctionMessage, `Correction proposal generation failed: ${correctionError}`, 'error');
  }
}

async function acceptSelectedCorrectionProposal() {
  const proposal = selectedCorrectionProposal();
  if (!proposal || !correctionReport || !state) return;
  if (state.snapshot.pendingRevision !== null) {
    setMessage(correctionMessage, 'A pending draft already exists; reject or approve it before applying another correction.', 'error');
    return;
  }
  if (state.snapshot.directMode === true) {
    correctionReport.operatorDecisions = correctionReport.operatorDecisions || [];
    correctionReport.operatorDecisions.push({ proposalId: proposal.id, decision: 'rejected-direct-mode', reason: 'Direct mode is enabled; correction acceptance must not publish directly.' });
    setMessage(correctionMessage, 'Direct mode is enabled; correction acceptance cannot publish directly. Disable Direct mode so acceptance creates a pending preview.', 'error');
    renderCorrectionPanel();
    return;
  }
  const baseline = correctionReport.baseline;
  const scopeMatches = ['productionId', 'productionRevision', 'activationEpoch', 'sessionGeneration']
    .every((key) => baseline?.scope?.[key] === state.snapshot.scope?.[key]);
  const expectedBaselineDocument = correctionBaselineDocument || proposal.beforePreviewDocument;
  const documentMatches = expectedBaselineDocument && state.documents?.approved
    && JSON.stringify(expectedBaselineDocument) === JSON.stringify(state.documents.approved);
  const stageMatches = baseline?.stageRevision === undefined || baseline?.stageRevision === null
    || baseline.stageRevision === state.snapshot.stageRevision;
  const stoppedStale = state.snapshot.stageStopped === true;
  if (state.snapshot.approvedRevision !== baseline?.baseRevision || !scopeMatches || !documentMatches || !stageMatches || stoppedStale) {
    correctionReport.operatorDecisions = correctionReport.operatorDecisions || [];
    correctionReport.operatorDecisions.push({ proposalId: proposal.id, decision: 'rejected-stale', reason: 'Baseline revision, scope, stage state or document changed before acceptance.' });
    setMessage(correctionMessage, 'Proposal is stale: baseline revision, scope, stage state or document changed. Inspect and generate proposals again.', 'error');
    renderCorrectionPanel();
    return;
  }
  try {
    const { data, ok } = await http('/api/studio/corrections/accept', {
      method: 'POST',
      body: {
        patch: proposal.patchEnvelope,
        baseline: {
          baseRevision: baseline?.baseRevision ?? null,
          scope: baseline?.scope ?? null,
          stageRevision: baseline?.stageRevision ?? null,
        },
      },
    });
    const accepted = ok && data.ok !== false;
    if (!accepted) {
      setMessage(correctionMessage, responseMessage(data, 'Proposal acceptance was refused.'), 'error');
      renderPatchFindings(data.findings ?? []);
      if (data.state) applyState(data.state);
      return;
    }
    if (data.state) {
      if (data.state.documents?.pending) selectedSource = 'pending';
      applyState(data.state);
    }
    correctionAcceptedBaselineRevision = baseline.baseRevision;
    correctionAcceptedPendingRevision = data.state?.snapshot?.pendingRevision ?? null;
    correctionReport.operatorDecisions = correctionReport.operatorDecisions || [];
    correctionReport.operatorDecisions.push({
      proposalId: proposal.id,
      decision: 'accepted-into-pending-preview',
      baselineRevision: baseline.baseRevision,
      pendingRevision: correctionAcceptedPendingRevision,
      approvedRevisionUnchanged: data.state?.snapshot?.approvedRevision ?? baseline.baseRevision,
    });
    correctionReport.status = 'accepted-into-pending-preview';
    renderCorrectionPanel();
    setMessage(correctionMessage, `Accepted proposal ${proposal.id} into pending preview r${correctionAcceptedPendingRevision}. The approved source drawing was not mutated or published.`, 'ok');
  } catch (error) {
    setMessage(correctionMessage, `Acceptance failed: ${error instanceof Error ? error.message : String(error)}`, 'error');
  }
}

function rejectSelectedCorrectionProposal() {
  const proposal = selectedCorrectionProposal();
  if (!proposal || !correctionReport) return;
  correctionReport.operatorDecisions = correctionReport.operatorDecisions || [];
  correctionReport.operatorDecisions.push({ proposalId: proposal.id, decision: 'rejected-by-operator', baselineRevision: correctionReport.baseline?.baseRevision ?? null });
  correctionReport.proposals = (correctionReport.proposals ?? []).filter((entry) => entry.id !== proposal.id);
  const next = correctionReport.proposals[0] || null;
  correctionReport.selectedProposalId = next?.id ?? null;
  correctionReport.selectedProposal = next || null;
  correctionSelectedId = next?.id ?? null;
  if (!next) correctionReport.status = 'no-operator-selected-proposal';
  renderCorrectionPanel();
  setMessage(correctionMessage, `Rejected proposal ${proposal.id}; no drawing or pending draft was changed.`, 'ok');
}

async function undoAcceptedCorrection() {
  if (!correctionReport) {
    setMessage(correctionMessage, 'No correction action is available to undo.', '');
    return;
  }
  correctionReport.operatorDecisions = correctionReport.operatorDecisions || [];
  if (state?.snapshot?.pendingRevision !== null && correctionAcceptedPendingRevision === state?.snapshot?.pendingRevision) {
    const result = await directorAction('reject', {}, 'Undid accepted correction pending preview.');
    if (result.ok) {
      correctionReport.operatorDecisions.push({
        proposalId: correctionReport.selectedProposalId,
        decision: 'undone',
        action: 'reject-pending-preview',
        pendingRevision: correctionAcceptedPendingRevision,
      });
      correctionAcceptedPendingRevision = null;
      correctionReport.status = 'proposal-undone';
      renderCorrectionPanel();
      setMessage(correctionMessage, 'Undid correction: pending preview rejected; approved source unchanged.', 'ok');
    }
    return;
  }
  if (state?.snapshot?.pendingRevision === null && correctionAcceptedPendingRevision !== null && state?.snapshot?.approvedRevision === correctionAcceptedPendingRevision) {
    const result = await directorAction('undo', {}, 'Undid approved correction revision.');
    if (result.ok) {
      correctionReport.operatorDecisions.push({
        proposalId: correctionReport.selectedProposalId,
        decision: 'undone',
        action: 'undo-approved-revision',
        approvedRevision: correctionAcceptedPendingRevision,
      });
      correctionAcceptedPendingRevision = null;
      correctionReport.status = 'proposal-undone';
      renderCorrectionPanel();
      setMessage(correctionMessage, 'Undid approved correction revision.', 'ok');
    }
    return;
  }
  setMessage(correctionMessage, 'No accepted correction to undo.', '');
}

function downloadCorrectionReport() {
  if (!correctionReport) {
    setMessage(correctionMessage, 'No correction report is available.', 'error');
    return;
  }
  const payload = correctionReportForExport();
  const filename = `correction-report-${state?.scenario?.id ?? 'scenario'}-r${correctionReport.baseline?.baseRevision ?? 0}.json`;
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
  setMessage(correctionMessage, `Exported ${filename}.`, 'ok');
}

function applyClearanceValue() {
  const parsed = Number(clearanceInput?.value);
  const next = Number.isFinite(parsed) ? Math.max(0, Math.min(200, parsed)) : 12;
  minimumClearance = next;
  if (clearanceInput) clearanceInput.value = String(Math.round(next));
  void updateSpatialMeasurement();
}

function renderCanvas(options = {}) {
  if (!state) return;
  const approved = state.documents?.approved ?? null;
  const pending = state.documents?.pending ?? null;
  const approvedRevision = state.snapshot.approvedRevision;
  const pendingRevision = state.snapshot.pendingRevision;
  sourceApproved.textContent = `Approved r${approvedRevision}`;
  sourcePending.textContent = pendingRevision !== null ? `Pending r${pendingRevision}` : 'Pending none';
  sourceApproved.disabled = !approved;
  sourcePending.disabled = !pending;
  sourceApproved.classList.toggle('active', selectedSource === 'approved');
  sourcePending.classList.toggle('active', selectedSource === 'pending');

  spatialRenderSeq += 1;
  animationPaused = false;
  sampleTimeMs = null;
  deterministicSample = false;
  spatialReport = null;
  spatialLoading = false;
  spatialError = null;
  timelineReport = null;
  timelineLoading = false;
  timelineError = null;
  lastHitTest = null;
  qualityReport = null;
  spatialOverlay.textContent = '';
  spatialOverlay.removeAttribute('width');
  spatialOverlay.removeAttribute('height');
  spatialOverlay.removeAttribute('viewBox');

  const visualDocument = selectedDocument();
  const revision = selectedRevision();
  canvasMount.textContent = '';
  if (!visualDocument) {
    canvasEmpty.hidden = false;
    canvasEmpty.textContent = selectedSource === 'pending'
      ? 'No pending director draft in this state.'
      : 'No approved drawing yet. Run or step through a scenario.';
    canvasDocLabel.textContent = selectedSource === 'pending' ? 'Pending document - none' : 'Approved document - none';
    canvasStage.style.width = '0px';
    canvasStage.style.height = '0px';
  } else {
    const node = mountVisual(canvasMount, visualDocument, { reducedMotion });
    if (!node) {
      canvasEmpty.hidden = false;
      canvasEmpty.textContent = 'Visual document could not be mounted.';
    } else {
      canvasEmpty.hidden = true;
      const width = Number(node.getAttribute('width')) || 1280;
      const height = Number(node.getAttribute('height')) || 400;
      svgSize = { width, height };
      canvasStage.style.width = `${width}px`;
      canvasStage.style.height = `${height}px`;
      spatialOverlay.setAttribute('width', String(width));
      spatialOverlay.setAttribute('height', String(height));
      spatialOverlay.setAttribute('viewBox', `0 0 ${width} ${height}`);
      gridLayer.hidden = !gridVisible;
      canvasDocLabel.textContent = `${selectedSource === 'pending' ? 'Pending' : 'Approved'} ${visualDocument.id} - revision ${revision}`;
      if (options.fit) fitCanvas();
      else applyTransform();
      highlightSelected();
    }
  }
  canvasSelectionLabel.textContent = selectedElementKey ? `Selected: ${selectedElementKey}` : 'No element selected';

  let banner = '';
  if (selectedSource === 'pending' && pending) {
    banner = 'Director-only pending preview - not published to the stage.';
  } else if (visualDocument && !state.snapshot.canvasVisible) {
    const reasons = [];
    if (state.snapshot.stageStopped) reasons.push('STOP latched');
    if (state.snapshot.stageMode === 'blackout') reasons.push('blackout/private');
    if (state.snapshot.stageMode === 'blank') reasons.push('blank');
    banner = `Stage visibility hidden${reasons.length ? ` (${reasons.join(', ')})` : ''}.`;
  }
  visibilityBanner.hidden = !banner;
  visibilityBanner.textContent = banner;
  updateAnimationControls();
  renderSpatialInspector();
  renderSpatialDiagnostics();
  updateSpatialReportStatus();
  renderTimelinePanel();
  renderFreeSpaceInspector();
  refreshQualityReport();
  renderCorrectionPanel();
  renderOverlay();
  if (visualDocument && currentSvg()) void updateSpatialMeasurement();
}

function renderInspector() {
  if (!state) return;
  const visualDocument = selectedDocument();
  const revision = selectedRevision();
  const components = sketchComponents(visualDocument);
  const flatElements = flattenDocumentElements(visualDocument);
  inspectorSource.textContent = selectedSource === 'pending' ? 'Pending' : 'Approved';
  inspectorSource.className = `badge${selectedSource === 'pending' ? ' bad' : ' ok'}`;

  inspectorDocument.textContent = '';
  const docTitle = document.createElement('div');
  docTitle.className = 'doc-title';
  docTitle.textContent = visualDocument ? `${visualDocument.id} - ${selectedSource} revision ${revision}` : `No ${selectedSource} document`;
  const docSub = document.createElement('div');
  docSub.className = 'doc-sub';
  docSub.textContent = visualDocument
    ? `${visualDocument.components?.length ?? 0} component(s), ${components.length} sketch - ${flatElements.length} element(s) - ${visualDocument.components?.every((component) => component.illustrative === true) ? 'illustrative' : 'mixed provenance'}`
    : 'Nothing to inspect in this document source.';
  inspectorDocument.append(docTitle, docSub);
  if (state.scenario.disclaimer) {
    const disclaimer = document.createElement('div');
    disclaimer.className = 'doc-sub';
    disclaimer.style.marginTop = '6px';
    disclaimer.textContent = state.scenario.disclaimer;
    inspectorDocument.appendChild(disclaimer);
  }

  elementTree.textContent = '';
  if (flatElements.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'tree-empty';
    empty.textContent = 'No elements in this document.';
    elementTree.appendChild(empty);
  } else {
    for (const component of components) {
      const header = document.createElement('div');
      header.className = 'tree-component';
      header.textContent = `sketch component: ${component.id}`;
      elementTree.appendChild(header);
      const appendNodes = (list, depth, componentId) => {
        for (const element of list) {
          if (!element || typeof element !== 'object') continue;
          const key = elementKey(componentId, element.id);
          const item = document.createElement('button');
          item.type = 'button';
          item.className = `tree-item${selectedElementKey === key ? ' selected' : ''}`;
          item.style.paddingLeft = `${8 + depth * 14}px`;
          item.textContent = `${element.kind} ${element.id}`;
          item.addEventListener('click', () => {
            selectedElementKey = key;
            canvasSelectionLabel.textContent = `Selected: ${selectedElementKey}`;
            renderInspector();
            highlightSelected();
          });
          elementTree.appendChild(item);
          if (element.kind === 'group' && Array.isArray(element.children)) appendNodes(element.children, depth + 1, componentId);
        }
      };
      appendNodes(component.elements ?? [], 0, component.id);
    }
  }

  const selectedEntry = flatElements.find((entry) => entry.key === selectedElementKey) || null;
  const selected = selectedEntry ? selectedEntry.element : null;
  if (selected) {
    elementProperties.textContent = JSON.stringify(selected, null, 2);
  } else {
    if (selectedElementKey) selectedElementKey = null;
    elementProperties.textContent = 'Select an element in the hierarchy or click a sketch element in the canvas.';
  }
  canvasSelectionLabel.textContent = selectedElementKey ? `Selected: ${selectedElementKey}` : 'No element selected';

  findingsList.textContent = '';
  if (!state.findings || state.findings.length === 0) {
    const none = document.createElement('div');
    none.className = 'findings-empty';
    none.textContent = 'No validation findings in this session.';
    findingsList.appendChild(none);
  } else {
    for (const finding of state.findings) {
      const item = document.createElement('div');
      item.className = 'finding-item';
      const code = document.createElement('code');
      code.textContent = finding.code;
      item.append(code, document.createTextNode(` ${finding.message}${finding.action ? ` (${finding.action})` : ''}`));
      findingsList.appendChild(item);
    }
  }

  const snapshot = state.snapshot;
  createKV(stageState, [
    ['Mode', snapshot.stageMode],
    ['Stopped', snapshot.stageStopped],
    ['Muted', snapshot.stageMuted],
    ['Stage revision', snapshot.stageRevision],
    ['Canvas id', snapshot.stageCanvasId ?? 'none'],
    ['Canvas visible', snapshot.canvasVisible],
  ]);
  createKV(scopeState, [
    ['Production', snapshot.scope.productionId],
    ['Production rev', snapshot.scope.productionRevision],
    ['Activation epoch', snapshot.scope.activationEpoch],
    ['Session generation', snapshot.scope.sessionGeneration],
    ['Intent', snapshot.intent || 'none'],
  ]);
  createKV(approvalState, [
    ['Approved revision', snapshot.approvedRevision],
    ['Pending revision', snapshot.pendingRevision ?? 'none'],
    ['Direct mode', snapshot.directMode],
    ['Authoring', snapshot.authoring],
    ['Approved summary', snapshot.approvedSummary],
    ['Pending summary', snapshot.pendingSummary],
    ['Draft inspection authorized', snapshot.workingDraftInspection === true],
    ['Pending history entries', snapshot.pendingHistoryLength ?? 0],
  ]);
  renderSpatialInspector();
  renderOverlay();
}

function renderControls() {
  if (!state) return;
  const snapshot = state.snapshot;
  topScenario.textContent = `${state.scenario.id}`;
  topApproval.textContent = `Approved r${snapshot.approvedRevision} / Pending ${snapshot.pendingRevision ?? 'none'}`;
  topStage.textContent = `Mode ${snapshot.stageMode}${snapshot.stageStopped ? ' / STOP' : ''}`;
  topScope.textContent = `Gen ${snapshot.scope.sessionGeneration} / Prod rev ${snapshot.scope.productionRevision}`;
  scenarioStatus.textContent = `${state.scenarioStatus.toUpperCase()} ${state.position}/${state.scenario.stepCount}`;
  scenarioStatus.className = `badge${state.scenarioStatus === 'passed' ? ' ok' : state.scenarioStatus === 'failed' ? ' bad' : ''}`;
  $('step-scenario').disabled = state.position >= state.scenario.stepCount;
  $('approve-pending').disabled = snapshot.pendingRevision === null;
  $('reject-pending').disabled = snapshot.pendingRevision === null;
  $('undo-pending').disabled = (snapshot.pendingHistoryLength ?? 0) === 0;
  $('stop-show').disabled = snapshot.stageStopped;
  $('recover-show').disabled = !snapshot.stageStopped;
  authoringToggle.checked = snapshot.authoring === true;
  directToggle.checked = snapshot.directMode === true;
  if (draftInspectionToggle) draftInspectionToggle.checked = snapshot.workingDraftInspection === true;
  toggleMotion.textContent = `Animation: ${reducedMotion ? 'Reduced' : 'On'}`;
  gridToggle.setAttribute('aria-pressed', String(gridVisible));
  gridToggle.classList.toggle('active', gridVisible);
  for (const [key, button] of Object.entries(overlayButtons)) {
    if (!button) continue;
    button.classList.toggle('active', overlayState[key] === true);
    button.setAttribute('aria-pressed', String(overlayState[key] === true));
  }
  updateAnimationControls();
  renderScenarioList();
}

function renderHistory() {
  if (!state) return;
  const history = state.history ?? [];
  eventHistory.textContent = '';
  if (history.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'findings-empty';
    empty.textContent = 'No events yet.';
    eventHistory.appendChild(empty);
    lastHistoryCount = 0;
    return;
  }
  for (const event of history) {
    const item = document.createElement('div');
    item.className = `event-item${event.ok ? '' : ' bad'}`;
    const head = document.createElement('div');
    head.className = 'event-head';
    const title = document.createElement('span');
    title.className = 'event-title';
    title.textContent = `#${event.id} ${event.action}`;
    const badge = document.createElement('span');
    badge.className = `badge${event.ok ? ' ok' : ' bad'}`;
    badge.textContent = event.ok ? 'OK' : 'REJECTED';
    head.append(title, badge);
    const summary = document.createElement('div');
    summary.className = 'event-summary';
    summary.textContent = event.summary;
    item.append(head, summary);
    if (Array.isArray(event.findings) && event.findings.length > 0) {
      const findings = document.createElement('div');
      findings.className = 'event-findings';
      findings.textContent = formatFindings(event.findings);
      item.appendChild(findings);
    }
    eventHistory.appendChild(item);
  }
  if (history.length > lastHistoryCount) eventHistory.scrollTop = eventHistory.scrollHeight;
  lastHistoryCount = history.length;
}

function renderPatchExamples() {
  if (!state) return;
  patchExamples.textContent = '';
  const examples = state.patchExamples ?? [];
  for (const example of examples) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn small';
    button.textContent = example.name;
    button.addEventListener('click', () => {
      const text = JSON.stringify(example.patch, null, 2);
      patchJson.value = text;
      lastAutoPatch = text;
      setMessage(patchMessage, `Loaded example: ${example.name}`, '');
      renderPatchFindings([]);
    });
    patchExamples.appendChild(button);
  }
  if (examples.length > 0) {
    const firstText = JSON.stringify(examples[0].patch, null, 2);
    if (!patchInitialized || patchJson.value.trim() === '' || patchJson.value === lastAutoPatch) {
      patchJson.value = firstText;
      lastAutoPatch = firstText;
      patchInitialized = true;
    }
  }
}

function renderPatchFindings(findings) {
  patchFindings.textContent = '';
  for (const finding of Array.isArray(findings) ? findings : []) {
    const item = document.createElement('div');
    item.className = 'finding-item';
    const code = document.createElement('code');
    code.textContent = finding.code;
    item.append(code, document.createTextNode(` ${finding.message}`));
    patchFindings.appendChild(item);
  }
}

function applyState(next, messageText, tone = '') {
  if (!next) return;
  state = next;
  const hasApproved = Boolean(state.documents?.approved);
  const hasPending = Boolean(state.documents?.pending);
  if (selectedSource === 'approved' && !hasApproved && hasPending) selectedSource = 'pending';
  if (selectedSource === 'pending' && !hasPending && hasApproved) selectedSource = 'approved';
  const scenarioChanged = lastScenarioId !== state.scenario.id;
  const sourceChanged = lastSource !== selectedSource;
  if (scenarioChanged || sourceChanged) selectedElementKey = null;
  if (scenarioChanged) {
    correctionReport = null;
    correctionSelectedId = null;
    correctionError = null;
    correctionAcceptedPendingRevision = null;
    correctionAcceptedBaselineRevision = null;
    correctionBaselineDocument = null;
    correctionLoading = false;
  }
  const selected = selectedDocument();
  if (selectedElementKey && !findElementByKey(selected, selectedElementKey)) selectedElementKey = null;
  const docNow = Boolean(selected);
  const shouldFit = scenarioChanged || sourceChanged || (!lastHadDoc && docNow) || (state.position === 0 && (state.history?.length ?? 0) <= 1);
  lastScenarioId = state.scenario.id;
  lastSource = selectedSource;
  lastHadDoc = docNow;
  renderControls();
  renderCanvas({ fit: shouldFit });
  renderInspector();
  renderHistory();
  renderPatchExamples();
  if (state.conversation) conversationState = state.conversation;
  if (state.live) liveState = state.live;
  if (typeof state.liveSelected === 'boolean') liveSelected = state.liveSelected;
  renderChat();
  if (messageText !== undefined) setMessage(controlMessage, messageText, tone);
}

function selectedElementIdForChat() {
  if (!selectedElementKey) return null;
  const index = selectedElementKey.indexOf(':');
  return index >= 0 ? selectedElementKey.slice(index + 1) : selectedElementKey;
}

function reportSelection() {
  const elementId = selectedElementIdForChat();
  void http('/api/studio/selection', {
    method: 'POST',
    body: { elementId, source: elementId ? selectedSource : null },
  }).catch(() => undefined);
}

function activeProviderStatus() {
  if (!conversationState) return providerStatuses[0] ?? null;
  return providerStatuses.find((entry) => entry.id === conversationState.providerId)
    ?? (conversationState.providerStatus && conversationState.providerStatus.id === conversationState.providerId
      ? conversationState.providerStatus
      : null);
}

function updateChatButtons() {
  if (!chatSend || !chatStop || !chatClear) return;
  const liveBlocked = activeInputMode() === 'gpt-live' && liveState?.status !== 'connected';
  chatSend.disabled = chatSending || liveBlocked || chatInput.value.trim() === '';
  chatStop.disabled = !chatSending || activeInputMode() === 'gpt-live';
  chatClear.disabled = chatSending;
  renderLive();
}

function chatIsNearBottom() {
  if (!chatScroll) return true;
  return chatScroll.scrollHeight - chatScroll.scrollTop - chatScroll.clientHeight <= 24;
}

function scrollChatToBottom(force = false) {
  if (!chatScroll) return;
  if (!force && !chatStickToBottom) return;
  chatScroll.scrollTop = chatScroll.scrollHeight;
  chatStickToBottom = true;
}

function resizeChatInput() {
  if (!chatInput) return;
  const minHeight = 48;
  const maxHeight = 132;
  chatInput.style.height = 'auto';
  const measured = Number.isFinite(chatInput.scrollHeight) && chatInput.scrollHeight > 0 ? chatInput.scrollHeight : minHeight;
  chatInput.style.height = `${Math.max(minHeight, Math.min(measured, maxHeight))}px`;
}

function addChatBadge(container, text, extraClass = '') {
  const badge = document.createElement('span');
  badge.className = `chat-tag${extraClass ? ` ${extraClass}` : ''}`;
  badge.textContent = text;
  container.appendChild(badge);
}

function activeInputMode() {
  if (liveSelected) return 'gpt-live';
  return conversationState?.providerId ?? (chatProviderSelect ? chatProviderSelect.value : 'simulator');
}

function formatCost(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'pending';
  return `$${value.toFixed(6)}`;
}

function playPcmAudioChunks(chunks) {
  if (!Array.isArray(chunks) || chunks.length === 0) return false;
  const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextCtor) return false;
  try {
    if (!liveAudioContext) liveAudioContext = new AudioContextCtor();
    const decoded = [];
    let totalSamples = 0;
    for (const chunk of chunks) {
      if (typeof chunk !== 'string' || !chunk) continue;
      const binary = atob(chunk);
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
      const sampleBytes = bytes.length - (bytes.length % 2);
      const samples = new Int16Array(bytes.buffer, 0, sampleBytes / 2);
      decoded.push(samples);
      totalSamples += samples.length;
    }
    if (totalSamples === 0) return false;
    const buffer = liveAudioContext.createBuffer(1, totalSamples, 24000);
    const channel = buffer.getChannelData(0);
    let offset = 0;
    for (const samples of decoded) {
      for (let index = 0; index < samples.length; index += 1) channel[offset + index] = samples[index] / 32768;
      offset += samples.length;
    }
    const source = liveAudioContext.createBufferSource();
    source.buffer = buffer;
    source.connect(liveAudioContext.destination);
    source.start();
    return true;
  } catch {
    return false;
  }
}

function renderLive() {
  const live = liveState;
  const isLive = activeInputMode() === 'gpt-live';
  if (livePanel) livePanel.hidden = !isLive;
  if (chatPanel) chatPanel.classList.toggle('live-mode', isLive);
  if (!isLive) return;
  const status = live?.status ?? 'disconnected';
  if (liveStatusBadge) {
    liveStatusBadge.textContent = status.toUpperCase();
    liveStatusBadge.className = `badge${status === 'connected' ? ' ok' : status === 'error' ? ' bad' : ''}`;
  }
  if (liveSessionStatus) {
    const configured = live?.configured === true;
    const sessionText = live?.sessionId ? `session ${live.sessionId}` : 'no session';
    const eagernessText = live?.speechEagerness ? ` · eagerness ${live.speechEagerness}` : '';
    liveSessionStatus.textContent = `${live?.model ?? 'gpt-live-1.2'} · backend ${live?.backendModel ?? 'gpt-5.4-mini'}${eagernessText} · generation ${live?.generation ?? 'none'} · ${sessionText}${configured ? '' : ' · OPENAI_API_KEY not configured'}`;
  }
  if (liveConnect) liveConnect.disabled = chatSending || !(live?.configured === true) || status === 'connected' || status === 'connecting';
  if (liveDisconnect) liveDisconnect.disabled = chatSending || (status !== 'connected' && status !== 'connecting');
  if (liveTerminate) liveTerminate.disabled = chatSending || (status !== 'connected' && status !== 'connecting' && status !== 'closing');

  if (liveTranscript) {
    liveTranscript.textContent = '';
    const entries = Array.isArray(live?.messages) ? live.messages : [];
    if (liveMessageCount) liveMessageCount.textContent = String(entries.length);
    if (entries.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'chat-empty';
      empty.textContent = 'No GPT-Live messages yet. Connect, then type a request. No microphone permission is requested.';
      liveTranscript.appendChild(empty);
    } else {
      for (const entry of entries) {
        const item = document.createElement('div');
        item.className = `chat-message ${entry.role}${entry.error ? ' error' : ''}`;
        const head = document.createElement('div');
        head.className = 'chat-message-head';
        const who = document.createElement('span');
        who.textContent = entry.role === 'user' ? 'You' : entry.role === 'assistant' ? 'GPT-Live' : 'Session';
        head.appendChild(who);
        if (entry.role === 'assistant') addChatBadge(head, 'typed');
        if (entry.audioChunks) addChatBadge(head, `audio ${entry.audioChunks} chunks`, 'ok');
        if (entry.error) addChatBadge(head, 'Error', 'warn');
        const content = document.createElement('div');
        content.className = 'chat-message-content';
        content.textContent = entry.content ?? '';
        item.append(head, content);
        if (entry.transcript) {
          const transcript = document.createElement('div');
          transcript.className = 'chat-tool-args';
          transcript.textContent = `Spoken: ${entry.transcript}`;
          item.appendChild(transcript);
        }
        liveTranscript.appendChild(item);
      }
      liveTranscript.scrollTop = liveTranscript.scrollHeight;
    }
  }

  if (liveToolActivity) {
    liveToolActivity.textContent = '';
    const tools = Array.isArray(live?.toolActivity) ? live.toolActivity : [];
    if (liveToolCount) liveToolCount.textContent = String(tools.length);
    if (tools.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'findings-empty';
      empty.textContent = 'No GPT-Live tool calls yet.';
      liveToolActivity.appendChild(empty);
    } else {
      for (const entry of tools) {
        const item = document.createElement('div');
        item.className = `chat-tool-item${entry.ok ? '' : ' bad'}`;
        const head = document.createElement('div');
        head.className = 'chat-tool-head';
        const name = document.createElement('span');
        name.className = 'chat-tool-name';
        name.textContent = entry.tool;
        head.appendChild(name);
        addChatBadge(head, entry.status, entry.ok ? '' : ' warn');
        const summary = document.createElement('div');
        summary.className = 'chat-tool-summary';
        summary.textContent = `${entry.summary}${entry.code ? ` [${entry.code}]` : ''}`;
        const args = document.createElement('div');
        args.className = 'chat-tool-args';
        args.textContent = `${entry.turnId} · ${entry.callId} · ${entry.durationMs}ms${entry.argumentsPreview ? ` · ${entry.argumentsPreview}` : ''}`;
        item.append(head, summary, args);
        const refs = document.createElement('div');
        refs.className = 'chat-tool-refs';
        if (entry.requestId) addChatBadge(refs, `request ${entry.requestId}`);
        if (entry.baseRevision !== undefined) addChatBadge(refs, `base r${entry.baseRevision}`);
        if (entry.approvedRevision !== undefined) addChatBadge(refs, `approved r${entry.approvedRevision}`);
        if (entry.pendingRevision !== undefined && entry.pendingRevision !== null) addChatBadge(refs, `pending r${entry.pendingRevision}`, 'warn');
        if (entry.approvalRequired) addChatBadge(refs, 'approval required', 'warn');
        if (Array.isArray(entry.affectedIds) && entry.affectedIds.length > 0) addChatBadge(refs, `ids ${entry.affectedIds.join(', ')}`);
        if (refs.childElementCount > 0) item.appendChild(refs);
        liveToolActivity.appendChild(item);
      }
      liveToolActivity.scrollTop = liveToolActivity.scrollHeight;
    }
  }

  if (liveUsage) {
    const usage = live?.usage ?? {};
    const cost = usage.estimatedCostUsd ?? {};
    createKV(liveUsage, [
      ['Live duration', usage.liveSeconds === null || usage.liveSeconds === undefined ? 'pending' : `${usage.liveSeconds}s`],
      ['Input tokens', usage.inputTokens ?? 0],
      ['Cached input', usage.cachedInputTokens ?? 0],
      ['Output tokens', usage.outputTokens ?? 0],
      ['Total tokens', usage.totalTokens ?? 0],
      ['Backend responses', usage.responses ?? 0],
      ['Estimated live cost', formatCost(cost.liveDuration)],
      ['Estimated backend cost', formatCost(cost.backendTokens)],
      ['Estimated total', formatCost(cost.total)],
    ]);
  }
  if (liveMetrics) {
    const metrics = live?.metrics ?? {};
    const audio = live?.audio ?? {};
    const parts = [
      `Connect ${metrics.connectLatencyMs ?? '?'}ms`,
      `first response ${metrics.firstResponseLatencyMs ?? '?'}ms`,
      `last message ${metrics.lastMessageLatencyMs ?? '?'}ms`,
      `drawing ${metrics.lastDrawingGenerationMs ?? '?'}ms`,
      `tool RTT last/avg/max ${metrics.lastToolRoundTripMs ?? '?'}/${metrics.averageToolRoundTripMs ?? '?'}/${metrics.maxToolRoundTripMs ?? '?'}ms`,
      `audio ${metrics.lastAudioResponseLatencyMs ?? '?'}ms (${audio.lastNonSilentChunks ?? 0} non-silent chunks, ${audio.lastBytes ?? 0} bytes)`,
    ];
    liveMetrics.textContent = parts.join(' · ');
  }
}

function renderChat() {
  if (!chatConversation || !chatToolActivity) return;
  const firstRender = !chatRenderedOnce;
  const messages = Array.isArray(conversationState?.messages) ? conversationState.messages : [];
  const keepBottom = firstRender ? messages.length > 0 : (chatStickToBottom || chatIsNearBottom());
  const activeId = activeInputMode();
  const provider = activeId === 'gpt-live'
    ? providerStatuses.find((entry) => entry.id === 'gpt-live') ?? null
    : activeProviderStatus();
  if (chatProviderSelect && activeId) chatProviderSelect.value = activeId;
  const activeLabel = activeId === 'gpt-live' ? provider?.label ?? 'GPT-Live (typed WebSocket)' : provider?.label ?? conversationState?.providerLabel ?? activeId;
  const simulated = activeId === 'gpt-live' ? false : provider ? provider.simulated === true : conversationState?.simulated === true;
  const stateLabel = activeId === 'gpt-live'
    ? liveState?.status === 'connected' ? 'connected' : liveState?.status === 'error' ? 'error' : liveState?.configured === false ? 'not-configured' : liveState?.status ?? 'disconnected'
    : provider ? provider.state : conversationState?.generationState ?? 'unknown';
  if (chatProviderBadge) {
    chatProviderBadge.textContent = simulated ? 'SIMULATED' : String(stateLabel).toUpperCase();
    chatProviderBadge.className = `badge${simulated ? '' : stateLabel === 'error' || stateLabel === 'unavailable' || stateLabel === 'not-configured' ? ' bad' : stateLabel === 'connected' || stateLabel === 'ready' ? ' ok' : ''}`;
  }
  if (chatProviderStatus) {
    const statusMessage = activeId === 'gpt-live'
      ? provider?.message ?? 'GPT-Live typed WebSocket. No microphone permission is used.'
      : provider?.message ?? 'Provider status not loaded yet.';
    const toolsNote = provider && provider.toolsCapable === false && provider.kind !== 'simulated' ? ' Tools are not advertised by this model.' : '';
    const modelLabel = activeId === 'gpt-live' ? liveState?.model ?? provider?.selectedModel ?? 'none' : conversationState?.model ?? provider?.selectedModel ?? 'none';
    const statusText = `${activeLabel} · ${stateLabel} · model ${modelLabel}. ${statusMessage}${toolsNote}`;
    chatProviderStatus.textContent = statusText;
    chatProviderStatus.title = statusText;
  }
  if (chatModelSelect) {
    const currentModel = activeId === 'gpt-live' ? liveState?.model ?? provider?.selectedModel ?? '' : conversationState?.model ?? provider?.selectedModel ?? '';
    const models = Array.isArray(provider?.models) ? provider.models : [];
    const desiredKey = `${activeId}:${models.map((entry) => `${entry.id}:${entry.selectable === false ? '0' : '1'}`).join(',')}:${currentModel}`;
    if (chatModelSelect.dataset.optionsKey !== desiredKey) {
      chatModelSelect.textContent = '';
      const entries = models.length > 0 ? models : (currentModel ? [{ id: currentModel, name: currentModel, selectable: true }] : []);
      for (const entry of entries) {
        const option = document.createElement('option');
        option.value = entry.id;
        const details = [];
        if (Array.isArray(entry.capabilities) && entry.capabilities.length > 0) details.push(entry.capabilities.join('/'));
        if (entry.parameterSize) details.push(entry.parameterSize);
        if (entry.selectable === false) details.push('unavailable');
        option.textContent = `${entry.name}${details.length > 0 ? ` · ${details.join(' · ')}` : ''}`;
        option.disabled = entry.selectable === false && entry.id !== currentModel;
        if (entry.reason) option.title = entry.reason;
        chatModelSelect.appendChild(option);
      }
      chatModelSelect.dataset.optionsKey = desiredKey;
    }
    if (currentModel) chatModelSelect.value = currentModel;
  }

  chatConversation.textContent = '';
  if (messages.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'chat-empty';
    empty.textContent = 'No conversation yet. Ask the assistant to draw, modify or inspect the live canvas. The offline simulator returns clearly labelled deterministic scripted responses. Pending patches always require director approval.';
    chatConversation.appendChild(empty);
  } else {
    for (const message of messages) {
      const item = document.createElement('div');
      item.className = `chat-message ${message.role}${message.error ? ' error' : ''}${message.cancelled ? ' cancelled' : ''}${message.clarification ? ' clarification' : ''}`;
      const head = document.createElement('div');
      head.className = 'chat-message-head';
      const who = document.createElement('span');
      who.textContent = message.role === 'user' ? 'You' : 'Assistant';
      head.appendChild(who);
      if (message.simulated) addChatBadge(head, 'Simulated', 'simulated');
      if (message.clarification) addChatBadge(head, 'Clarification', 'warn');
      if (message.cancelled) addChatBadge(head, 'Stopped', 'warn');
      if (message.error) addChatBadge(head, 'Error', 'warn');
      const content = document.createElement('div');
      content.className = 'chat-message-content';
      content.textContent = message.content ?? '';
      item.append(head, content);
      const meta = document.createElement('div');
      meta.className = 'chat-message-meta';
      if (message.providerId) addChatBadge(meta, message.providerId === 'simulator' ? 'Offline Simulator' : message.providerId);
      if (message.model) addChatBadge(meta, message.model);
      if (message.reference?.targetId) addChatBadge(meta, `ref ${message.reference.targetId}`, 'warn');
      if (meta.childElementCount > 0) item.appendChild(meta);
      chatConversation.appendChild(item);
    }
  }

  const pendingApproval = conversationState?.pendingApproval;
  if (chatPendingIndicator) {
    if (pendingApproval?.awaitingApproval) {
      chatPendingIndicator.textContent = `Pending r${pendingApproval.pendingRevision} awaiting director approval`;
      chatPendingIndicator.className = 'chat-pill pending';
    } else {
      chatPendingIndicator.textContent = 'No pending approval';
      chatPendingIndicator.className = 'chat-pill';
    }
  }
  const references = conversationState?.references;
  if (chatRevisionIndicator) {
    const snap = state?.snapshot;
    const approved = pendingApproval?.approvedRevision ?? references?.lastDrawingRevision?.approvedRevision ?? snap?.approvedRevision ?? 0;
    const pending = pendingApproval?.pendingRevision ?? snap?.pendingRevision;
    const last = references?.lastDrawingRevision;
    const requestText = last?.requestId ?? references?.lastRequestId;
    chatRevisionIndicator.textContent = `Approved r${approved} · Pending ${pending === null || pending === undefined ? 'none' : `r${pending}`}${last ? ` · last ${last.state} r${last.revision ?? '?'}` : ''}${requestText ? ` · ${requestText}` : ''}`;
  }
  if (chatReferenceIndicator) {
    const selectedId = selectedElementIdForChat() ?? references?.selectedElementId;
    const resolved = references?.resolvedReference;
    const recent = Array.isArray(references?.recentlyModified) ? references.recentlyModified : [];
    let text = 'No reference';
    if (selectedId) text = `Selected ${selectedElementIdForChat() ? `${selectedId} (${selectedSource})` : selectedId}`;
    else if (resolved?.status === 'resolved' && resolved.targetId) text = `Reference ${resolved.targetId}`;
    else if (recent.length > 0) text = `Recent ${recent[recent.length - 1].id}`;
    chatReferenceIndicator.textContent = text;
    chatReferenceIndicator.className = `chat-pill${resolved?.status === 'resolved' ? ' pending' : ''}`;
  }

  const activity = Array.isArray(conversationState?.toolActivity) ? conversationState.toolActivity : [];
  if (chatToolCount) chatToolCount.textContent = String(activity.length);
  chatToolActivity.textContent = '';
  if (activity.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'findings-empty';
    empty.textContent = 'No tool calls yet.';
    chatToolActivity.appendChild(empty);
  } else {
    for (const entry of activity) {
      const item = document.createElement('div');
      item.className = `chat-tool-item${entry.ok ? '' : ' bad'}${entry.status === 'clarification' ? ' clarification' : ''}`;
      const head = document.createElement('div');
      head.className = 'chat-tool-head';
      const name = document.createElement('span');
      name.className = 'chat-tool-name';
      name.textContent = entry.tool;
      head.appendChild(name);
      addChatBadge(head, entry.status, entry.ok ? '' : ' warn');
      const summary = document.createElement('div');
      summary.className = 'chat-tool-summary';
      summary.textContent = `${entry.summary}${entry.code ? ` [${entry.code}]` : ''}`;
      const args = document.createElement('div');
      args.className = 'chat-tool-args';
      args.textContent = `${entry.turnId}${entry.callId ? ` · ${entry.callId}` : ''}${entry.argumentsSummary ? ` · ${entry.argumentsSummary}` : ''}`;
      item.append(head, summary, args);
      const refs = document.createElement('div');
      refs.className = 'chat-tool-refs';
      if (entry.requestId) addChatBadge(refs, `request ${entry.requestId}`);
      if (entry.baseRevision !== undefined) addChatBadge(refs, `base r${entry.baseRevision}`);
      if (entry.approvedRevision !== undefined) addChatBadge(refs, `approved r${entry.approvedRevision}`);
      if (entry.pendingRevision !== undefined && entry.pendingRevision !== null) addChatBadge(refs, `pending r${entry.pendingRevision}`, 'warn');
      if (entry.approvalRequired) addChatBadge(refs, 'approval required', 'warn');
      if (Array.isArray(entry.affectedIds) && entry.affectedIds.length > 0) addChatBadge(refs, `ids ${entry.affectedIds.join(', ')}`);
      if (entry.scope) addChatBadge(refs, `gen ${entry.scope.sessionGeneration}`);
      if (refs.childElementCount > 0) item.appendChild(refs);
      chatToolActivity.appendChild(item);
    }
    chatToolActivity.scrollTop = chatToolActivity.scrollHeight;
  }
  renderLive();
  updateChatButtons();
  if (keepBottom) {
    scrollChatToBottom(true);
  } else if (firstRender) {
    if (chatScroll) chatScroll.scrollTop = 0;
    chatStickToBottom = chatScroll ? chatIsNearBottom() : true;
  } else {
    chatStickToBottom = false;
  }
  chatRenderedOnce = true;
}

function renderChatExamples() {
  if (!chatExamples) return;
  chatExamples.textContent = '';
  for (const command of CHAT_EXAMPLE_COMMANDS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'chat-example-btn';
    button.textContent = command;
    button.addEventListener('click', () => {
      chatInput.value = command;
      resizeChatInput();
      updateChatButtons();
      chatInput.focus();
    });
    chatExamples.appendChild(button);
  }
}

async function loadProviderStatuses(refresh = false) {
  try {
    const { data, ok } = await http(`/api/studio/ai/providers${refresh ? '?refresh=1' : ''}`);
    if (!ok) {
      setMessage(chatMessage, responseMessage(data, 'Could not read AI provider status.'), 'error');
      return;
    }
    providerStatuses = Array.isArray(data.providers) ? data.providers : [];
    if (data.conversation) conversationState = data.conversation;
    if (data.live) liveState = data.live;
    if (typeof data.liveSelected === 'boolean') liveSelected = data.liveSelected;
    renderChat();
  } catch (error) {
    setMessage(chatMessage, error instanceof Error ? error.message : String(error), 'error');
  }
}

async function selectChatProvider(providerId, model) {
  try {
    const { data, ok } = await http('/api/studio/ai/provider', {
      method: 'POST',
      body: { providerId, ...(model ? { model } : {}) },
    });
    if (data?.conversation) conversationState = data.conversation;
    if (data?.live) liveState = data.live;
    if (typeof data?.liveSelected === 'boolean') liveSelected = data.liveSelected;
    if (data?.state) applyState(data.state);
    if (!ok || data?.ok === false) {
      setMessage(chatMessage, responseMessage(data, 'Provider selection was refused.'), 'error');
    } else if (providerId === 'gpt-live') {
      chatModelSelections[providerId] = liveState?.model ?? model ?? '';
      setMessage(chatMessage, 'Input mode: GPT-Live (typed WebSocket). No microphone permission is used.', 'ok');
    } else {
      chatModelSelections[providerId] = conversationState?.model ?? model ?? '';
      setMessage(chatMessage, `Input mode: ${conversationState?.providerLabel ?? providerId} · ${conversationState?.model ?? model ?? ''}.`, 'ok');
    }
    await loadProviderStatuses();
  } catch (error) {
    setMessage(chatMessage, error instanceof Error ? error.message : String(error), 'error');
  }
}

async function sendLiveMessage(message) {
  chatInput.value = '';
  resizeChatInput();
  chatStickToBottom = true;
  chatSending = true;
  setMessage(liveMessage, 'Sending typed message to GPT-Live...', '');
  updateChatButtons();
  try {
    const speak = Boolean(liveSpeakToggle && liveSpeakToggle.checked);
    const { data, ok } = await http('/api/studio/live/message', { method: 'POST', body: { message, speak } });
    if (data?.live) liveState = data.live;
    if (data?.state) applyState(data.state);
    if (data?.conversation) conversationState = data.conversation;
    const accepted = ok && data?.ok !== false;
    if (accepted && data?.audio && Array.isArray(data.audio.chunks) && data.audio.chunks.length > 0 && speak) {
      const played = playPcmAudioChunks(data.audio.chunks);
      setMessage(liveMessage, `${data.reply ?? 'Response received.'}${played ? ' (audio playing)' : ''}`, 'ok');
    } else {
      setMessage(liveMessage, accepted ? (data?.reply ?? 'Response received.') : responseMessage(data, 'GPT-Live request failed.'), accepted ? 'ok' : 'error');
    }
    await loadProviderStatuses();
    renderChat();
  } catch (error) {
    setMessage(liveMessage, error instanceof Error ? error.message : String(error), 'error');
  } finally {
    chatSending = false;
    renderChat();
  }
}

async function connectLive() {
  setMessage(liveMessage, 'Connecting GPT-Live typed WebSocket...', '');
  try {
    const { data, ok } = await http('/api/studio/live/connect', { method: 'POST', body: {} });
    if (data?.live) liveState = data.live;
    if (data?.state) applyState(data.state);
    setMessage(liveMessage, ok && data?.ok !== false ? 'GPT-Live typed session connected.' : responseMessage(data, 'Could not connect GPT-Live.'), ok && data?.ok !== false ? 'ok' : 'error');
    await loadProviderStatuses();
  } catch (error) {
    setMessage(liveMessage, error instanceof Error ? error.message : String(error), 'error');
  }
}

async function disconnectLive(terminate = false) {
  setMessage(liveMessage, terminate ? 'Ending GPT-Live session...' : 'Disconnecting GPT-Live...', '');
  try {
    const { data, ok } = await http(terminate ? '/api/studio/live/terminate' : '/api/studio/live/disconnect', { method: 'POST', body: {} });
    if (data?.live) liveState = data.live;
    if (data?.state) applyState(data.state);
    setMessage(liveMessage, ok && data?.ok !== false ? (terminate ? 'GPT-Live session ended cleanly.' : 'GPT-Live disconnected.') : responseMessage(data, 'Session close failed.'), ok && data?.ok !== false ? 'ok' : 'error');
    await loadProviderStatuses();
  } catch (error) {
    setMessage(liveMessage, error instanceof Error ? error.message : String(error), 'error');
  }
}

async function sendChatMessage() {
  if (chatSending) return;
  const message = chatInput.value.trim();
  if (!message) return;
  if (activeInputMode() === 'gpt-live') {
    await sendLiveMessage(message);
    return;
  }
  const elementId = selectedElementIdForChat();
  const body = {
    message,
    ...(elementId ? { selectedElementId: elementId, selectedSource } : { selectedElementId: null }),
  };
  chatInput.value = '';
  resizeChatInput();
  chatStickToBottom = true;
  chatSending = true;
  setMessage(chatMessage, 'Generating response...', '');
  updateChatButtons();
  try {
    const { data, ok } = await http('/api/studio/chat', { method: 'POST', body });
    if (data?.state) applyState(data.state);
    if (data?.conversation) {
      conversationState = data.conversation;
      renderChat();
    }
    const accepted = ok && data?.ok !== false;
    const tone = accepted ? 'ok' : data?.cancelled ? '' : 'error';
    setMessage(chatMessage, data?.reply ?? data?.error ?? responseMessage(data, 'Chat request failed.'), tone);
    if (data?.error && !data?.reply) setMessage(chatMessage, data.error, 'error');
  } catch (error) {
    setMessage(chatMessage, error instanceof Error ? error.message : String(error), 'error');
  } finally {
    chatSending = false;
    renderChat();
  }
}

async function stopChatGeneration() {
  if (!chatSending) return;
  setMessage(chatMessage, 'Stopping generation...', '');
  try {
    const { data } = await http('/api/studio/chat/cancel', { method: 'POST', body: {} });
    if (data?.conversation) {
      conversationState = data.conversation;
      renderChat();
    }
    if (data?.state) applyState(data.state);
  } catch (error) {
    setMessage(chatMessage, error instanceof Error ? error.message : String(error), 'error');
  }
}

async function clearChatConversation() {
  if (chatSending) return;
  const confirmed = typeof window.confirm === 'function'
    ? window.confirm('Clear this conversation history? Pending and approved drawing state will not be changed.')
    : false;
  if (!confirmed) return;
  try {
    const { data, ok } = await http('/api/studio/conversation/clear', { method: 'POST', body: {} });
    if (data?.conversation) conversationState = data.conversation;
    if (data?.state) applyState(data.state);
    renderChat();
    setMessage(chatMessage, ok && data?.ok !== false ? 'Conversation cleared. Drawing state was not changed.' : responseMessage(data, 'Could not clear conversation.'), ok && data?.ok !== false ? 'ok' : 'error');
  } catch (error) {
    setMessage(chatMessage, error instanceof Error ? error.message : String(error), 'error');
  }
}


async function loadBuiltInScenario(id) {
  try {
    const { data, ok } = await http('/api/studio/load', { method: 'POST', body: { scenarioId: id } });
    if (!ok || !data.state) {
      setMessage(scenarioMessage, responseMessage(data, 'Could not load scenario.'), 'error');
      return;
    }
    selectedSource = data.state.documents?.approved ? 'approved' : data.state.documents?.pending ? 'pending' : 'approved';
    selectedElementKey = null;
    applyState(data.state, `Loaded ${data.state.scenario.title}.`, 'ok');
    setMessage(scenarioMessage, `Loaded built-in scenario ${id}.`, 'ok');
  } catch (error) {
    setMessage(scenarioMessage, error instanceof Error ? error.message : String(error), 'error');
  }
}

async function resetScenario() {
  try {
    const { data, ok } = await http('/api/studio/reset', { method: 'POST', body: {} });
    if (!ok || !data.state) {
      setMessage(controlMessage, responseMessage(data, 'Could not reset scenario.'), 'error');
      return;
    }
    selectedSource = data.state.documents?.approved ? 'approved' : 'approved';
    selectedElementKey = null;
    applyState(data.state, `Reset scenario ${data.state.scenario.id}.`, 'ok');
  } catch (error) {
    setMessage(controlMessage, error instanceof Error ? error.message : String(error), 'error');
  }
}

async function loadCustomScenario() {
  let parsed;
  try {
    parsed = JSON.parse(customScenarioJson.value);
  } catch {
    setMessage(scenarioMessage, 'Custom scenario is not valid JSON.', 'error');
    return;
  }
  try {
    const { data, ok } = await http('/api/studio/load', { method: 'POST', body: { scenario: parsed } });
    if (!ok || !data.state) {
      setMessage(scenarioMessage, responseMessage(data, 'Custom scenario was refused.'), 'error');
      return;
    }
    selectedSource = 'approved';
    selectedElementKey = null;
    applyState(data.state, `Loaded custom scenario ${data.state.scenario.id}.`, 'ok');
    setMessage(scenarioMessage, `Loaded custom scenario ${data.state.scenario.id}.`, 'ok');
  } catch (error) {
    setMessage(scenarioMessage, error instanceof Error ? error.message : String(error), 'error');
  }
}

async function runScenario() {
  try {
    const { data, ok } = await http('/api/studio/run', { method: 'POST', body: {} });
    if (!ok || !data.state) {
      setMessage(controlMessage, responseMessage(data, 'Could not run scenario.'), 'error');
      return;
    }
    applyState(data.state, `Scenario ${data.state.scenario.id}: ${data.state.scenarioStatus} (${data.state.position}/${data.state.scenario.stepCount}).`, data.state.scenarioStatus === 'passed' ? 'ok' : 'error');
  } catch (error) {
    setMessage(controlMessage, error instanceof Error ? error.message : String(error), 'error');
  }
}

async function stepScenario() {
  try {
    const { data, ok } = await http('/api/studio/step', { method: 'POST', body: {} });
    if (!ok || !data.state) {
      setMessage(controlMessage, responseMessage(data, 'Step refused.'), 'error');
      if (data.state) applyState(data.state);
      return;
    }
    const step = data.step;
    const summary = step ? `Step ${step.step}: ${step.action} - ${step.passed ? 'passed' : `failed (${step.failureReasons.join('; ')})`}` : 'Step executed.';
    applyState(data.state, summary, step?.passed ? 'ok' : 'error');
  } catch (error) {
    setMessage(controlMessage, error instanceof Error ? error.message : String(error), 'error');
  }
}

async function postInteractive(path, body, successMessage) {
  try {
    const { data, ok } = await http(path, { method: 'POST', body });
    if (data.state) applyState(data.state);
    const accepted = ok && data.ok !== false;
    setMessage(controlMessage, accepted ? successMessage : responseMessage(data, 'Action refused.'), accepted ? 'ok' : 'error');
    return { data, ok: accepted };
  } catch (error) {
    setMessage(controlMessage, error instanceof Error ? error.message : String(error), 'error');
    return { data: null, ok: false };
  }
}

async function directorAction(action, extra = {}, successMessage = 'Director action accepted.') {
  return postInteractive('/api/studio/director', { action, ...extra }, successMessage);
}

function readPatchEditor() {
  let parsed;
  try {
    parsed = JSON.parse(patchJson.value);
  } catch {
    setMessage(patchMessage, 'Patch workspace contains invalid JSON.', 'error');
    renderPatchFindings([]);
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    setMessage(patchMessage, 'Patch JSON must be an object with baseRevision, requestId and ops.', 'error');
    renderPatchFindings([]);
    return null;
  }
  return parsed;
}

async function validatePatch() {
  const payload = readPatchEditor();
  if (!payload) return;
  try {
    const { data } = await http('/api/studio/patch/validate', { method: 'POST', body: payload });
    setMessage(patchMessage, responseMessage(data, 'Validation complete.'), data.ok ? 'ok' : 'error');
    renderPatchFindings(data.findings ?? []);
  } catch (error) {
    setMessage(patchMessage, error instanceof Error ? error.message : String(error), 'error');
  }
}

async function applyPatch() {
  const payload = readPatchEditor();
  if (!payload) return;
  try {
    const { data, ok } = await http('/api/studio/patch', { method: 'POST', body: payload });
    if (data.state) applyState(data.state);
    const accepted = ok && data.ok !== false;
    setMessage(patchMessage, accepted ? (data.message ?? 'Patch applied.') : responseMessage(data, 'Patch rejected.'), accepted ? 'ok' : 'error');
    renderPatchFindings(data.findings ?? []);
  } catch (error) {
    setMessage(patchMessage, error instanceof Error ? error.message : String(error), 'error');
  }
}

function memoryTime(timestamp) {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) return 'unknown time';
  try {
    return new Date(timestamp).toISOString().replace('T', ' ').slice(0, 19);
  } catch {
    return String(timestamp);
  }
}

async function loadMemory(search = memorySearch?.value ?? '') {
  try {
    const query = typeof search === 'string' && search.trim() ? `?q=${encodeURIComponent(search.trim())}` : '';
    const { data, ok } = await http(`/api/studio/memory${query}`);
    if (!ok || !data.memory) {
      if (memoryMessage) setMessage(memoryMessage, responseMessage(data, 'Could not read visual memory.'), 'error');
      return;
    }
    memoryState = data.memory;
    if (memoryMessage) {
      if (Array.isArray(memoryState.problems) && memoryState.problems.length > 0) setMessage(memoryMessage, memoryState.problems.join(' '), 'error');
      else if (!memoryState.enabled) setMessage(memoryMessage, memoryState.message, '');
    }
    renderMemory();
  } catch (error) {
    if (memoryMessage) setMessage(memoryMessage, error instanceof Error ? error.message : String(error), 'error');
  }
}

function renderMemory() {
  if (!memoryList || !memoryStatusBadge) return;
  const memory = memoryState;
  const enabled = memory?.enabled === true;
  memoryStatusBadge.textContent = enabled ? 'ON' : 'OFF';
  memoryStatusBadge.className = `badge ${enabled ? 'ok' : 'bad'}`;
  memoryStatusBadge.title = memory?.message ?? '';
  if (memorySave) memorySave.disabled = !enabled;
  if (memorySaveNew) memorySaveNew.disabled = !enabled;
  memoryList.textContent = '';
  const drawings = Array.isArray(memory?.drawings) ? memory.drawings : [];
  if (!enabled) {
    const empty = document.createElement('div');
    empty.className = 'memory-empty';
    empty.textContent = memory?.message ?? 'Visual memory is disabled. Set VISUAL_MEMORY_ENABLED=1 to save approved drawings locally.';
    memoryList.appendChild(empty);
    return;
  }
  if (drawings.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'memory-empty';
    empty.textContent = memorySearch?.value?.trim() ? 'No saved drawings match that search.' : 'No saved drawings yet. Save an approved drawing to keep a local snapshot.';
    memoryList.appendChild(empty);
    return;
  }
  for (const drawing of drawings) {
    const card = document.createElement('div');
    card.className = `memory-card${drawing.active ? ' active' : ''}`;
    card.dataset.drawingId = drawing.drawingId;
    const head = document.createElement('div');
    head.className = 'memory-card-head';
    const titleWrap = document.createElement('div');
    const title = document.createElement('div');
    title.className = 'memory-card-title';
    title.textContent = drawing.title;
    const meta = document.createElement('div');
    meta.className = 'memory-card-meta';
    meta.textContent = `v${drawing.latest.version} · approved r${drawing.latest.approvedRevision} · ${memoryTime(drawing.updatedAt)}${drawing.active ? ' · active' : ''}`;
    titleWrap.append(title, meta);
    head.appendChild(titleWrap);
    if (drawing.active) {
      const badge = document.createElement('span');
      badge.className = 'badge ok';
      badge.textContent = 'ACTIVE';
      head.appendChild(badge);
    }
    card.appendChild(head);
    if (Array.isArray(drawing.tags) && drawing.tags.length > 0) {
      const tags = document.createElement('div');
      tags.className = 'memory-card-tags';
      for (const tag of drawing.tags) {
        const chip = document.createElement('span');
        chip.className = 'memory-tag';
        chip.textContent = tag;
        tags.appendChild(chip);
      }
      card.appendChild(tags);
    }
    const thumb = document.createElement('div');
    thumb.className = 'memory-thumb';
    try {
      mountVisual(thumb, drawing.latest.document, { reducedMotion: true });
    } catch {
      thumb.textContent = 'Thumbnail could not be rendered.';
    }
    card.appendChild(thumb);
    const desc = document.createElement('div');
    desc.className = 'memory-desc';
    desc.textContent = drawing.latest.semanticDescription;
    card.appendChild(desc);
    const versions = document.createElement('div');
    versions.className = 'memory-versions';
    const versionList = Array.isArray(drawing.versions) ? [...drawing.versions].sort((left, right) => right.version - left.version) : [];
    for (const entry of versionList) {
      const row = document.createElement('div');
      row.className = 'memory-version-row';
      const label = document.createElement('span');
      label.textContent = `v${entry.version} · r${entry.approvedRevision} · ${memoryTime(entry.capturedAt)}`;
      row.appendChild(label);
      const restore = document.createElement('button');
      restore.type = 'button';
      restore.className = 'btn ghost small';
      restore.textContent = 'Restore';
      restore.dataset.memoryRecord = entry.recordId;
      restore.addEventListener('click', () => void restoreMemory({ recordId: entry.recordId, drawingId: drawing.drawingId }));
      row.appendChild(restore);
      versions.appendChild(row);
    }
    card.appendChild(versions);
    const actions = document.createElement('div');
    actions.className = 'memory-actions';
    const restoreLatest = document.createElement('button');
    restoreLatest.type = 'button';
    restoreLatest.className = 'btn primary small';
    restoreLatest.textContent = 'Restore latest into pending';
    restoreLatest.addEventListener('click', () => void restoreMemory({ recordId: drawing.latest.recordId, drawingId: drawing.drawingId }));
    const compare = document.createElement('button');
    compare.type = 'button';
    compare.className = 'btn small';
    compare.textContent = 'Compare';
    compare.addEventListener('click', () => void compareMemory(drawing.drawingId));
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'btn danger small';
    remove.textContent = 'Delete';
    remove.addEventListener('click', () => void deleteMemory({ drawingId: drawing.drawingId }));
    actions.append(restoreLatest, compare, remove);
    card.appendChild(actions);
    memoryList.appendChild(card);
  }
}

async function saveMemory(newDrawing = false) {
  try {
    const body = {
      ...(memoryTitle?.value?.trim() ? { title: memoryTitle.value.trim() } : {}),
      ...(memoryTags?.value?.trim() ? { tags: memoryTags.value.trim() } : {}),
      ...(newDrawing ? { newDrawing: true } : {}),
    };
    const { data, ok } = await http('/api/studio/memory/save', { method: 'POST', body });
    if (data?.memory) {
      memoryState = data.memory;
      renderMemory();
    }
    if (data?.state) applyState(data.state);
    const accepted = ok && data?.ok !== false;
    setMessage(memoryMessage, accepted ? (data.message ?? 'Saved approved drawing.') : responseMessage(data, 'Visual memory save refused.'), accepted ? 'ok' : 'error');
    if (accepted) {
      if (memoryTitle) memoryTitle.value = '';
      if (memoryTags) memoryTags.value = '';
      await loadMemory();
    }
  } catch (error) {
    setMessage(memoryMessage, error instanceof Error ? error.message : String(error), 'error');
  }
}

async function restoreMemory(payload) {
  try {
    const { data, ok } = await http('/api/studio/memory/restore', { method: 'POST', body: payload });
    if (data?.memory) {
      memoryState = data.memory;
      renderMemory();
    }
    if (data?.state) {
      if (data.state.snapshot?.pendingRevision !== null && data.state.snapshot?.pendingRevision !== undefined) selectedSource = 'pending';
      applyState(data.state);
    }
    const accepted = ok && data?.ok !== false;
    setMessage(memoryMessage, accepted ? (data.message ?? 'Restored snapshot into pending preview.') : responseMessage(data, 'Restore refused.'), accepted ? 'ok' : 'error');
    await loadMemory();
    setMessage(memoryMessage, accepted ? (data.message ?? 'Restored snapshot into pending preview.') : responseMessage(data, 'Restore refused.'), accepted ? 'ok' : 'error');
  } catch (error) {
    setMessage(memoryMessage, error instanceof Error ? error.message : String(error), 'error');
  }
}

async function compareMemory(drawingId) {
  try {
    const { data, ok } = await http('/api/studio/memory/compare', { method: 'POST', body: drawingId ? { drawingId } : {} });
    const accepted = ok && data?.ok !== false;
    setMessage(memoryMessage, accepted ? (data.summary ?? 'Compared drawing versions.') : responseMessage(data, 'Compare refused.'), accepted ? 'ok' : 'error');
  } catch (error) {
    setMessage(memoryMessage, error instanceof Error ? error.message : String(error), 'error');
  }
}

async function deleteMemory(payload) {
  const confirmed = typeof window.confirm === 'function'
    ? window.confirm('Delete this saved drawing from local visual memory? This cannot be undone.')
    : false;
  if (!confirmed) return;
  try {
    const { data, ok } = await http('/api/studio/memory/delete', { method: 'POST', body: payload });
    const accepted = ok && data?.ok !== false;
    setMessage(memoryMessage, accepted ? (data.message ?? 'Deleted saved drawing.') : responseMessage(data, 'Delete refused.'), accepted ? 'ok' : 'error');
    await loadMemory();
    setMessage(memoryMessage, accepted ? (data.message ?? 'Deleted saved drawing.') : responseMessage(data, 'Delete refused.'), accepted ? 'ok' : 'error');
  } catch (error) {
    setMessage(memoryMessage, error instanceof Error ? error.message : String(error), 'error');
  }
}

function bindEvents() {
  $('reset-scenario').addEventListener('click', () => void resetScenario());
  $('reset-run').addEventListener('click', () => void resetScenario());
  $('load-custom-scenario').addEventListener('click', () => void loadCustomScenario());
  customScenarioFile.addEventListener('change', async () => {
    const file = customScenarioFile.files?.[0];
    if (!file) return;
    try {
      customScenarioJson.value = await file.text();
      setMessage(scenarioMessage, `Loaded file ${file.name} into the editor.`, '');
    } catch (error) {
      setMessage(scenarioMessage, error instanceof Error ? error.message : String(error), 'error');
    }
  });

  sourceApproved.addEventListener('click', () => {
    if (!state?.documents?.approved) return;
    selectedSource = 'approved';
    selectedElementKey = null;
    reportSelection();
    lastSource = selectedSource;
    renderCanvas({ fit: false });
    renderInspector();
    renderControls();
  });
  sourcePending.addEventListener('click', () => {
    if (!state?.documents?.pending) return;
    selectedSource = 'pending';
    selectedElementKey = null;
    reportSelection();
    lastSource = selectedSource;
    renderCanvas({ fit: false });
    renderInspector();
    renderControls();
  });

  toggleMotion.addEventListener('click', () => {
    reducedMotion = !reducedMotion;
    renderControls();
    renderCanvas({ fit: false });
  });
  togglePauseAnimation.addEventListener('click', () => toggleAnimationPause());
  sampleAnimation.addEventListener('click', () => sampleAnimationAt(Number(animationTime.value)));
  animationTime.addEventListener('input', () => {
    animationTimeLabel.textContent = `${animationTime.value} ms`;
  });
  animationTime.addEventListener('change', () => sampleAnimationAt(Number(animationTime.value)));
  for (const [key, button] of Object.entries(overlayButtons)) {
    if (!button) continue;
    button.addEventListener('click', () => {
      overlayState[key] = !overlayState[key];
      button.classList.toggle('active', overlayState[key]);
      button.setAttribute('aria-pressed', String(overlayState[key]));
      renderOverlay();
    });
  }
  exportSpatialReport.addEventListener('click', () => downloadSpatialReport());
  if (runTimeline) runTimeline.addEventListener('click', () => void runTimelineInspection());
  if (applyClearance) applyClearance.addEventListener('click', () => applyClearanceValue());
  if (exportQualityReport) exportQualityReport.addEventListener('click', () => downloadQualityReport());
  if (inspectDrawing) inspectDrawing.addEventListener('click', () => void inspectCorrectionDrawing());
  if (generateProposals) generateProposals.addEventListener('click', () => void generateCorrectionProposals());
  if (acceptProposal) acceptProposal.addEventListener('click', () => void acceptSelectedCorrectionProposal());
  if (rejectProposal) rejectProposal.addEventListener('click', () => rejectSelectedCorrectionProposal());
  if (undoCorrection) undoCorrection.addEventListener('click', () => void undoAcceptedCorrection());
  if (exportCorrectionReport) exportCorrectionReport.addEventListener('click', () => downloadCorrectionReport());
  $('zoom-out').addEventListener('click', () => setZoom(zoom / 1.2));
  $('zoom-in').addEventListener('click', () => setZoom(zoom * 1.2));
  $('fit-canvas').addEventListener('click', () => fitCanvas());
  gridToggle.addEventListener('click', () => {
    gridVisible = !gridVisible;
    gridLayer.hidden = !gridVisible;
    gridToggle.setAttribute('aria-pressed', String(gridVisible));
    gridToggle.classList.toggle('active', gridVisible);
  });
  fullscreenCanvas.addEventListener('click', async () => {
    try {
      if (!document.fullscreenElement) await centerPanel.requestFullscreen();
      else await document.exitFullscreen();
    } catch (error) {
      setMessage(controlMessage, `Fullscreen unavailable: ${error instanceof Error ? error.message : String(error)}`, 'error');
    }
  });
  document.addEventListener('fullscreenchange', () => {
    fullscreenCanvas.textContent = document.fullscreenElement ? 'Exit fullscreen' : 'Fullscreen';
    if (document.fullscreenElement) window.setTimeout(() => fitCanvas(), 0);
  });

  canvasViewport.addEventListener('wheel', (event) => {
    event.preventDefault();
    const factor = Math.exp(-event.deltaY * 0.0012);
    setZoom(zoom * factor, event.clientX, event.clientY);
  }, { passive: false });
  canvasViewport.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    drag = { startX: event.clientX, startY: event.clientY, panX, panY, moved: false };
    canvasViewport.setPointerCapture?.(event.pointerId);
  });
  canvasViewport.addEventListener('pointermove', (event) => {
    if (!drag) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
    panX = drag.panX + dx;
    panY = drag.panY + dy;
    applyTransform();
  });
  const finishDrag = (event) => {
    if (!drag) return;
    const moved = drag.moved;
    drag = null;
    canvasViewport.releasePointerCapture?.(event.pointerId);
    if (moved) {
      suppressCanvasClick = true;
      window.setTimeout(() => { suppressCanvasClick = false; }, 0);
    }
  };
  canvasViewport.addEventListener('pointerup', finishDrag);
  canvasViewport.addEventListener('pointercancel', finishDrag);
  canvasMount.addEventListener('click', (event) => {
    if (suppressCanvasClick) return;
    const target = event.target;
    const closest = target && typeof target.closest === 'function' ? target.closest('[data-sketch-id]') : null;
    if (!closest) return;
    const id = closest.getAttribute('data-sketch-id');
    const componentEl = closest.closest ? closest.closest('[data-component-id]') : null;
    const componentId = componentEl ? componentEl.getAttribute('data-component-id') : null;
    if (!id || !componentId) return;
    selectedElementKey = elementKey(componentId, id);
    reportSelection();
    renderInspector();
    highlightSelected();
    renderOverlay();
  });
  canvasViewport.addEventListener('click', (event) => {
    if (suppressCanvasClick) return;
    if (!spatialReport || !selectedDocument()) return;
    const svg = currentSvg();
    if (!svg || typeof svg.getScreenCTM !== 'function' || typeof DOMPoint !== 'function') return;
    try {
      const matrix = svg.getScreenCTM();
      if (!matrix) return;
      const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
      lastHitTest = hitTestSpatialPoint(spatialReport, { x: point.x, y: point.y }, { space: 'document' });
      renderFreeSpaceInspector();
      refreshQualityReport();
    } catch {
      // Hit testing is optional and must not interfere with normal selection.
    }
  });

  $('run-scenario').addEventListener('click', () => void runScenario());
  $('step-scenario').addEventListener('click', () => void stepScenario());
  $('approve-pending').addEventListener('click', () => {
    const revision = state?.snapshot?.pendingRevision;
    if (revision === null || revision === undefined) return;
    void directorAction('approve', { revision }, `Approved exact pending revision ${revision}.`);
  });
  $('reject-pending').addEventListener('click', () => void directorAction('reject', {}, 'Rejected the pending draft.'));
  $('undo-canvas').addEventListener('click', () => void directorAction('undo', {}, 'Undid the previous approved revision.'));
  $('undo-pending').addEventListener('click', () => void directorAction('pending-undo', {}, 'Undid the last pending revision.'));
  if (draftInspectionToggle) draftInspectionToggle.addEventListener('change', () => void directorAction('working-draft-inspection', { enabled: draftInspectionToggle.checked }, `Working-draft inspection ${draftInspectionToggle.checked ? 'authorized' : 'revoked'}.`));
  $('clear-canvas').addEventListener('click', () => void directorAction('clear', {}, 'Cleared the live canvas.'));
  authoringToggle.addEventListener('change', () => void directorAction('authoring', { enabled: authoringToggle.checked }, `Authoring ${authoringToggle.checked ? 'enabled' : 'disabled'}.`));
  directToggle.addEventListener('change', () => void directorAction('direct', { enabled: directToggle.checked }, `Direct mode ${directToggle.checked ? 'enabled' : 'disabled'}.`));
  $('simulate-rollover').addEventListener('click', () => void postInteractive('/api/studio/rollover', {}, 'Simulated session rollover and rebuilt the continuity briefing.'));
  $('stop-show').addEventListener('click', () => void postInteractive('/api/studio/stage', { command: { type: 'emergency-stop' } }, 'STOP latched.'));
  $('recover-show').addEventListener('click', () => void postInteractive('/api/studio/stage', { command: { type: 'clear-emergency' } }, 'STOP cleared and stage recovered.'));
  $('validate-patch').addEventListener('click', () => void validatePatch());
  $('apply-patch').addEventListener('click', () => void applyPatch());
  $('scroll-history').addEventListener('click', () => { eventHistory.scrollTop = eventHistory.scrollHeight; });
  renderChatExamples();
  if (toggleChat) {
    toggleChat.addEventListener('click', () => {
      chatCollapsed = !chatCollapsed;
      chatPanel.classList.toggle('collapsed', chatCollapsed);
      toggleChat.textContent = chatCollapsed ? 'Expand' : 'Collapse';
      toggleChat.setAttribute('aria-expanded', String(!chatCollapsed));
    });
  }
  if (chatScroll) {
    chatScroll.addEventListener('scroll', () => {
      chatStickToBottom = chatIsNearBottom();
    });
  }
  if (chatInput) {
    chatInput.addEventListener('input', () => {
      resizeChatInput();
      updateChatButtons();
    });
    chatInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        void sendChatMessage();
      }
    });
  }
  if (chatSend) chatSend.addEventListener('click', () => void sendChatMessage());
  if (chatStop) chatStop.addEventListener('click', () => void stopChatGeneration());
  if (chatClear) chatClear.addEventListener('click', () => void clearChatConversation());
  if (liveConnect) liveConnect.addEventListener('click', () => void connectLive());
  if (liveDisconnect) liveDisconnect.addEventListener('click', () => void disconnectLive(false));
  if (liveTerminate) liveTerminate.addEventListener('click', () => void disconnectLive(true));
  if (chatRefreshModels) chatRefreshModels.addEventListener('click', () => void loadProviderStatuses(true));
  if (memorySave) memorySave.addEventListener('click', () => void saveMemory(false));
  if (memorySaveNew) memorySaveNew.addEventListener('click', () => void saveMemory(true));
  if (memoryRefresh) memoryRefresh.addEventListener('click', () => void loadMemory(memorySearch?.value ?? ''));
  if (memorySearch) {
    memorySearch.addEventListener('input', () => {
      if (memorySearchTimer) clearTimeout(memorySearchTimer);
      memorySearchTimer = setTimeout(() => void loadMemory(memorySearch.value), 150);
    });
  }
  if (chatProviderSelect) {
    chatProviderSelect.addEventListener('change', () => {
      const nextProvider = chatProviderSelect.value;
      const status = providerStatuses.find((entry) => entry.id === nextProvider);
      const nextModel = chatModelSelections[nextProvider] ?? status?.selectedModel ?? undefined;
      void selectChatProvider(nextProvider, nextModel);
    });
  }
  if (chatModelSelect) {
    chatModelSelect.addEventListener('change', () => {
      const currentProvider = conversationState?.providerId ?? (chatProviderSelect ? chatProviderSelect.value : 'simulator');
      void selectChatProvider(currentProvider, chatModelSelect.value);
    });
  }
  resizeChatInput();
  window.addEventListener('resize', () => { if (state) applyTransform(); });
}

async function boot() {
  bindEvents();
  try {
    const scenariosResult = await http('/api/studio/scenarios');
    if (!scenariosResult.ok) throw new Error(responseMessage(scenariosResult.data, 'Could not load scenarios.'));
    scenarios = Array.isArray(scenariosResult.data.scenarios) ? scenariosResult.data.scenarios : [];
    const stateResult = await http('/api/studio/state');
    if (!stateResult.ok) throw new Error(responseMessage(stateResult.data, 'Could not load studio state.'));
    applyState(stateResult.data);
    await loadProviderStatuses();
    await loadMemory();
  } catch (error) {
    setMessage(controlMessage, error instanceof Error ? error.message : String(error), 'error');
    setMessage(scenarioMessage, 'Canvas Studio could not reach its loopback coordinator.', 'error');
  }
}

void boot();
