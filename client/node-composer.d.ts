// Type declarations for client/node-composer.js pure graph helpers.

export const NODE_COMPOSER_SCHEMA_VERSION: number;
export const NODE_CARD_WIDTH: number;
export const NODE_COMPOSER_PORT_META: Record<string, {
  type: string;
  label: string;
  shortLabel: string;
  color: string;
  description: string;
}>;
export const NODE_COMPOSER_REGISTRY: Record<string, {
  type: string;
  label: string;
  description: string;
  inputs: Array<{ id: string; type: string; direction: string; required: boolean; label: string }>;
  outputs: Array<{ id: string; type: string; direction: string; required: boolean; label: string }>;
}>;
export const NODE_COMPOSER_NODE_TYPES: string[];
export const NODE_COMPOSER_VISUAL_TEMPLATES: string[];

export function estimateNodeSize(type: string): { width: number; height: number };
export function cloneGraph<T>(graph: T): any;
export function portDefinition(nodeType: string, direction: 'input' | 'output', portId: string): { id: string; type: string; direction: string; required: boolean; label: string } | null;
export function uniqueNodeId(graph: any, base: string): string;
export function uniqueSceneIdInGraph(graph: any, base: string, manifest?: any): string;
export function uniqueVisualIdInGraph(graph: any, base: string, manifest?: any): string;
export function defaultNodeProperties(type: string, graph: any, manifest?: any, indexHint?: number): Record<string, unknown>;
export function findFreeNodePosition(graph: any, type: string, options?: { selectedNodeId?: string | null }): { x: number; y: number };
export function addNode(graph: any, type: string, options?: { id?: string; position?: { x: number; y: number }; properties?: Record<string, unknown>; manifest?: any; selectedNodeId?: string | null }): { graph: any; nodeId: string | null };
export function deleteNode(graph: any, nodeId: string): any;
export function moveNode(graph: any, nodeId: string, position: { x: number; y: number }): any;
export function updateNodeProperties(graph: any, nodeId: string, patch: Record<string, unknown>, options?: { privateNotes?: string }): any;
export function setGraphPrivateNotes(graph: any, privateNotes: string): any;
export function edgeIdFor(from: { nodeId: string; portId: string }, to: { nodeId: string; portId: string }, existingIds?: Set<string>): string;
export function canConnectPorts(graph: any, from: { nodeId: string; portId: string }, to: { nodeId: string; portId: string }): { ok: boolean; error?: string };
export function resolvePortConnection(graph: any, firstPort: { nodeId: string; portId: string; direction: string }, secondPort: { nodeId: string; portId: string; direction: string }): { ok: boolean; graph?: any; edge?: any; error?: string };
export function portCompatibility(graph: any, pendingPort: { nodeId: string; portId: string; direction: string } | null, targetPort: { nodeId: string; portId: string; direction: string }): 'idle' | 'selected' | 'compatible' | 'busy' | 'incompatible';
export function connectPorts(graph: any, from: { nodeId: string; portId: string }, to: { nodeId: string; portId: string }): { ok: boolean; graph: any; edge?: any; error?: string };
export function disconnectEdge(graph: any, edgeId: string): any;
export function disconnectNodeEdges(graph: any, nodeId: string): any;
export function findEdgeIntoPort(graph: any, nodeId: string, portId: string): any;
export function findEdgeFromPort(graph: any, nodeId: string, portId: string): any;
export function autoLayoutGraph(graph: any, options?: { mode?: 'row' | 'grid'; columnsPerRow?: number }): any;
export function describeGraphFinding(entry: { code?: string; message?: string; nodeId?: string; edgeId?: string }): { code: string; message: string; nodeId?: string; edgeId?: string; fixHint: string };
export function starterGraph(): any;
export function graphNodeLabel(node: any): string;
