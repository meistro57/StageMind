// StageMind Node Composer foundation (Mission 029 / issue #78).
//
// A closed, typed, acyclic graph schema that compiles deterministically into
// the existing production format. The module is pure: no fs, no network, no
// clock and no random IDs. Node positions and viewport coordinates are editor
// layout only; executable semantics live in node properties and typed edges.
//
// Unsupported effects, livestreaming, branching, loops and code execution are
// deliberately absent. STOP, private mode, blackout and audio ownership remain
// the existing server/audience authorities.

import { validateVisual, VISUAL_DEFAULT_WIDTH, type VisualDocument } from './visual.ts';
import { getLivingScene } from './living-scenes.ts';
import { defaultStudioConfig } from './studio-schema.ts';

export const NODE_GRAPH_SCHEMA_VERSION = 1 as const;
export const NODE_GRAPH_MAX_NODES = 64;
export const NODE_GRAPH_MAX_EDGES = 128;
export const NODE_GRAPH_MAX_SCENES = 32;
export const NODE_GRAPH_MAX_BYTES = 256 * 1024;
export const NODE_GRAPH_MAX_PRIVATE_NOTES = 4000;
export const NODE_GRAPH_MAX_TITLE = 160;
export const NODE_GRAPH_MAX_BODY = 4000;
export const NODE_GRAPH_POSITION_LIMIT = 1_000_000;

export const NODE_GRAPH_NODE_TYPES = ['start', 'scene', 'visual', 'world', 'audio', 'end'] as const;
export type NodeGraphNodeType = (typeof NODE_GRAPH_NODE_TYPES)[number];

export const NODE_GRAPH_PORT_TYPES = ['flow', 'visual', 'world', 'audio'] as const;
export type NodeGraphPortType = (typeof NODE_GRAPH_PORT_TYPES)[number];

export const NODE_GRAPH_VISUAL_TEMPLATES = [
  'progressive-text',
  'bar',
  'line',
  'counter',
  'timeline',
  'node-link',
] as const;
export type NodeGraphVisualTemplate = (typeof NODE_GRAPH_VISUAL_TEMPLATES)[number];

export const NODE_GRAPH_AUDIO_CHANNELS = ['music', 'sfx'] as const;
export type NodeGraphAudioChannel = (typeof NODE_GRAPH_AUDIO_CHANNELS)[number];

export interface NodeGraphPortDefinition {
  id: string;
  type: NodeGraphPortType;
  direction: 'input' | 'output';
  required: boolean;
  label: string;
}

export interface NodeGraphNodeDefinition {
  type: NodeGraphNodeType;
  label: string;
  description: string;
  inputs: NodeGraphPortDefinition[];
  outputs: NodeGraphPortDefinition[];
}

export const NODE_GRAPH_REGISTRY: Record<NodeGraphNodeType, NodeGraphNodeDefinition> = {
  start: {
    type: 'start',
    label: 'Start',
    description: 'Begins the linear show chain.',
    inputs: [],
    outputs: [{ id: 'out', type: 'flow', direction: 'output', required: true, label: 'Show chain' }],
  },
  scene: {
    type: 'scene',
    label: 'Scene',
    description: 'Creates one production scene from typed visual, world and audio inputs.',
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
    description: 'Declares one existing StageMind visual document.',
    inputs: [],
    outputs: [{ id: 'out', type: 'visual', direction: 'output', required: true, label: 'Visual' }],
  },
  world: {
    type: 'world',
    label: 'Living World',
    description: 'Attaches an existing trusted Living Worlds scene to a scene.',
    inputs: [],
    outputs: [{ id: 'out', type: 'world', direction: 'output', required: true, label: 'World' }],
  },
  audio: {
    type: 'audio',
    label: 'Audio cue',
    description: 'Attaches a local music bed or sound-effect cue to a scene.',
    inputs: [],
    outputs: [{ id: 'out', type: 'audio', direction: 'output', required: true, label: 'Audio' }],
  },
  end: {
    type: 'end',
    label: 'End',
    description: 'Closes the linear show chain.',
    inputs: [{ id: 'in', type: 'flow', direction: 'input', required: true, label: 'Show chain' }],
    outputs: [],
  },
};

export interface NodeGraphPosition {
  x: number;
  y: number;
}

export interface NodeGraphViewport {
  x: number;
  y: number;
  zoom: number;
}

export interface NodeGraphNode {
  id: string;
  type: NodeGraphNodeType;
  position: NodeGraphPosition;
  properties: Record<string, unknown>;
  privateNotes?: string;
}

export interface NodeGraphPortRef {
  nodeId: string;
  portId: string;
}

export interface NodeGraphEdge {
  id: string;
  from: NodeGraphPortRef;
  to: NodeGraphPortRef;
}

export interface NodeGraphV1 {
  schemaVersion: typeof NODE_GRAPH_SCHEMA_VERSION;
  nodes: NodeGraphNode[];
  edges: NodeGraphEdge[];
  viewport?: NodeGraphViewport;
  privateNotes?: string;
}

export interface NodeGraphFinding {
  code: string;
  message: string;
  nodeId?: string;
  edgeId?: string;
  portId?: string;
}

export interface NodeGraphContext {
  audioAssetIds?: ReadonlySet<string>;
}

export interface NodeGraphValidation {
  ok: boolean;
  graph?: NodeGraphV1;
  findings: NodeGraphFinding[];
}

export interface NodeGraphCompileResult {
  ok: boolean;
  manifest?: Record<string, unknown>;
  graph?: NodeGraphV1;
  findings: NodeGraphFinding[];
}

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SAFE_TEXT = /^[^\0]*$/;
const SAFE_PARAM_KEY = /^[a-zA-Z][a-zA-Z0-9_]{0,39}$/;
const DEFAULT_VISUAL_WIDTH = VISUAL_DEFAULT_WIDTH;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((entry) => stableStringify(entry)).join(',')}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).filter((key) => record[key] !== undefined).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`;
}

function finding(code: string, message: string, extra: Partial<NodeGraphFinding> = {}): NodeGraphFinding {
  return { code, message, ...extra };
}

export function nodeGraphStableKey(value: unknown): string {
  return stableStringify(value ?? null);
}

function portOf(nodeType: NodeGraphNodeType, direction: 'input' | 'output', portId: string): NodeGraphPortDefinition | undefined {
  const definition = NODE_GRAPH_REGISTRY[nodeType];
  const list = direction === 'input' ? definition.inputs : definition.outputs;
  return list.find((port) => port.id === portId);
}

export function nodeGraphDefinition(type: NodeGraphNodeType): NodeGraphNodeDefinition {
  return NODE_GRAPH_REGISTRY[type];
}

export function nodeGraphPortsFor(type: NodeGraphNodeType): { inputs: NodeGraphPortDefinition[]; outputs: NodeGraphPortDefinition[] } {
  const definition = NODE_GRAPH_REGISTRY[type];
  return { inputs: definition.inputs.map((port) => ({ ...port })), outputs: definition.outputs.map((port) => ({ ...port })) };
}

export function isNodeGraphNodeType(value: unknown): value is NodeGraphNodeType {
  return typeof value === 'string' && (NODE_GRAPH_NODE_TYPES as readonly string[]).includes(value);
}

function validatePosition(value: unknown, nodeId: string, findings: NodeGraphFinding[]): NodeGraphPosition | null {
  if (!isPlainObject(value)) {
    findings.push(finding('graph.node.invalid_position', `Node "${nodeId}" needs an editor position { x, y }.`, { nodeId }));
    return null;
  }
  const x = value.x;
  const y = value.y;
  if (
    typeof x !== 'number' || !Number.isFinite(x) || Math.abs(x) > NODE_GRAPH_POSITION_LIMIT ||
    typeof y !== 'number' || !Number.isFinite(y) || Math.abs(y) > NODE_GRAPH_POSITION_LIMIT
  ) {
    findings.push(finding('graph.node.invalid_position', `Node "${nodeId}" position must use finite x/y values within ±${NODE_GRAPH_POSITION_LIMIT}.`, { nodeId }));
    return null;
  }
  return { x, y };
}

function validateParamRecord(value: unknown): Record<string, number | string | boolean> | null {
  if (!isPlainObject(value)) return null;
  const out: Record<string, number | string | boolean> = {};
  let count = 0;
  for (const [key, raw] of Object.entries(value)) {
    if (count >= 32) return null;
    if (!SAFE_PARAM_KEY.test(key)) return null;
    if (typeof raw === 'number' && Number.isFinite(raw)) out[key] = raw;
    else if (typeof raw === 'boolean') out[key] = raw;
    else if (typeof raw === 'string' && SAFE_TEXT.test(raw) && raw.length <= 160) out[key] = raw;
    else return null;
    count += 1;
  }
  return out;
}

function validateSceneProperties(
  nodeId: string,
  props: Record<string, unknown>,
  findings: NodeGraphFinding[],
): string | null {
  const allowed = new Set(['sceneId', 'title', 'body', 'notes', 'durationMs', 'advance']);
  for (const key of Object.keys(props)) {
    if (!allowed.has(key)) findings.push(finding('graph.node.unknown_property', `Scene node "${nodeId}" has unsupported property "${key}".`, { nodeId }));
  }
  let sceneId = nodeId;
  if (props.sceneId !== undefined) {
    if (typeof props.sceneId !== 'string' || !ID_PATTERN.test(props.sceneId)) {
      findings.push(finding('graph.node.invalid_property', `Scene node "${nodeId}" sceneId must match ${ID_PATTERN.source}.`, { nodeId }));
    } else {
      sceneId = props.sceneId;
    }
  }
  if (typeof props.title !== 'string' || !props.title.trim() || props.title.length > NODE_GRAPH_MAX_TITLE || !SAFE_TEXT.test(props.title)) {
    findings.push(finding('graph.node.missing_property', `Scene node "${nodeId}" needs a non-empty "title" (max ${NODE_GRAPH_MAX_TITLE} characters).`, { nodeId }));
  }
  for (const key of ['body', 'notes'] as const) {
    if (props[key] !== undefined) {
      if (typeof props[key] !== 'string' || props[key].length > NODE_GRAPH_MAX_BODY || !SAFE_TEXT.test(props[key])) {
        findings.push(finding('graph.node.invalid_property', `Scene node "${nodeId}" property "${key}" must be bounded text.`, { nodeId }));
      }
    }
  }
  if (props.durationMs !== undefined) {
    if (typeof props.durationMs !== 'number' || !Number.isFinite(props.durationMs) || props.durationMs < 500 || props.durationMs > 600000) {
      findings.push(finding('graph.node.invalid_property', `Scene node "${nodeId}" durationMs must be between 500 and 600000.`, { nodeId }));
    }
  }
  if (props.advance !== undefined && props.advance !== 'manual' && props.advance !== 'timed') {
    findings.push(finding('graph.node.invalid_property', `Scene node "${nodeId}" advance must be "manual" or "timed".`, { nodeId }));
  }
  return sceneId;
}

function buildVisualDocument(
  node: NodeGraphNode,
): { document?: VisualDocument; visualId?: string; findings: NodeGraphFinding[] } {
  const findings: NodeGraphFinding[] = [];
  const props = node.properties;
  const allowed = new Set([
    'visualId', 'template', 'title', 'source', 'illustrative', 'units',
    'steps', 'data', 'value', 'target', 'events', 'nodes', 'links', 'from', 'to',
  ]);
  for (const key of Object.keys(props)) {
    if (!allowed.has(key)) {
      findings.push(finding('graph.node.unknown_property', `Visual node "${node.id}" has unsupported property "${key}".`, { nodeId: node.id }));
    }
  }
  const visualId = typeof props.visualId === 'string' && props.visualId.length > 0 ? props.visualId : node.id;
  if (!ID_PATTERN.test(visualId)) {
    findings.push(finding('graph.node.invalid_property', `Visual node "${node.id}" visualId must match ${ID_PATTERN.source}.`, { nodeId: node.id }));
  }
  if (visualId === 'live-sketch') {
    findings.push(finding('graph.node.invalid_property', `Visual node "${node.id}" cannot use reserved visual id "live-sketch".`, { nodeId: node.id }));
  }
  const template = props.template;
  if (typeof template !== 'string' || !(NODE_GRAPH_VISUAL_TEMPLATES as readonly string[]).includes(template)) {
    findings.push(finding('graph.node.invalid_property', `Visual node "${node.id}" template must be one of: ${NODE_GRAPH_VISUAL_TEMPLATES.join(', ')}.`, { nodeId: node.id }));
    return { findings };
  }
  if (typeof props.title !== 'string' || !props.title.trim()) {
    findings.push(finding('graph.node.missing_property', `Visual node "${node.id}" needs a non-empty "title".`, { nodeId: node.id }));
  }
  if (typeof props.illustrative !== 'boolean') {
    findings.push(finding('graph.node.missing_property', `Visual node "${node.id}" needs "illustrative" as true or false.`, { nodeId: node.id }));
  }
  if (props.illustrative === false && (typeof props.source !== 'string' || !props.source.trim())) {
    findings.push(finding('graph.node.missing_property', `Visual node "${node.id}" is illustrative:false and needs a "source".`, { nodeId: node.id }));
  }
  const component: Record<string, unknown> = {
    kind: template,
    id: node.id,
    title: props.title,
    illustrative: props.illustrative,
  };
  if (typeof props.source === 'string') component.source = props.source;
  if (typeof props.units === 'string') component.units = props.units;
  switch (template as NodeGraphVisualTemplate) {
    case 'progressive-text':
      if (!Array.isArray(props.steps)) {
        findings.push(finding('graph.node.invalid_property', `Progressive-text visual node "${node.id}" needs a "steps" array.`, { nodeId: node.id }));
      }
      component.steps = props.steps;
      break;
    case 'bar':
    case 'line':
      component.data = props.data;
      break;
    case 'counter':
      component.value = props.value;
      if (props.target !== undefined) component.target = props.target;
      break;
    case 'timeline':
      component.events = props.events;
      if (props.from !== undefined) component.from = props.from;
      if (props.to !== undefined) component.to = props.to;
      break;
    case 'node-link':
      component.nodes = props.nodes;
      component.links = props.links;
      break;
  }
  if (findings.length > 0) return { findings };
  const checked = validateVisual({
    version: 1,
    id: visualId,
    width: DEFAULT_VISUAL_WIDTH,
    components: [component],
  });
  if (!checked.ok) {
    for (const entry of checked.findings) {
      findings.push(finding('graph.visual.invalid', `Visual node "${node.id}" is invalid (${entry.code}): ${entry.message}`, { nodeId: node.id }));
    }
    return { findings };
  }
  return { document: checked.document, visualId, findings };
}

function validateVisualNodeProperties(node: NodeGraphNode, findings: NodeGraphFinding[]): void {
  const built = buildVisualDocument(node);
  findings.push(...built.findings);
}

function validateWorldProperties(nodeId: string, props: Record<string, unknown>, findings: NodeGraphFinding[]): void {
  const allowed = new Set(['sceneId', 'preset', 'params', 'look']);
  for (const key of Object.keys(props)) {
    if (!allowed.has(key)) findings.push(finding('graph.node.unknown_property', `World node "${nodeId}" has unsupported property "${key}".`, { nodeId }));
  }
  if (typeof props.sceneId !== 'string' || !ID_PATTERN.test(props.sceneId)) {
    findings.push(finding('graph.node.invalid_property', `World node "${nodeId}" needs a valid Living Worlds sceneId.`, { nodeId }));
  } else if (!getLivingScene(props.sceneId)) {
    findings.push(finding('graph.node.invalid_world', `World node "${nodeId}" names unavailable Living World "${props.sceneId}".`, { nodeId }));
  }
  if (props.preset !== undefined && (typeof props.preset !== 'string' || !ID_PATTERN.test(props.preset))) {
    findings.push(finding('graph.node.invalid_property', `World node "${nodeId}" preset must match ${ID_PATTERN.source}.`, { nodeId }));
  }
  if (props.look !== undefined && (typeof props.look !== 'string' || !props.look.trim() || props.look.length > 80 || !SAFE_TEXT.test(props.look))) {
    findings.push(finding('graph.node.invalid_property', `World node "${nodeId}" look must be bounded text.`, { nodeId }));
  }
  if (props.params !== undefined && validateParamRecord(props.params) === null) {
    findings.push(finding('graph.node.invalid_property', `World node "${nodeId}" params must be a bounded scalar record.`, { nodeId }));
  }
}

function validateAudioProperties(
  nodeId: string,
  props: Record<string, unknown>,
  context: NodeGraphContext,
  findings: NodeGraphFinding[],
): void {
  const allowed = new Set(['assetId', 'channel', 'label', 'loop', 'persistent', 'volume', 'offsetMs', 'fadeMs', 'trigger', 'action']);
  for (const key of Object.keys(props)) {
    if (!allowed.has(key)) findings.push(finding('graph.node.unknown_property', `Audio node "${nodeId}" has unsupported property "${key}".`, { nodeId }));
  }
  if (typeof props.assetId !== 'string' || !ID_PATTERN.test(props.assetId)) {
    findings.push(finding('graph.node.invalid_property', `Audio node "${nodeId}" needs a valid local audio assetId.`, { nodeId }));
  } else if (context.audioAssetIds && !context.audioAssetIds.has(props.assetId)) {
    findings.push(finding('graph.node.unknown_asset', `Audio node "${nodeId}" names unknown local audio asset "${props.assetId}".`, { nodeId }));
  }
  if (props.channel !== 'music' && props.channel !== 'sfx') {
    findings.push(finding('graph.node.invalid_property', `Audio node "${nodeId}" channel must be "music" or "sfx".`, { nodeId }));
  }
  if (props.label !== undefined && (typeof props.label !== 'string' || props.label.length > 80 || !SAFE_TEXT.test(props.label))) {
    findings.push(finding('graph.node.invalid_property', `Audio node "${nodeId}" label must be bounded text.`, { nodeId }));
  }
  for (const key of ['loop', 'persistent'] as const) {
    if (props[key] !== undefined && typeof props[key] !== 'boolean') {
      findings.push(finding('graph.node.invalid_property', `Audio node "${nodeId}" ${key} must be boolean.`, { nodeId }));
    }
  }
  if (props.volume !== undefined && (typeof props.volume !== 'number' || !Number.isFinite(props.volume) || props.volume < 0 || props.volume > 1)) {
    findings.push(finding('graph.node.invalid_property', `Audio node "${nodeId}" volume must be between 0 and 1.`, { nodeId }));
  }
  if (props.offsetMs !== undefined && (typeof props.offsetMs !== 'number' || !Number.isFinite(props.offsetMs) || props.offsetMs < 0 || props.offsetMs > 600000)) {
    findings.push(finding('graph.node.invalid_property', `Audio node "${nodeId}" offsetMs must be between 0 and 600000.`, { nodeId }));
  }
  if (props.fadeMs !== undefined && (typeof props.fadeMs !== 'number' || !Number.isFinite(props.fadeMs) || props.fadeMs < 0 || props.fadeMs > 30000)) {
    findings.push(finding('graph.node.invalid_property', `Audio node "${nodeId}" fadeMs must be between 0 and 30000.`, { nodeId }));
  }
  if (props.trigger !== undefined && props.trigger !== 'scene-enter' && props.trigger !== 'scene-exit' && props.trigger !== 'manual') {
    findings.push(finding('graph.node.invalid_property', `Audio node "${nodeId}" trigger must be scene-enter, scene-exit or manual.`, { nodeId }));
  }
  if (props.action !== undefined && props.action !== 'play' && props.action !== 'stop' && props.action !== 'crossfade' && props.action !== 'duck') {
    findings.push(finding('graph.node.invalid_property', `Audio node "${nodeId}" action must be play, stop, crossfade or duck.`, { nodeId }));
  }
}

function validateNodeProperties(node: NodeGraphNode, context: NodeGraphContext, findings: NodeGraphFinding[]): void {
  const props = node.properties;
  switch (node.type) {
    case 'start':
    case 'end': {
      for (const key of Object.keys(props)) {
        findings.push(finding('graph.node.unknown_property', `${node.type} node "${node.id}" has unsupported property "${key}".`, { nodeId: node.id }));
      }
      break;
    }
    case 'scene':
      validateSceneProperties(node.id, props, findings);
      break;
    case 'visual':
      validateVisualNodeProperties(node, findings);
      break;
    case 'world':
      validateWorldProperties(node.id, props, findings);
      break;
    case 'audio':
      validateAudioProperties(node.id, props, context, findings);
      break;
  }
}

/**
 * Validate an untrusted graph payload. Returns the original shape (cloned) when
 * valid so positions, IDs, connections and properties round-trip losslessly.
 */
export function validateNodeGraph(value: unknown, context: NodeGraphContext = {}): NodeGraphValidation {
  const findings: NodeGraphFinding[] = [];
  if (!isPlainObject(value)) {
    return { ok: false, findings: [finding('graph.invalid', 'Node graph must be an object.')] };
  }
  const raw = value;
  const allowedKeys = new Set(['schemaVersion', 'nodes', 'edges', 'viewport', 'privateNotes']);
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.has(key)) findings.push(finding('graph.unknown_property', `Graph has unsupported key "${key}".`));
  }
  if (raw.schemaVersion !== NODE_GRAPH_SCHEMA_VERSION) {
    findings.push(finding('graph.unsupported_version', `Node graph schemaVersion must be ${NODE_GRAPH_SCHEMA_VERSION}.`));
  }
  let byteLength: number;
  try {
    byteLength = Buffer.byteLength(JSON.stringify(raw), 'utf8');
  } catch {
    return { ok: false, findings: [finding('graph.invalid', 'Node graph contains values that cannot be serialized.')] };
  }
  if (byteLength > NODE_GRAPH_MAX_BYTES) {
    findings.push(finding('graph.too_large', `Node graph is ${byteLength} bytes; the limit is ${NODE_GRAPH_MAX_BYTES}.`));
  }
  if (raw.privateNotes !== undefined) {
    if (typeof raw.privateNotes !== 'string' || raw.privateNotes.length > NODE_GRAPH_MAX_PRIVATE_NOTES || !SAFE_TEXT.test(raw.privateNotes)) {
      findings.push(finding('graph.invalid_property', 'Graph privateNotes must be bounded text.'));
    }
  }
  let viewport: NodeGraphViewport | undefined;
  if (raw.viewport !== undefined) {
    if (!isPlainObject(raw.viewport)) {
      findings.push(finding('graph.invalid_property', 'Graph viewport must be { x, y, zoom }.'));
    } else {
      const v = raw.viewport;
      if (
        typeof v.x !== 'number' || !Number.isFinite(v.x) || Math.abs(v.x) > NODE_GRAPH_POSITION_LIMIT ||
        typeof v.y !== 'number' || !Number.isFinite(v.y) || Math.abs(v.y) > NODE_GRAPH_POSITION_LIMIT ||
        typeof v.zoom !== 'number' || !Number.isFinite(v.zoom) || v.zoom < 0.2 || v.zoom > 4
      ) {
        findings.push(finding('graph.invalid_property', 'Graph viewport x/y must be finite and zoom must be between 0.2 and 4.'));
      } else {
        viewport = { x: v.x, y: v.y, zoom: v.zoom };
      }
    }
  }

  const nodes: NodeGraphNode[] = [];
  const nodeById = new Map<string, NodeGraphNode>();
  const seenNodeIds = new Set<string>();
  const seenSceneIds = new Map<string, string>();
  const seenVisualIds = new Map<string, string>();
  if (!Array.isArray(raw.nodes)) {
    findings.push(finding('graph.invalid', 'Node graph needs a "nodes" array.'));
  } else {
    if (raw.nodes.length > NODE_GRAPH_MAX_NODES) {
      findings.push(finding('graph.too_many_nodes', `Node graph has ${raw.nodes.length} nodes; the limit is ${NODE_GRAPH_MAX_NODES}.`));
    }
    raw.nodes.slice(0, NODE_GRAPH_MAX_NODES).forEach((entry, index) => {
      if (!isPlainObject(entry)) {
        findings.push(finding('graph.node.invalid', `Node ${index} must be an object.`));
        return;
      }
      const id = entry.id;
      if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
        findings.push(finding('graph.node.invalid_id', `Node ${index} needs a stable id matching ${ID_PATTERN.source}.`));
        return;
      }
      if (seenNodeIds.has(id)) {
        findings.push(finding('graph.node.duplicate_id', `Node id "${id}" is declared more than once.`, { nodeId: id }));
        return;
      }
      seenNodeIds.add(id);
      const type = entry.type;
      if (!isNodeGraphNodeType(type)) {
        findings.push(finding('graph.node.unknown_type', `Node "${id}" has unknown type "${String(type)}".`, { nodeId: id }));
        return;
      }
      const allowedNodeKeys = new Set(['id', 'type', 'position', 'properties', 'privateNotes']);
      for (const key of Object.keys(entry)) {
        if (!allowedNodeKeys.has(key)) findings.push(finding('graph.node.unknown_property', `Node "${id}" has unsupported key "${key}".`, { nodeId: id }));
      }
      const position = validatePosition(entry.position, id, findings);
      if (!position) return;
      let properties: Record<string, unknown> = {};
      if (entry.properties !== undefined) {
        if (!isPlainObject(entry.properties)) {
          findings.push(finding('graph.node.invalid_property', `Node "${id}" properties must be an object.`, { nodeId: id }));
          return;
        }
        properties = entry.properties;
      }
      if (entry.privateNotes !== undefined) {
        if (typeof entry.privateNotes !== 'string' || entry.privateNotes.length > NODE_GRAPH_MAX_PRIVATE_NOTES || !SAFE_TEXT.test(entry.privateNotes)) {
          findings.push(finding('graph.node.invalid_property', `Node "${id}" privateNotes must be bounded text.`, { nodeId: id }));
        }
      }
      const node: NodeGraphNode = { id, type, position, properties };
      if (typeof entry.privateNotes === 'string') node.privateNotes = entry.privateNotes;
      validateNodeProperties(node, context, findings);
      if (type === 'scene') {
        const sceneId = typeof properties.sceneId === 'string' && ID_PATTERN.test(properties.sceneId) ? properties.sceneId : id;
        if (seenSceneIds.has(sceneId)) {
          findings.push(finding('graph.scene.duplicate_id', `Scene nodes "${seenSceneIds.get(sceneId)}" and "${id}" both compile to scene id "${sceneId}".`, { nodeId: id }));
        } else {
          seenSceneIds.set(sceneId, id);
        }
      }
      if (type === 'visual') {
        const visualId = typeof properties.visualId === 'string' && properties.visualId.length > 0 ? properties.visualId : id;
        if (seenVisualIds.has(visualId)) {
          findings.push(finding('graph.visual.duplicate_id', `Visual nodes "${seenVisualIds.get(visualId)}" and "${id}" both compile to visual id "${visualId}".`, { nodeId: id }));
        } else {
          seenVisualIds.set(visualId, id);
        }
      }
      nodes.push(node);
      nodeById.set(id, node);
    });
    if (raw.nodes.length > NODE_GRAPH_MAX_NODES) {
      // The ceiling is already reported; do not silently accept overflow input.
    }
  }

  const edges: NodeGraphEdge[] = [];
  const seenEdgeIds = new Set<string>();
  const seenEdgePairs = new Set<string>();
  const occupiedOutputs = new Set<string>();
  const occupiedInputs = new Set<string>();
  const validEdges: NodeGraphEdge[] = [];
  if (!Array.isArray(raw.edges)) {
    findings.push(finding('graph.invalid', 'Node graph needs an "edges" array.'));
  } else {
    if (raw.edges.length > NODE_GRAPH_MAX_EDGES) {
      findings.push(finding('graph.too_many_edges', `Node graph has ${raw.edges.length} edges; the limit is ${NODE_GRAPH_MAX_EDGES}.`));
    }
    raw.edges.slice(0, NODE_GRAPH_MAX_EDGES).forEach((entry, index) => {
      if (!isPlainObject(entry)) {
        findings.push(finding('graph.edge.invalid', `Edge ${index} must be an object.`));
        return;
      }
      const id = entry.id;
      if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
        findings.push(finding('graph.edge.invalid_id', `Edge ${index} needs a stable id matching ${ID_PATTERN.source}.`));
        return;
      }
      if (seenEdgeIds.has(id)) {
        findings.push(finding('graph.edge.duplicate_id', `Edge id "${id}" is declared more than once.`, { edgeId: id }));
        return;
      }
      seenEdgeIds.add(id);
      const allowedEdgeKeys = new Set(['id', 'from', 'to']);
      for (const key of Object.keys(entry)) {
        if (!allowedEdgeKeys.has(key)) findings.push(finding('graph.edge.invalid', `Edge "${id}" has unsupported key "${key}".`, { edgeId: id }));
      }
      const readPortRef = (ref: unknown, side: 'from' | 'to'): NodeGraphPortRef | null => {
        if (!isPlainObject(ref) || typeof ref.nodeId !== 'string' || typeof ref.portId !== 'string') {
          findings.push(finding('graph.edge.invalid', `Edge "${id}" ${side} needs { nodeId, portId }.`, { edgeId: id }));
          return null;
        }
        return { nodeId: ref.nodeId, portId: ref.portId };
      };
      const from = readPortRef(entry.from, 'from');
      const to = readPortRef(entry.to, 'to');
      if (!from || !to) return;
      const source = nodeById.get(from.nodeId);
      const target = nodeById.get(to.nodeId);
      if (!source) {
        findings.push(finding('graph.edge.unknown_node', `Edge "${id}" from node "${from.nodeId}" which does not exist.`, { edgeId: id, nodeId: from.nodeId }));
        return;
      }
      if (!target) {
        findings.push(finding('graph.edge.unknown_node', `Edge "${id}" to node "${to.nodeId}" which does not exist.`, { edgeId: id, nodeId: to.nodeId }));
        return;
      }
      const outputPort = portOf(source.type, 'output', from.portId);
      if (!outputPort) {
        const isInput = Boolean(portOf(source.type, 'input', from.portId));
        findings.push(finding(
          isInput ? 'graph.edge.invalid_direction' : 'graph.edge.unknown_port',
          isInput
            ? `Edge "${id}" starts at input port "${source.id}.${from.portId}".`
            : `Edge "${id}" names unknown output port "${from.nodeId}.${from.portId}".`,
          { edgeId: id, nodeId: source.id, portId: from.portId },
        ));
        return;
      }
      const inputPort = portOf(target.type, 'input', to.portId);
      if (!inputPort) {
        const isOutput = Boolean(portOf(target.type, 'output', to.portId));
        findings.push(finding(
          isOutput ? 'graph.edge.invalid_direction' : 'graph.edge.unknown_port',
          isOutput
            ? `Edge "${id}" ends at output port "${target.id}.${to.portId}".`
            : `Edge "${id}" names unknown input port "${to.nodeId}.${to.portId}".`,
          { edgeId: id, nodeId: target.id, portId: to.portId },
        ));
        return;
      }
      if (outputPort.type !== inputPort.type) {
        findings.push(finding(
          'graph.edge.type_mismatch',
          `Edge "${id}" connects ${outputPort.type} output "${from.nodeId}.${from.portId}" to ${inputPort.type} input "${to.nodeId}.${to.portId}".`,
          { edgeId: id, nodeId: to.nodeId, portId: to.portId },
        ));
        return;
      }
      const pairKey = `${from.nodeId}:${from.portId}->${to.nodeId}:${to.portId}`;
      if (seenEdgePairs.has(pairKey)) {
        findings.push(finding('graph.edge.duplicate', `Edge "${id}" duplicates the connection ${pairKey}.`, { edgeId: id }));
        return;
      }
      seenEdgePairs.add(pairKey);
      const outputKey = `${from.nodeId}:${from.portId}`;
      const inputKey = `${to.nodeId}:${to.portId}`;
      if (occupiedOutputs.has(outputKey)) {
        findings.push(finding('graph.edge.port_busy', `Output port "${outputKey}" already has a connection.`, { edgeId: id, nodeId: from.nodeId, portId: from.portId }));
        return;
      }
      if (occupiedInputs.has(inputKey)) {
        findings.push(finding('graph.edge.port_busy', `Input port "${inputKey}" already has a connection.`, { edgeId: id, nodeId: to.nodeId, portId: to.portId }));
        return;
      }
      occupiedOutputs.add(outputKey);
      occupiedInputs.add(inputKey);
      const edge: NodeGraphEdge = { id, from, to };
      edges.push(edge);
      validEdges.push(edge);
    });
  }

  const startNodes = nodes.filter((node) => node.type === 'start');
  const endNodes = nodes.filter((node) => node.type === 'end');
  const sceneNodes = nodes.filter((node) => node.type === 'scene');
  if (startNodes.length !== 1) {
    findings.push(finding('graph.start.count', `Graph needs exactly one Start node; found ${startNodes.length}.`));
  }
  if (endNodes.length !== 1) {
    findings.push(finding('graph.end.count', `Graph needs exactly one End node; found ${endNodes.length}.`));
  }
  if (sceneNodes.length === 0) {
    findings.push(finding('graph.scene.missing', 'Graph needs at least one Scene node.'));
  }
  if (sceneNodes.length > NODE_GRAPH_MAX_SCENES) {
    findings.push(finding('graph.resource.scenes', `Graph has ${sceneNodes.length} scene nodes; the limit is ${NODE_GRAPH_MAX_SCENES}.`));
  }

  const incomingByPort = new Map<string, NodeGraphEdge>();
  const outgoingByPort = new Map<string, NodeGraphEdge>();
  for (const edge of validEdges) {
    incomingByPort.set(`${edge.to.nodeId}:${edge.to.portId}`, edge);
    outgoingByPort.set(`${edge.from.nodeId}:${edge.from.portId}`, edge);
  }
  for (const node of nodes) {
    const definition = NODE_GRAPH_REGISTRY[node.type];
    for (const port of definition.inputs) {
      if (port.required && !incomingByPort.has(`${node.id}:${port.id}`)) {
        findings.push(finding(
          'graph.disconnected_input',
          `Required input "${node.id}.${port.id}" (${port.type}) is not connected.`,
          { nodeId: node.id, portId: port.id },
        ));
      }
    }
    for (const port of definition.outputs) {
      if (port.required && !outgoingByPort.has(`${node.id}:${port.id}`)) {
        findings.push(finding(
          'graph.disconnected_output',
          `Output "${node.id}.${port.id}" (${port.type}) is not connected.`,
          { nodeId: node.id, portId: port.id },
        ));
      }
    }
  }

  // Cycle detection over node-to-node edges (including visual/audio attachments).
  const adjacency = new Map<string, string[]>();
  for (const node of nodes) adjacency.set(node.id, []);
  for (const edge of validEdges) {
    const list = adjacency.get(edge.from.nodeId);
    if (list) list.push(edge.to.nodeId);
  }
  const color = new Map<string, 0 | 1 | 2>();
  let cycleNode: string | null = null;
  const visit = (nodeId: string): boolean => {
    color.set(nodeId, 1);
    for (const next of adjacency.get(nodeId) ?? []) {
      const state = color.get(next) ?? 0;
      if (state === 1) {
        cycleNode = next;
        return true;
      }
      if (state === 0 && visit(next)) return true;
    }
    color.set(nodeId, 2);
    return false;
  };
  for (const node of nodes) {
    if ((color.get(node.id) ?? 0) === 0 && visit(node.id)) break;
  }
  if (cycleNode) {
    findings.push(finding('graph.cycle', `Graph contains a cycle including node "${cycleNode}".`, { nodeId: cycleNode }));
  }

  // Connectivity reachability from Start across all typed edges, plus the
  // directed linear flow chain that compiles scene order.
  if (startNodes.length === 1) {
    const undirected = new Map<string, string[]>();
    for (const node of nodes) undirected.set(node.id, []);
    for (const edge of validEdges) {
      undirected.get(edge.from.nodeId)?.push(edge.to.nodeId);
      undirected.get(edge.to.nodeId)?.push(edge.from.nodeId);
    }
    const reachable = new Set<string>();
    const queue = [startNodes[0]!.id];
    while (queue.length > 0) {
      const id = queue.shift()!;
      if (reachable.has(id)) continue;
      reachable.add(id);
      for (const next of undirected.get(id) ?? []) if (!reachable.has(next)) queue.push(next);
    }
    for (const node of nodes) {
      if (!reachable.has(node.id)) {
        findings.push(finding('graph.unreachable', `Node "${node.id}" is not connected to the Start chain.`, { nodeId: node.id }));
      }
    }
    const directedPath = new Set<string>();
    let current: NodeGraphNode | undefined = startNodes[0];
    let guard = 0;
    while (current && guard <= nodes.length + 1) {
      guard += 1;
      directedPath.add(current.id);
      if (current.type === 'end') break;
      const edge = outgoingByPort.get(`${current.id}:out`);
      if (!edge) break;
      current = nodeById.get(edge.to.nodeId);
    }
    for (const scene of sceneNodes) {
      if (!directedPath.has(scene.id)) {
        findings.push(finding('graph.unreachable', `Scene node "${scene.id}" is not on the Start-to-End show chain.`, { nodeId: scene.id }));
      }
    }
    const endReached = directedPath.has(endNodes[0]?.id ?? '');
    if (endNodes.length === 1 && !endReached) {
      findings.push(finding('graph.end.unreachable', 'The End node is not reachable from Start along the flow chain.'));
    }
  }

  const ok = findings.length === 0;
  if (!ok) return { ok: false, findings };
  const graph: NodeGraphV1 = {
    schemaVersion: NODE_GRAPH_SCHEMA_VERSION,
    nodes: cloneJson(nodes),
    edges: cloneJson(edges),
  };
  if (viewport) graph.viewport = viewport;
  if (typeof raw.privateNotes === 'string') graph.privateNotes = raw.privateNotes;
  return { ok: true, graph, findings: [] };
}

function contextFromManifest(manifest: Record<string, unknown>): NodeGraphContext {
  const ids = new Set<string>();
  if (isPlainObject(manifest.audio) && Array.isArray(manifest.audio.assets)) {
    for (const entry of manifest.audio.assets) {
      if (isPlainObject(entry) && typeof entry.id === 'string') ids.add(entry.id);
    }
  }
  return { audioAssetIds: ids };
}

function nodeSceneId(node: NodeGraphNode): string {
  return typeof node.properties.sceneId === 'string' && ID_PATTERN.test(node.properties.sceneId) ? node.properties.sceneId : node.id;
}

function nodeVisualId(node: NodeGraphNode): string {
  return typeof node.properties.visualId === 'string' && node.properties.visualId.length > 0 ? node.properties.visualId : node.id;
}

function graphNodeIdsByType(value: unknown, type: NodeGraphNodeType): string[] {
  if (!isPlainObject(value) || !Array.isArray(value.nodes)) return [];
  const ids: string[] = [];
  for (const entry of value.nodes) {
    if (isPlainObject(entry) && entry.type === type && typeof entry.id === 'string' && ID_PATTERN.test(entry.id)) ids.push(entry.id);
  }
  return ids;
}

function graphSceneIds(value: unknown): string[] {
  if (!isPlainObject(value) || !Array.isArray(value.nodes)) return [];
  const ids: string[] = [];
  for (const entry of value.nodes) {
    if (!isPlainObject(entry) || entry.type !== 'scene' || typeof entry.id !== 'string' || !ID_PATTERN.test(entry.id)) continue;
    const props = isPlainObject(entry.properties) ? entry.properties : {};
    ids.push(typeof props.sceneId === 'string' && ID_PATTERN.test(props.sceneId) ? props.sceneId : entry.id);
  }
  return ids;
}

function buildWorldSettings(props: Record<string, unknown>): Record<string, unknown> {
  const world: Record<string, unknown> = { sceneId: props.sceneId };
  if (typeof props.preset === 'string') world.preset = props.preset;
  if (typeof props.look === 'string') world.look = props.look;
  if (isPlainObject(props.params)) {
    const params = validateParamRecord(props.params);
    if (params) world.params = params;
  }
  return world;
}

/**
 * Deterministically compile a validated graph into a production manifest.
 * Unrelated manifest fields, assets, private notes, metadata and legacy keys
 * are preserved. Graph-owned scenes, visuals, navigation, audio assignments /
 * cues and world settings are replaced from the graph.
 */
export function compileNodeGraph(
  graphInput: unknown,
  baseManifest: Record<string, unknown>,
  options: { context?: NodeGraphContext; previousGraph?: unknown } = {},
): NodeGraphCompileResult {
  if (!isPlainObject(baseManifest)) {
    return { ok: false, findings: [finding('graph.invalid', 'Base manifest must be an object.')] };
  }
  const context = options.context ?? contextFromManifest(baseManifest);
  const checked = validateNodeGraph(graphInput, context);
  if (!checked.ok || !checked.graph) return { ok: false, findings: checked.findings };
  const graph = checked.graph;
  const previousGraph = options.previousGraph !== undefined ? options.previousGraph : baseManifest.nodeGraph;
  const manifest = cloneJson(baseManifest);
  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));
  const incoming = new Map<string, NodeGraphEdge>();
  const outgoing = new Map<string, NodeGraphEdge>();
  for (const edge of graph.edges) {
    incoming.set(`${edge.to.nodeId}:${edge.to.portId}`, edge);
    outgoing.set(`${edge.from.nodeId}:${edge.from.portId}`, edge);
  }
  const start = graph.nodes.find((node) => node.type === 'start')!;
  const orderedScenes: NodeGraphNode[] = [];
  let current: NodeGraphNode | undefined = start;
  let guard = 0;
  while (current && guard <= graph.nodes.length + 1) {
    guard += 1;
    if (current.type === 'end') break;
    const edge = outgoing.get(`${current.id}:out`);
    if (!edge) break;
    const next = nodeById.get(edge.to.nodeId);
    if (!next) break;
    if (next.type === 'scene') orderedScenes.push(next);
    current = next;
  }

  // --- visuals ---------------------------------------------------------
  const baseVisuals = Array.isArray(manifest.visuals) ? manifest.visuals : [];
  const visualMap = new Map<string, unknown>();
  for (const entry of baseVisuals) {
    if (isPlainObject(entry) && typeof entry.id === 'string') visualMap.set(entry.id, cloneJson(entry));
  }
  for (const node of graph.nodes) {
    if (node.type !== 'visual') continue;
    const built = buildVisualDocument(node);
    if (!built.document || !built.visualId) {
      return { ok: false, findings: built.findings.length > 0 ? built.findings : [finding('graph.visual.invalid', `Visual node "${node.id}" could not be compiled.`, { nodeId: node.id })] };
    }
    visualMap.set(built.visualId, built.document);
  }

  // --- scenes, graph audio and world settings --------------------------
  const baseScenes = Array.isArray(manifest.scenes) ? manifest.scenes : [];
  const baseSceneById = new Map<string, Record<string, unknown>>();
  for (const entry of baseScenes) {
    if (isPlainObject(entry) && typeof entry.id === 'string') baseSceneById.set(entry.id, entry);
  }
  const baseStudio = isPlainObject(manifest.studio) ? cloneJson(manifest.studio) : null;
  const baseStudioScenes = baseStudio && isPlainObject(baseStudio.scenes) ? baseStudio.scenes : {};
  const sceneList: Array<Record<string, unknown>> = [];
  const audioAssignments = new Map<string, Record<string, unknown>>();
  const audioCues: Array<Record<string, unknown>> = [];
  const studioSceneSettings = new Map<string, Record<string, unknown>>();
  const sceneIds: string[] = [];
  let needsStudio = false;

  for (const sceneNode of orderedScenes) {
    const props = sceneNode.properties;
    const sceneId = nodeSceneId(sceneNode);
    sceneIds.push(sceneId);
    const legacy = baseSceneById.get(sceneId);
    const scene = legacy ? cloneJson(legacy) : {};
    scene.id = sceneId;
    scene.title = props.title;
    scene.body = typeof props.body === 'string' ? props.body : '';
    if (typeof props.notes === 'string') scene.notes = props.notes;
    delete scene.audio;

    let visualId: string | undefined;
    const visualEdge = incoming.get(`${sceneNode.id}:visual`);
    if (visualEdge) {
      const visualNode = nodeById.get(visualEdge.from.nodeId);
      if (visualNode && visualNode.type === 'visual') {
        const built = buildVisualDocument(visualNode);
        if (built.document && built.visualId) {
          visualId = built.visualId;
          visualMap.set(built.visualId, built.document);
        }
      }
    }
    if (visualId) scene.visual = visualId;
    else delete scene.visual;
    sceneList.push(scene);

    const legacySettings = isPlainObject(baseStudioScenes[sceneId]) ? cloneJson(baseStudioScenes[sceneId] as Record<string, unknown>) : {};
    delete legacySettings.world;
    delete legacySettings.durationMs;
    delete legacySettings.advance;
    if (typeof props.durationMs === 'number') legacySettings.durationMs = props.durationMs;
    if (props.advance === 'manual' || props.advance === 'timed') legacySettings.advance = props.advance;
    const worldEdge = incoming.get(`${sceneNode.id}:world`);
    if (worldEdge) {
      const worldNode = nodeById.get(worldEdge.from.nodeId);
      if (worldNode && worldNode.type === 'world') {
        legacySettings.world = buildWorldSettings(worldNode.properties);
        needsStudio = true;
      }
    }
    if (Object.keys(legacySettings).length > 0) studioSceneSettings.set(sceneId, legacySettings);

    const audioEdge = incoming.get(`${sceneNode.id}:audio`);
    if (audioEdge) {
      const audioNode = nodeById.get(audioEdge.from.nodeId);
      if (audioNode && audioNode.type === 'audio') {
        const audioProps = audioNode.properties;
        const assetId = String(audioProps.assetId);
        if (audioProps.channel === 'music') {
          const assignment: Record<string, unknown> = {
            music: assetId,
            loop: audioProps.loop !== false,
            persistent: audioProps.persistent === true,
            volume: typeof audioProps.volume === 'number' ? audioProps.volume : 0.7,
          };
          audioAssignments.set(sceneId, assignment);
        } else {
          const cue: Record<string, unknown> = {
            id: `graph-${audioNode.id}`,
            name: typeof audioProps.label === 'string' && audioProps.label.trim() ? audioProps.label.trim() : `Graph ${audioNode.id}`,
            asset: assetId,
            channel: 'sfx',
            sceneId,
            offsetMs: typeof audioProps.offsetMs === 'number' ? audioProps.offsetMs : 0,
            trigger: typeof audioProps.trigger === 'string' ? audioProps.trigger : 'scene-enter',
            action: typeof audioProps.action === 'string' ? audioProps.action : 'play',
          };
          if (typeof audioProps.loop === 'boolean') cue.loop = audioProps.loop;
          if (typeof audioProps.volume === 'number') cue.volume = audioProps.volume;
          if (typeof audioProps.fadeMs === 'number') cue.fadeMs = audioProps.fadeMs;
          audioCues.push(cue);
          const existingAssignment = audioAssignments.get(sceneId) ?? {};
          existingAssignment.sfx = [...(Array.isArray(existingAssignment.sfx) ? existingAssignment.sfx : []), assetId];
          audioAssignments.set(sceneId, existingAssignment);
        }
      }
    }
  }

  manifest.scenes = sceneList;
  if (visualMap.size > 0 || manifest.visuals !== undefined) {
    manifest.visuals = [...visualMap.values()];
  }

  // --- navigation cues and remote layout (graph-owned) -----------------
  manifest.cues = sceneList.map((scene) => ({
    name: scene.title,
    action: { verb: 'goto', sceneId: scene.id },
  }));
  manifest.remoteLayout = {
    buttons: [
      ...sceneList.map((scene, index) => ({
        label: String(scene.title),
        action: { verb: 'goto', sceneId: scene.id },
        order: index,
        group: 'scenes',
      })),
      { label: 'Previous', action: { verb: 'previous' }, order: sceneList.length, group: 'nav' },
      { label: 'Next', action: { verb: 'next' }, order: sceneList.length + 1, group: 'nav' },
    ],
  };

  // --- studio scene settings and worlds --------------------------------
  if (baseStudio || needsStudio || studioSceneSettings.size > 0) {
    const studio = baseStudio ?? cloneJson(defaultStudioConfig() as unknown as Record<string, unknown>);
    const nextSceneSettings: Record<string, unknown> = {};
    for (const sceneId of sceneIds) {
      const settings = studioSceneSettings.get(sceneId);
      if (settings) nextSceneSettings[sceneId] = settings;
    }
    studio.scenes = nextSceneSettings;
    manifest.studio = studio;
  }

  // --- audio graph-owned assignments and cues --------------------------
  const baseAudio = isPlainObject(manifest.audio) ? cloneJson(manifest.audio) : null;
  const hasAudioNodes = graph.nodes.some((node) => node.type === 'audio');
  if (baseAudio || hasAudioNodes) {
    const audio = baseAudio ?? { assets: [], presets: [], scenes: {}, cues: [] };
    const previousSceneIds = new Set(graphSceneIds(previousGraph));
    const currentSceneIds = new Set(sceneIds);
    const generatedCueIds = new Set<string>();
    for (const id of [...graphNodeIdsByType(previousGraph, 'audio'), ...graph.nodes.filter((node) => node.type === 'audio').map((node) => node.id)]) {
      generatedCueIds.add(`graph-${id}`);
    }
    const nextAudioScenes: Record<string, unknown> = {};
    if (isPlainObject(audio.scenes)) {
      for (const [sceneId, assignment] of Object.entries(audio.scenes)) {
        if (!currentSceneIds.has(sceneId)) continue;
        if (previousSceneIds.has(sceneId)) continue;
        nextAudioScenes[sceneId] = cloneJson(assignment);
      }
    }
    for (const [sceneId, assignment] of audioAssignments) nextAudioScenes[sceneId] = assignment;
    audio.scenes = nextAudioScenes;
    const existingCues = Array.isArray(audio.cues) ? audio.cues : [];
    const keptCues = existingCues.filter((cue) => !(isPlainObject(cue) && typeof cue.id === 'string' && generatedCueIds.has(cue.id)));
    audio.cues = [...keptCues, ...audioCues];
    if (!Array.isArray(audio.assets)) audio.assets = [];
    if (!Array.isArray(audio.presets)) audio.presets = [];
    manifest.audio = audio;
  }

  manifest.nodeGraph = cloneJson(graph);
  return { ok: true, manifest, graph, findings: [] };
}

function generatedVisualIds(graph: NodeGraphV1): string[] {
  return graph.nodes.filter((node) => node.type === 'visual').map(nodeVisualId);
}

function generatedAudioCueIds(graph: NodeGraphV1): string[] {
  return graph.nodes.filter((node) => node.type === 'audio').map((node) => `graph-${node.id}`);
}

/**
 * Canonical projection of fields owned by the graph. Used to verify that the
 * persisted production matches its graph and to refuse silent editor drift.
 */
export function nodeGraphOwnedSnapshot(manifest: Record<string, unknown>, graphInput: unknown): string {
  const checked = validateNodeGraph(graphInput, contextFromManifest(manifest));
  const graph = checked.graph;
  if (!graph) return '';
  const sceneIds = graph.nodes.filter((node) => node.type === 'scene').map(nodeSceneId);
  const visualsSource = Array.isArray(manifest.visuals) ? manifest.visuals : [];
  const visualById = new Map<string, unknown>();
  for (const entry of visualsSource) {
    if (isPlainObject(entry) && typeof entry.id === 'string') visualById.set(entry.id, entry);
  }
  const visuals: Record<string, unknown> = {};
  for (const visualId of generatedVisualIds(graph)) visuals[visualId] = visualById.get(visualId) ?? null;
  const studio = isPlainObject(manifest.studio) && isPlainObject(manifest.studio.scenes) ? manifest.studio.scenes : {};
  const studioScenes: Record<string, unknown> = {};
  for (const sceneId of sceneIds) studioScenes[sceneId] = studio[sceneId] ?? null;
  const audio = isPlainObject(manifest.audio) ? manifest.audio : {};
  const audioScenesSource = isPlainObject(audio.scenes) ? audio.scenes : {};
  const audioScenes: Record<string, unknown> = {};
  for (const sceneId of sceneIds) audioScenes[sceneId] = audioScenesSource[sceneId] ?? null;
  const cueIds = new Set(generatedAudioCueIds(graph));
  const audioCues = (Array.isArray(audio.cues) ? audio.cues : []).filter((cue) => isPlainObject(cue) && typeof cue.id === 'string' && cueIds.has(cue.id));
  return stableStringify({
    scenes: manifest.scenes ?? null,
    cues: manifest.cues ?? null,
    remoteLayout: manifest.remoteLayout ?? null,
    visuals,
    studioScenes,
    audioScenes,
    audioCues,
  });
}

/** Validate that a persisted graph-enabled manifest has matching compiled fields. */
export function validateNodeGraphCompilation(manifest: Record<string, unknown>, graphInput: unknown): NodeGraphFinding[] {
  const context = contextFromManifest(manifest);
  const checked = validateNodeGraph(graphInput, context);
  if (!checked.ok || !checked.graph) return checked.findings;
  const compiled = compileNodeGraph(checked.graph, manifest, { context, previousGraph: checked.graph });
  if (!compiled.ok || !compiled.manifest) return compiled.findings;
  const actual = nodeGraphOwnedSnapshot(manifest, checked.graph);
  const expected = nodeGraphOwnedSnapshot(compiled.manifest, checked.graph);
  if (actual !== expected) {
    return [finding(
      'graph.stale_compiled',
      'Graph-owned production fields do not match the graph compilation. Recompile in Node Composer before saving, exporting or activating.',
    )];
  }
  return [];
}

/** Strip graph-only private material for sanitized cartridge export. */
export function sanitizeNodeGraphForExport(value: unknown): unknown {
  if (!isPlainObject(value)) return value;
  const next = cloneJson(value);
  delete next.privateNotes;
  if (Array.isArray(next.nodes)) {
    next.nodes = next.nodes.map((entry) => {
      if (!isPlainObject(entry)) return entry;
      const node = { ...entry };
      delete node.privateNotes;
      if (isPlainObject(node.properties)) {
        const properties = { ...node.properties };
        delete properties.notes;
        node.properties = properties;
      }
      return node;
    });
  }
  return next;
}

/** Stable editor-friendly starter graph matching the supported node registry. */
export function starterNodeGraph(): NodeGraphV1 {
  return {
    schemaVersion: NODE_GRAPH_SCHEMA_VERSION,
    viewport: { x: 24, y: 24, zoom: 1 },
    nodes: [
      { id: 'start-1', type: 'start', position: { x: 40, y: 180 }, properties: {} },
      {
        id: 'scene-1',
        type: 'scene',
        position: { x: 300, y: 150 },
        properties: { sceneId: 'scene-one', title: 'Scene One', body: 'First scene compiled from the node graph.', durationMs: 8000, advance: 'manual' },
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
