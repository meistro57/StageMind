// StageMind Node Composer — pure client-side graph helpers (Mission 029 & 030).
//
// Mirrors the closed server registry for editor ergonomics (typed connection
// checks, stable IDs, collision-free placement, tidy auto-layout, actionable
// validation hints and default node properties). The server remains the
// authority for validation, compilation, ownership and persistence.

export const NODE_COMPOSER_SCHEMA_VERSION = 1;

export const NODE_COMPOSER_PORT_META = {
  flow: {
    type: 'flow',
    label: 'Show chain',
    shortLabel: 'Flow',
    color: '#f2a93b',
    description: 'Orders scenes from Start through each Scene to End.',
  },
  visual: {
    type: 'visual',
    label: 'Visual',
    shortLabel: 'Visual',
    color: '#7fd6e8',
    description: 'Attaches a declarative chart, diagram or progressive-text visual.',
  },
  world: {
    type: 'world',
    label: 'Living World',
    shortLabel: 'World',
    color: '#b9a0f5',
    description: 'Attaches a trusted interactive particle world to a scene.',
  },
  audio: {
    type: 'audio',
    label: 'Audio cue',
    shortLabel: 'Audio',
    color: '#60c896',
    description: 'Attaches a local music bed or sound-effect cue to a scene.',
  },
};

export const NODE_COMPOSER_REGISTRY = {
  start: {
    type: 'start',
    label: 'Start',
    description: 'Begins the linear show chain. Connect its Flow output to your first Scene.',
    inputs: [],
    outputs: [{ id: 'out', type: 'flow', direction: 'output', required: true, label: 'Show chain' }],
  },
  scene: {
    type: 'scene',
    label: 'Scene',
    description: 'One presentation scene with optional Visual, Living World and Audio attachments.',
    inputs: [
      { id: 'in', type: 'flow', direction: 'input', required: true, label: 'Show chain' },
      { id: 'visual', type: 'visual', direction: 'input', required: false, label: 'Visual' },
      { id: 'world', type: 'world', direction: 'input', required: false, label: 'World' },
      { id: 'audio', type: 'audio', direction: 'input', required: false, label: 'Audio cue' },
    ],
    outputs: [{ id: 'out', type: 'flow', direction: 'output', required: true, label: 'Show chain' }],
  },
  visual: {
    type: 'visual',
    label: 'Visual',
    description: 'Declarative SVG visual (progressive text, chart, timeline or node-link).',
    inputs: [],
    outputs: [{ id: 'out', type: 'visual', direction: 'output', required: true, label: 'Visual' }],
  },
  world: {
    type: 'world',
    label: 'Living World',
    description: 'Trusted particle world background rendered on Stage.',
    inputs: [],
    outputs: [{ id: 'out', type: 'world', direction: 'output', required: true, label: 'World' }],
  },
  audio: {
    type: 'audio',
    label: 'Audio cue',
    description: 'Local music bed or sound-effect cue imported into the draft Assets tab.',
    inputs: [],
    outputs: [{ id: 'out', type: 'audio', direction: 'output', required: true, label: 'Audio' }],
  },
  end: {
    type: 'end',
    label: 'End',
    description: 'Closes the linear show chain after your final Scene.',
    inputs: [{ id: 'in', type: 'flow', direction: 'input', required: true, label: 'Show chain' }],
    outputs: [],
  },
};

export const NODE_COMPOSER_NODE_TYPES = Object.keys(NODE_COMPOSER_REGISTRY);
export const NODE_COMPOSER_VISUAL_TEMPLATES = [
  'progressive-text',
  'bar',
  'line',
  'counter',
  'timeline',
  'node-link',
];

export const NODE_CARD_WIDTH = 248;

export function estimateNodeSize(type) {
  const def = NODE_COMPOSER_REGISTRY[type] ?? { inputs: [], outputs: [] };
  const rows = Math.max(def.inputs.length, def.outputs.length, 1);
  return { width: NODE_CARD_WIDTH, height: 78 + rows * 28 };
}

export function cloneGraph(graph) {
  return JSON.parse(JSON.stringify(graph ?? { schemaVersion: NODE_COMPOSER_SCHEMA_VERSION, nodes: [], edges: [] }));
}

export function portDefinition(nodeType, direction, portId) {
  const definition = NODE_COMPOSER_REGISTRY[nodeType];
  if (!definition) return null;
  const list = direction === 'input' ? definition.inputs : definition.outputs;
  return list.find((port) => port.id === portId) ?? null;
}

function slug(value, fallback) {
  const cleaned = String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return cleaned || fallback;
}

function stableHash(text) {
  let hash = 5381;
  for (let index = 0; index < text.length; index += 1) {
    hash = ((hash << 5) + hash + text.charCodeAt(index)) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export function uniqueNodeId(graph, base) {
  const existing = new Set((graph?.nodes ?? []).map((node) => node?.id).filter(Boolean));
  const stem = slug(base, 'node');
  if (!existing.has(stem)) return stem;
  let counter = 2;
  while (existing.has(`${stem}-${counter}`)) counter += 1;
  return `${stem}-${counter}`;
}

export function uniqueSceneIdInGraph(graph, base, manifest) {
  const existing = new Set();
  for (const node of graph?.nodes ?? []) {
    if (node?.type === 'scene') existing.add(typeof node?.properties?.sceneId === 'string' ? node.properties.sceneId : node.id);
  }
  for (const scene of Array.isArray(manifest?.scenes) ? manifest.scenes : []) {
    if (typeof scene?.id === 'string') existing.add(scene.id);
  }
  const stem = slug(base, 'scene');
  if (!existing.has(stem)) return stem;
  let counter = 2;
  while (existing.has(`${stem}-${counter}`)) counter += 1;
  return `${stem}-${counter}`;
}

export function uniqueVisualIdInGraph(graph, base, manifest) {
  const existing = new Set();
  for (const node of graph?.nodes ?? []) {
    if (node?.type === 'visual') existing.add(typeof node?.properties?.visualId === 'string' ? node.properties.visualId : node.id);
  }
  for (const visual of Array.isArray(manifest?.visuals) ? manifest.visuals : []) {
    if (typeof visual?.id === 'string') existing.add(visual.id);
  }
  const stem = `${slug(base, 'visual')}`;
  if (!existing.has(stem)) return stem;
  let counter = 2;
  while (existing.has(`${stem}-${counter}`)) counter += 1;
  return `${stem}-${counter}`;
}

export function defaultNodeProperties(type, graph, manifest, indexHint) {
  const count = (graph?.nodes ?? []).length + 1;
  const hint = indexHint ?? count;
  switch (type) {
    case 'scene': {
      const sceneCount = (graph?.nodes ?? []).filter((n) => n?.type === 'scene').length + 1;
      const sceneId = uniqueSceneIdInGraph(graph, `scene-${sceneCount}`, manifest);
      return { sceneId, title: `Scene ${sceneCount}`, body: '', durationMs: 8000, advance: 'manual' };
    }
    case 'visual': {
      const visualCount = (graph?.nodes ?? []).filter((n) => n?.type === 'visual').length + 1;
      const visualId = uniqueVisualIdInGraph(graph, `visual-${visualCount}`, manifest);
      return {
        visualId,
        template: 'progressive-text',
        title: `Visual ${visualCount}`,
        illustrative: true,
        source: 'StageMind Node Composer',
        steps: ['First idea', 'Second idea'],
      };
    }
    case 'world':
      return { sceneId: 'cosmic-gravity', preset: 'deep-orbit', params: { density: 60, intensity: 70 } };
    case 'audio': {
      const assets = Array.isArray(manifest?.audio?.assets) ? manifest.audio.assets : [];
      const first = assets.find((asset) => asset?.id)?.id ?? '';
      return {
        assetId: first,
        channel: first && assets.find((asset) => asset.id === first)?.kind === 'music' ? 'music' : 'sfx',
        label: 'Audio cue',
        trigger: 'scene-enter',
        offsetMs: 0,
        volume: 0.7,
        fadeMs: 40,
      };
    }
    default:
      return {};
  }
}

function rectsOverlap(a, b, pad = 28) {
  return !(
    a.x + a.width + pad <= b.x ||
    b.x + b.width + pad <= a.x ||
    a.y + a.height + pad <= b.y ||
    b.y + b.height + pad <= a.y
  );
}

export function findFreeNodePosition(graph, type, options = {}) {
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const size = estimateNodeSize(type);
  const existingBoxes = nodes.map((node) => {
    const nodeSize = estimateNodeSize(node.type);
    return { x: node.position?.x ?? 0, y: node.position?.y ?? 0, width: nodeSize.width, height: nodeSize.height };
  });
  const isClear = (x, y) => {
    const candidate = { x, y, width: size.width, height: size.height };
    return !existingBoxes.some((box) => rectsOverlap(candidate, box, 26));
  };

  const selected = options.selectedNodeId ? nodes.find((n) => n.id === options.selectedNodeId) : null;
  const scenes = nodes.filter((n) => n.type === 'scene');
  const anchorScene = selected?.type === 'scene'
    ? selected
    : scenes.length > 0
      ? scenes.reduce((rightmost, item) => ((item.position?.x ?? 0) >= (rightmost.position?.x ?? 0) ? item : rightmost), scenes[0])
      : null;

  const candidates = [];
  if (type === 'start') {
    const minX = nodes.length ? Math.min(...nodes.map((n) => n.position?.x ?? 40)) : 320;
    candidates.push({ x: Math.max(40, minX - 300), y: 120 });
  } else if (type === 'end') {
    const maxX = nodes.length ? Math.max(...nodes.map((n) => n.position?.x ?? 40)) : 40;
    candidates.push({ x: maxX + 310, y: 120 });
  } else if (type === 'scene') {
    const baseX = anchorScene ? anchorScene.position.x + 310 : 320;
    const baseY = anchorScene ? anchorScene.position.y : 110;
    for (let step = 0; step < 8; step += 1) {
      candidates.push({ x: baseX + step * 310, y: baseY });
      candidates.push({ x: baseX + step * 310, y: baseY + 230 });
    }
  } else {
    // Attachment nodes (visual, world, audio): place cleanly beneath the anchor scene
    const baseX = anchorScene ? anchorScene.position.x : 320;
    const baseY = anchorScene ? anchorScene.position.y + 230 : 340;
    const offsets = [
      [0, 0],
      [0, 180],
      [280, 0],
      [-280, 0],
      [280, 180],
      [-280, 180],
      [0, 360],
      [560, 0],
    ];
    for (const [dx, dy] of offsets) {
      candidates.push({ x: Math.max(40, baseX + dx), y: Math.max(40, baseY + dy) });
    }
  }

  for (const point of candidates) {
    const rx = Math.round(point.x);
    const ry = Math.round(point.y);
    if (isClear(rx, ry)) return { x: rx, y: ry };
  }

  // Fallback grid scan guaranteed free of overlap
  for (let row = 0; row < 12; row += 1) {
    for (let col = 0; col < 12; col += 1) {
      const rx = 40 + col * 300;
      const ry = 80 + row * 210;
      if (isClear(rx, ry)) return { x: rx, y: ry };
    }
  }
  return { x: 40 + nodes.length * 40, y: 80 + nodes.length * 30 };
}

export function addNode(graph, type, options = {}) {
  if (!NODE_COMPOSER_REGISTRY[type]) return { graph, nodeId: null };
  const next = cloneGraph(graph);
  const nodeId = options.id ?? uniqueNodeId(next, `${type}-${next.nodes.length + 1}`);
  const position = options.position ?? findFreeNodePosition(next, type, { selectedNodeId: options.selectedNodeId });
  const properties = options.properties ?? defaultNodeProperties(type, next, options.manifest);
  next.nodes.push({ id: nodeId, type, position: { x: Math.round(position.x), y: Math.round(position.y) }, properties });
  return { graph: next, nodeId };
}

export function deleteNode(graph, nodeId) {
  const next = cloneGraph(graph);
  next.nodes = next.nodes.filter((node) => node.id !== nodeId);
  next.edges = next.edges.filter((edge) => edge.from.nodeId !== nodeId && edge.to.nodeId !== nodeId);
  return next;
}

export function moveNode(graph, nodeId, position) {
  const next = cloneGraph(graph);
  const node = next.nodes.find((entry) => entry.id === nodeId);
  if (!node) return next;
  node.position = { x: Math.round(position.x), y: Math.round(position.y) };
  return next;
}

export function updateNodeProperties(graph, nodeId, patch, options = {}) {
  const next = cloneGraph(graph);
  const node = next.nodes.find((entry) => entry.id === nodeId);
  if (!node) return next;
  const properties = node.properties && typeof node.properties === 'object' && !Array.isArray(node.properties) ? node.properties : {};
  for (const [key, value] of Object.entries(patch ?? {})) {
    if (value === undefined) delete properties[key];
    else properties[key] = value;
  }
  node.properties = properties;
  if (options.privateNotes !== undefined) {
    if (options.privateNotes === '') delete node.privateNotes;
    else node.privateNotes = options.privateNotes;
  }
  return next;
}

export function setGraphPrivateNotes(graph, privateNotes) {
  const next = cloneGraph(graph);
  if (typeof privateNotes === 'string' && privateNotes.length > 0) next.privateNotes = privateNotes;
  else delete next.privateNotes;
  return next;
}

export function edgeIdFor(from, to, existingIds = new Set()) {
  const raw = `edge-${from.nodeId}-${from.portId}-${to.nodeId}-${to.portId}`;
  const base = raw.length <= 64 ? raw : `edge-${stableHash(raw)}`;
  if (!existingIds.has(base)) return base;
  let counter = 2;
  while (existingIds.has(`${base}-${counter}`)) counter += 1;
  return `${base}-${counter}`;
}

export function canConnectPorts(graph, from, to) {
  if (!from || !to) return { ok: false, error: 'Choose both an output and an input port.' };
  const source = graph?.nodes?.find((node) => node.id === from.nodeId);
  const target = graph?.nodes?.find((node) => node.id === to.nodeId);
  if (!source || !target) return { ok: false, error: 'Both endpoint nodes must exist.' };
  if (source.id === target.id) return { ok: false, error: 'A node cannot connect to itself.' };
  const output = portDefinition(source.type, 'output', from.portId);
  const input = portDefinition(target.type, 'input', to.portId);
  if (!output) return { ok: false, error: `Unknown output port ${from.nodeId}.${from.portId}.` };
  if (!input) return { ok: false, error: `Unknown input port ${to.nodeId}.${to.portId}.` };
  if (output.type !== input.type) {
    const outLabel = NODE_COMPOSER_PORT_META[output.type]?.shortLabel ?? output.type;
    const inLabel = NODE_COMPOSER_PORT_META[input.type]?.shortLabel ?? input.type;
    return {
      ok: false,
      error: `Type mismatch: ${output.type} output (${outLabel}) cannot connect to ${input.type} input (${inLabel}).`,
    };
  }
  if (graph.edges.some((edge) => edge.from.nodeId === from.nodeId && edge.from.portId === from.portId)) {
    return { ok: false, error: `Output ${from.nodeId}.${from.portId} is already connected. Disconnect its existing wire first.` };
  }
  if (graph.edges.some((edge) => edge.to.nodeId === to.nodeId && edge.to.portId === to.portId)) {
    return { ok: false, error: `Input ${to.nodeId}.${to.portId} is already connected. Disconnect its existing wire first.` };
  }
  return { ok: true };
}

export function resolvePortConnection(graph, firstPort, secondPort) {
  if (!firstPort || !secondPort) return { ok: false, error: 'Choose two ports to connect.' };
  if (firstPort.direction === secondPort.direction) {
    return {
      ok: false,
      error: firstPort.direction === 'output'
        ? 'Cannot connect two outputs. Choose a matching input port.'
        : 'Cannot connect two inputs. Choose a matching output port.',
    };
  }
  const from = firstPort.direction === 'output' ? firstPort : secondPort;
  const to = firstPort.direction === 'input' ? firstPort : secondPort;
  return connectPorts(graph, { nodeId: from.nodeId, portId: from.portId }, { nodeId: to.nodeId, portId: to.portId });
}

export function portCompatibility(graph, pendingPort, targetPort) {
  if (!pendingPort) return 'idle';
  if (
    pendingPort.nodeId === targetPort.nodeId &&
    pendingPort.portId === targetPort.portId &&
    pendingPort.direction === targetPort.direction
  ) {
    return 'selected';
  }
  if (pendingPort.direction === targetPort.direction || pendingPort.nodeId === targetPort.nodeId) {
    return 'incompatible';
  }
  const from = pendingPort.direction === 'output' ? pendingPort : targetPort;
  const to = pendingPort.direction === 'input' ? pendingPort : targetPort;
  const check = canConnectPorts(graph, { nodeId: from.nodeId, portId: from.portId }, { nodeId: to.nodeId, portId: to.portId });
  if (check.ok) return 'compatible';
  if (check.error && /already connected/i.test(check.error)) return 'busy';
  return 'incompatible';
}

export function connectPorts(graph, from, to) {
  const allowed = canConnectPorts(graph, from, to);
  if (!allowed.ok) return { ok: false, error: allowed.error, graph };
  const next = cloneGraph(graph);
  const existingIds = new Set(next.edges.map((edge) => edge.id));
  const edge = {
    id: edgeIdFor(from, to, existingIds),
    from: { nodeId: from.nodeId, portId: from.portId },
    to: { nodeId: to.nodeId, portId: to.portId },
  };
  next.edges.push(edge);
  return { ok: true, graph: next, edge };
}

export function disconnectEdge(graph, edgeId) {
  const next = cloneGraph(graph);
  next.edges = next.edges.filter((edge) => edge.id !== edgeId);
  return next;
}

export function disconnectNodeEdges(graph, nodeId) {
  const next = cloneGraph(graph);
  next.edges = next.edges.filter((edge) => edge.from.nodeId !== nodeId && edge.to.nodeId !== nodeId);
  return next;
}

export function findEdgeIntoPort(graph, nodeId, portId) {
  return (graph?.edges ?? []).find((edge) => edge.to.nodeId === nodeId && edge.to.portId === portId) ?? null;
}

export function findEdgeFromPort(graph, nodeId, portId) {
  return (graph?.edges ?? []).find((edge) => edge.from.nodeId === nodeId && edge.from.portId === portId) ?? null;
}

export function autoLayoutGraph(graph, options = {}) {
  const next = cloneGraph(graph);
  const nodes = next.nodes ?? [];
  const edges = next.edges ?? [];
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const placed = new Set();

  // Traverse linear flow chain from start node(s)
  const starts = nodes.filter((node) => node.type === 'start');
  const chain = [];
  const visited = new Set();
  for (const start of starts) {
    let cursor = start;
    while (cursor && !visited.has(cursor.id)) {
      visited.add(cursor.id);
      chain.push(cursor);
      const outEdge = edges.find((edge) => edge.from.nodeId === cursor.id && edge.from.portId === 'out');
      cursor = outEdge ? nodeById.get(outEdge.to.nodeId) : null;
    }
  }
  // Append any unchained scenes before end nodes
  const extraScenes = nodes.filter((node) => node.type === 'scene' && !visited.has(node.id));
  const ends = nodes.filter((node) => node.type === 'end' && !visited.has(node.id));
  const flowRow = [...chain.filter((n) => n.type !== 'end'), ...extraScenes, ...chain.filter((n) => n.type === 'end'), ...ends];

  const colGap = 310;
  const attachmentRowGap = 175;
  const attachmentOrder = ['visual', 'world', 'audio'];

  const attachmentsFor = (sceneNode) => {
    if (sceneNode.type !== 'scene') return [];
    const list = [];
    for (const portId of attachmentOrder) {
      const edge = edges.find((e) => e.to.nodeId === sceneNode.id && e.to.portId === portId);
      const source = edge ? nodeById.get(edge.from.nodeId) : null;
      if (source && !placed.has(source.id) && !list.includes(source)) list.push(source);
    }
    return list;
  };

  if (options.mode === 'grid') {
    const requestedCols = Number(options.columnsPerRow);
    const colsPerRow = Number.isInteger(requestedCols) && requestedCols >= 2
      ? requestedCols
      : Math.min(8, Math.max(4, Math.ceil(Math.sqrt(flowRow.length * 2.1))));
    let rowTopY = 70;
    for (let startIdx = 0; startIdx < flowRow.length; startIdx += colsPerRow) {
      const rowSlice = flowRow.slice(startIdx, startIdx + colsPerRow);
      let maxAttachments = 0;
      rowSlice.forEach((node, colIndex) => {
        const x = 40 + colIndex * colGap;
        const y = node.type === 'start' || node.type === 'end' ? rowTopY + 42 : rowTopY;
        node.position = { x, y };
        placed.add(node.id);
        const attached = attachmentsFor(node);
        maxAttachments = Math.max(maxAttachments, attached.length);
        attached.forEach((source, attachIndex) => {
          source.position = { x, y: rowTopY + 230 + attachIndex * 160 };
          placed.add(source.id);
        });
      });
      rowTopY += 235 + maxAttachments * 160 + 55;
    }
  } else {
    const topY = 90;
    const attachmentBaseY = 340;
    flowRow.forEach((node, index) => {
      const x = 40 + index * colGap;
      const y = node.type === 'start' || node.type === 'end' ? topY + 42 : topY;
      node.position = { x, y };
      placed.add(node.id);
      const attached = attachmentsFor(node);
      attached.forEach((source, rowOffset) => {
        source.position = { x, y: attachmentBaseY + rowOffset * attachmentRowGap };
        placed.add(source.id);
      });
    });
  }

  // Place remaining unattached nodes in a tidy shelf underneath
  const unplaced = nodes.filter((node) => !placed.has(node.id));
  const placedNodes = nodes.filter((n) => placed.has(n.id));
  const shelfY = Math.max(540, ...(placedNodes.length ? placedNodes.map((n) => n.position.y + 210) : [540]));
  unplaced.forEach((node, index) => {
    node.position = { x: 40 + (index % 5) * colGap, y: shelfY + Math.floor(index / 5) * 190 };
    placed.add(node.id);
  });

  return next;
}

export function describeGraphFinding(entry) {
  const code = String(entry?.code ?? '');
  const message = String(entry?.message ?? 'Validation issue.');
  const nodeId = entry?.nodeId;
  let fixHint = '';
  if (code === 'graph.disconnected_output') {
    fixHint = 'Connect this node’s output port to a matching colored input port on a Scene or End node, or delete the unused node.';
  } else if (code === 'graph.missing_required_input') {
    fixHint = 'Connect an upstream Flow output (from Start or a previous Scene) into this node’s required "in" port.';
  } else if (code === 'graph.unreachable') {
    fixHint = 'Wire this node into the Start → Scene → End chain (or attach it to a Scene in that chain) so it compiles into the show.';
  } else if (code === 'graph.port_mismatch') {
    fixHint = 'Disconnect the mismatched wire and reconnect matching port colors (Flow→Flow, Visual→Visual, World→World, Audio→Audio).';
  } else if (code === 'graph.port_busy') {
    fixHint = 'Each port accepts one wire. Disconnect the extra wire on this port first.';
  } else if (code === 'graph.missing_start') {
    fixHint = 'Add a Start node from the palette and connect its Flow output to your first Scene.';
  } else if (code === 'graph.missing_end') {
    fixHint = 'Add an End node from the palette and connect your final Scene’s Flow output into End.';
  } else if (code === 'graph.no_scenes') {
    fixHint = 'Add at least one Scene node and wire Start → Scene → End.';
  } else if (code === 'graph.cycle') {
    fixHint = 'Node Composer graphs must be linear (no loops). Disconnect the edge that loops back to an earlier Scene.';
  } else if (code.includes('audio') && (code.includes('asset') || code.includes('unknown'))) {
    fixHint = 'Import a local audio file in the Assets tab (Cartridge workspace), then select it in this Audio cue node’s inspector.';
  } else if (code.includes('scene') && code.includes('title')) {
    fixHint = 'Select this Scene node and enter a non-empty Title in the inspector.';
  } else if (code.includes('visual') && code.includes('step')) {
    fixHint = 'Select this Visual node and add at least one line in Steps.';
  } else if (code.includes('visual') && code.includes('source')) {
    fixHint = 'Either check "Illustrative" or provide a Source attribution in this Visual node’s inspector.';
  } else if (code.includes('world')) {
    fixHint = 'Choose one of the built-in Living World scenes from the dropdown in this node’s inspector.';
  } else if (code.startsWith('asset.missing')) {
    fixHint = 'Re-import the missing local file in the Assets tab or detach the broken reference.';
  }
  return {
    code,
    message,
    ...(nodeId ? { nodeId } : {}),
    ...(entry?.edgeId ? { edgeId: entry.edgeId } : {}),
    fixHint,
  };
}

export function starterGraph() {
  return {
    schemaVersion: NODE_COMPOSER_SCHEMA_VERSION,
    viewport: { x: 24, y: 24, zoom: 1 },
    nodes: [
      { id: 'start-1', type: 'start', position: { x: 40, y: 132 }, properties: {} },
      {
        id: 'scene-1',
        type: 'scene',
        position: { x: 350, y: 90 },
        properties: {
          sceneId: 'scene-one',
          title: 'Scene One',
          body: 'First scene compiled from the node graph.',
          durationMs: 8000,
          advance: 'manual',
        },
      },
      {
        id: 'visual-1',
        type: 'visual',
        position: { x: 350, y: 340 },
        properties: {
          visualId: 'scene-one-visual',
          template: 'progressive-text',
          title: 'Scene One',
          illustrative: true,
          source: 'StageMind Node Composer',
          steps: ['First idea', 'Second idea'],
        },
      },
      { id: 'end-1', type: 'end', position: { x: 660, y: 132 }, properties: {} },
    ],
    edges: [
      { id: 'edge-start-1-out-scene-1-in', from: { nodeId: 'start-1', portId: 'out' }, to: { nodeId: 'scene-1', portId: 'in' } },
      { id: 'edge-visual-1-out-scene-1-visual', from: { nodeId: 'visual-1', portId: 'out' }, to: { nodeId: 'scene-1', portId: 'visual' } },
      { id: 'edge-scene-1-out-end-1-in', from: { nodeId: 'scene-1', portId: 'out' }, to: { nodeId: 'end-1', portId: 'in' } },
    ],
  };
}

export function graphNodeLabel(node) {
  if (!node) return '';
  const props = node.properties ?? {};
  if (node.type === 'visual') return props.visualId || props.title || node.id;
  if (node.type === 'scene') return props.sceneId || props.title || node.id;
  if (node.type === 'world') return props.sceneId || node.id;
  if (node.type === 'audio') return props.label || props.assetId || node.id;
  return node.id;
}
