// StageMind Node Composer — pure client-side graph helpers (Mission 029).
//
// Mirrors the closed server registry for editor ergonomics (typed connection
// checks, stable IDs and default node properties). The server remains the
// authority for validation, compilation, ownership and persistence.

export const NODE_COMPOSER_SCHEMA_VERSION = 1;

export const NODE_COMPOSER_REGISTRY = {
  start: {
    type: 'start',
    label: 'Start',
    inputs: [],
    outputs: [{ id: 'out', type: 'flow', direction: 'output', required: true, label: 'Show chain' }],
  },
  scene: {
    type: 'scene',
    label: 'Scene',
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
    inputs: [],
    outputs: [{ id: 'out', type: 'visual', direction: 'output', required: true, label: 'Visual' }],
  },
  world: {
    type: 'world',
    label: 'Living World',
    inputs: [],
    outputs: [{ id: 'out', type: 'world', direction: 'output', required: true, label: 'World' }],
  },
  audio: {
    type: 'audio',
    label: 'Audio cue',
    inputs: [],
    outputs: [{ id: 'out', type: 'audio', direction: 'output', required: true, label: 'Audio' }],
  },
  end: {
    type: 'end',
    label: 'End',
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
      const sceneId = uniqueSceneIdInGraph(graph, `scene-${hint}`, manifest);
      return { sceneId, title: `Scene ${hint}`, body: '', durationMs: 8000, advance: 'manual' };
    }
    case 'visual': {
      const visualId = uniqueVisualIdInGraph(graph, `visual-${hint}`, manifest);
      return {
        visualId,
        template: 'progressive-text',
        title: `Visual ${hint}`,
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

export function addNode(graph, type, options = {}) {
  if (!NODE_COMPOSER_REGISTRY[type]) return { graph, nodeId: null };
  const next = cloneGraph(graph);
  const nodeId = options.id ?? uniqueNodeId(next, `${type}-${next.nodes.length + 1}`);
  const index = next.nodes.length;
  const position = options.position ?? {
    x: 60 + (index % 4) * 240,
    y: 80 + Math.floor(index / 4) * 180,
  };
  const properties = options.properties ?? defaultNodeProperties(type, next, options.manifest);
  next.nodes.push({ id: nodeId, type, position: { x: position.x, y: position.y }, properties });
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
  const output = portDefinition(source.type, 'output', from.portId);
  const input = portDefinition(target.type, 'input', to.portId);
  if (!output) return { ok: false, error: `Unknown output port ${from.nodeId}.${from.portId}.` };
  if (!input) return { ok: false, error: `Unknown input port ${to.nodeId}.${to.portId}.` };
  if (output.type !== input.type) {
    return { ok: false, error: `Type mismatch: ${output.type} output cannot connect to ${input.type} input.` };
  }
  if (graph.edges.some((edge) => edge.from.nodeId === from.nodeId && edge.from.portId === from.portId)) {
    return { ok: false, error: `Output ${from.nodeId}.${from.portId} is already connected.` };
  }
  if (graph.edges.some((edge) => edge.to.nodeId === to.nodeId && edge.to.portId === to.portId)) {
    return { ok: false, error: `Input ${to.nodeId}.${to.portId} is already connected.` };
  }
  return { ok: true };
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

export function starterGraph() {
  return {
    schemaVersion: NODE_COMPOSER_SCHEMA_VERSION,
    viewport: { x: 24, y: 24, zoom: 1 },
    nodes: [
      { id: 'start-1', type: 'start', position: { x: 40, y: 180 }, properties: {} },
      {
        id: 'scene-1',
        type: 'scene',
        position: { x: 300, y: 150 },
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
        position: { x: 300, y: 380 },
        properties: {
          visualId: 'scene-one-visual',
          template: 'progressive-text',
          title: 'Scene One',
          illustrative: true,
          source: 'StageMind Node Composer',
          steps: ['First idea', 'Second idea'],
        },
      },
      { id: 'end-1', type: 'end', position: { x: 560, y: 180 }, properties: {} },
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
