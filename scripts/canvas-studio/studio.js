import { mountVisual } from '/studio/visual.js';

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
const gridLayer = $('grid-layer');
const canvasEmpty = $('canvas-empty');
const visibilityBanner = $('visibility-banner');
const canvasDocLabel = $('canvas-doc-label');
const canvasSelectionLabel = $('canvas-selection-label');
const sourceApproved = $('source-approved');
const sourcePending = $('source-pending');
const toggleMotion = $('toggle-motion');
const zoomLabel = $('zoom-label');
const gridToggle = $('grid-toggle');
const fullscreenCanvas = $('fullscreen-canvas');
const inspectorSource = $('inspector-source');
const inspectorDocument = $('inspector-document');
const elementTree = $('element-tree');
const elementProperties = $('element-properties');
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

let state = null;
let scenarios = [];
let selectedSource = 'approved';
let selectedElementId = null;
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

function sketchElements(document) {
  if (!document) return [];
  const component = document.components?.find((entry) => entry.kind === 'sketch');
  return component && Array.isArray(component.elements) ? component.elements : [];
}

function findElement(elements, id) {
  if (!id || !Array.isArray(elements)) return null;
  for (const element of elements) {
    if (!element || typeof element !== 'object') continue;
    if (element.id === id) return element;
    if (element.kind === 'group' && Array.isArray(element.children)) {
      const nested = findElement(element.children, id);
      if (nested) return nested;
    }
  }
  return null;
}

function countElements(elements) {
  if (!Array.isArray(elements)) return 0;
  let total = 0;
  for (const element of elements) {
    if (!element || typeof element !== 'object') continue;
    total += 1;
    if (element.kind === 'group' && Array.isArray(element.children)) total += countElements(element.children);
  }
  return total;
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
}

function highlightSelected() {
  if (!canvasMount) return;
  const groups = canvasMount.querySelectorAll('[data-sketch-id]');
  for (const group of groups) {
    if (selectedElementId && group.getAttribute('data-sketch-id') === selectedElementId) group.classList.add('sketch-selected');
    else group.classList.remove('sketch-selected');
  }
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
      gridLayer.hidden = !gridVisible;
      canvasDocLabel.textContent = `${selectedSource === 'pending' ? 'Pending' : 'Approved'} ${visualDocument.id} - revision ${revision}`;
      if (options.fit) fitCanvas();
      else applyTransform();
      highlightSelected();
    }
  }
  canvasSelectionLabel.textContent = selectedElementId ? `Selected: ${selectedElementId}` : 'No element selected';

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
}

function renderInspector() {
  if (!state) return;
  const visualDocument = selectedDocument();
  const revision = selectedRevision();
  const elements = sketchElements(visualDocument);
  inspectorSource.textContent = selectedSource === 'pending' ? 'Pending' : 'Approved';
  inspectorSource.className = `badge${selectedSource === 'pending' ? ' bad' : ' ok'}`;

  inspectorDocument.textContent = '';
  const docTitle = document.createElement('div');
  docTitle.className = 'doc-title';
  docTitle.textContent = visualDocument ? `${visualDocument.id} - ${selectedSource} revision ${revision}` : `No ${selectedSource} document`;
  const docSub = document.createElement('div');
  docSub.className = 'doc-sub';
  docSub.textContent = visualDocument
    ? `${visualDocument.components?.length ?? 0} component(s) - ${countElements(elements)} element(s) - ${visualDocument.components?.every((component) => component.illustrative === true) ? 'illustrative' : 'mixed provenance'}`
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
  if (elements.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'tree-empty';
    empty.textContent = 'No elements in this document.';
    elementTree.appendChild(empty);
  } else {
    const appendNodes = (list, depth) => {
      for (const element of list) {
        if (!element || typeof element !== 'object') continue;
        const item = document.createElement('button');
        item.type = 'button';
        item.className = `tree-item${selectedElementId === element.id ? ' selected' : ''}`;
        item.style.paddingLeft = `${8 + depth * 14}px`;
        item.textContent = `${element.kind} ${element.id}`;
        item.addEventListener('click', () => {
          selectedElementId = element.id;
          canvasSelectionLabel.textContent = `Selected: ${selectedElementId}`;
          renderInspector();
          highlightSelected();
        });
        elementTree.appendChild(item);
        if (element.kind === 'group' && Array.isArray(element.children)) appendNodes(element.children, depth + 1);
      }
    };
    appendNodes(elements, 0);
  }

  const selected = findElement(elements, selectedElementId);
  if (selected) {
    elementProperties.textContent = JSON.stringify(selected, null, 2);
  } else {
    if (selectedElementId) selectedElementId = null;
    elementProperties.textContent = 'Select an element in the hierarchy or click a sketch element in the canvas.';
  }
  canvasSelectionLabel.textContent = selectedElementId ? `Selected: ${selectedElementId}` : 'No element selected';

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
  ]);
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
  $('stop-show').disabled = snapshot.stageStopped;
  $('recover-show').disabled = !snapshot.stageStopped;
  authoringToggle.checked = snapshot.authoring === true;
  directToggle.checked = snapshot.directMode === true;
  toggleMotion.textContent = `Animation: ${reducedMotion ? 'Reduced' : 'On'}`;
  gridToggle.setAttribute('aria-pressed', String(gridVisible));
  gridToggle.classList.toggle('active', gridVisible);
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
  if (scenarioChanged || sourceChanged) selectedElementId = null;
  const selected = selectedDocument();
  if (selectedElementId && !findElement(sketchElements(selected), selectedElementId)) selectedElementId = null;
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
  if (messageText !== undefined) setMessage(controlMessage, messageText, tone);
}

async function loadBuiltInScenario(id) {
  try {
    const { data, ok } = await http('/api/studio/load', { method: 'POST', body: { scenarioId: id } });
    if (!ok || !data.state) {
      setMessage(scenarioMessage, responseMessage(data, 'Could not load scenario.'), 'error');
      return;
    }
    selectedSource = data.state.documents?.approved ? 'approved' : data.state.documents?.pending ? 'pending' : 'approved';
    selectedElementId = null;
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
    selectedElementId = null;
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
    selectedElementId = null;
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
    selectedElementId = null;
    lastSource = selectedSource;
    renderCanvas({ fit: false });
    renderInspector();
    renderControls();
  });
  sourcePending.addEventListener('click', () => {
    if (!state?.documents?.pending) return;
    selectedSource = 'pending';
    selectedElementId = null;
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
    if (!id) return;
    selectedElementId = id;
    renderInspector();
    highlightSelected();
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
  $('clear-canvas').addEventListener('click', () => void directorAction('clear', {}, 'Cleared the live canvas.'));
  authoringToggle.addEventListener('change', () => void directorAction('authoring', { enabled: authoringToggle.checked }, `Authoring ${authoringToggle.checked ? 'enabled' : 'disabled'}.`));
  directToggle.addEventListener('change', () => void directorAction('direct', { enabled: directToggle.checked }, `Direct mode ${directToggle.checked ? 'enabled' : 'disabled'}.`));
  $('simulate-rollover').addEventListener('click', () => void postInteractive('/api/studio/rollover', {}, 'Simulated session rollover and rebuilt the continuity briefing.'));
  $('stop-show').addEventListener('click', () => void postInteractive('/api/studio/stage', { command: { type: 'emergency-stop' } }, 'STOP latched.'));
  $('recover-show').addEventListener('click', () => void postInteractive('/api/studio/stage', { command: { type: 'clear-emergency' } }, 'STOP cleared and stage recovered.'));
  $('validate-patch').addEventListener('click', () => void validatePatch());
  $('apply-patch').addEventListener('click', () => void applyPatch());
  $('scroll-history').addEventListener('click', () => { eventHistory.scrollTop = eventHistory.scrollHeight; });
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
  } catch (error) {
    setMessage(controlMessage, error instanceof Error ? error.message : String(error), 'error');
    setMessage(scenarioMessage, 'Canvas Studio could not reach its loopback coordinator.', 'error');
  }
}

void boot();
