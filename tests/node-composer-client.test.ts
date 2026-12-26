import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addNode,
  canConnectPorts,
  connectPorts,
  deleteNode,
  disconnectEdge,
  moveNode,
  starterGraph,
  updateNodeProperties,
} from '../client/node-composer.js';

test('client graph helpers add, move, connect typed ports, refuse mismatches and delete nodes', () => {
  const initial = starterGraph();
  const added = addNode(initial, 'scene', { manifest: { scenes: [] } });
  assert.ok(added.nodeId);
  let graph = added.graph;

  const moved = moveNode(graph, added.nodeId!, { x: 412.4, y: 288.6 });
  assert.deepEqual(moved.nodes.find((node: any) => node.id === added.nodeId).position, { x: 412, y: 289 });

  const sceneA = graph.nodes.find((node: any) => node.id === 'scene-1');
  const sceneB = graph.nodes.find((node: any) => node.id === added.nodeId);
  assert.ok(sceneA && sceneB);
  const mismatch = canConnectPorts(graph, { nodeId: 'visual-1', portId: 'out' }, { nodeId: sceneB.id, portId: 'in' });
  assert.equal(mismatch.ok, false);
  assert.match(mismatch.error ?? '', /Type mismatch/);

  // Rewire Start -> scene-1 -> scene-2 -> End through typed flow ports.
  graph = disconnectEdge(graph, 'edge-scene-1-out-end-1-in');
  const first = connectPorts(graph, { nodeId: 'scene-1', portId: 'out' }, { nodeId: sceneB.id, portId: 'in' });
  assert.equal(first.ok, true);
  const second = connectPorts(first.graph, { nodeId: sceneB.id, portId: 'out' }, { nodeId: 'end-1', portId: 'in' });
  assert.equal(second.ok, true);
  assert.equal(second.graph.edges.length, 4);

  const updated = updateNodeProperties(second.graph, sceneB.id, { title: 'Second Scene', body: 'Compiled second' });
  assert.equal(updated.nodes.find((node: any) => node.id === sceneB.id).properties.title, 'Second Scene');

  const removed = deleteNode(updated, sceneB.id);
  assert.equal(removed.nodes.some((node: any) => node.id === sceneB.id), false);
  assert.equal(removed.edges.some((edge: any) => edge.from.nodeId === sceneB.id || edge.to.nodeId === sceneB.id), false);
});
