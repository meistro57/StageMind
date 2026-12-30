import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  NODE_COMPOSER_PORT_META,
  addNode,
  autoLayoutGraph,
  canConnectPorts,
  connectPorts,
  deleteNode,
  describeGraphFinding,
  disconnectEdge,
  estimateNodeSize,
  moveNode,
  portCompatibility,
  resolvePortConnection,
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

test('collision-free placement avoids overlapping existing nodes and autoLayoutGraph orders flow left-to-right', () => {
  let graph = starterGraph();
  const addedTypes = ['scene', 'world', 'audio', 'visual'];
  for (const type of addedTypes) {
    const res = addNode(graph, type, { manifest: { scenes: [] }, selectedNodeId: 'scene-1' });
    assert.ok(res.nodeId);
    graph = res.graph;
  }

  // Verify no pair of nodes overlaps after repeated additions.
  const boxes = graph.nodes.map((node: any) => {
    const size = estimateNodeSize(node.type);
    return { id: node.id, x: node.position.x, y: node.position.y, w: size.width, h: size.height };
  });
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const a = boxes[i];
      const b = boxes[j];
      const overlap = !(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y);
      assert.equal(overlap, false, `Expected ${a.id} and ${b.id} not to overlap`);
    }
  }

  // Connect second scene into flow chain and verify autoLayoutGraph places Start < Scene 1 < Scene 2 < End.
  const secondScene = graph.nodes.find((node: any) => node.type === 'scene' && node.id !== 'scene-1');
  assert.ok(secondScene);
  graph = disconnectEdge(graph, 'edge-scene-1-out-end-1-in');
  graph = connectPorts(graph, { nodeId: 'scene-1', portId: 'out' }, { nodeId: secondScene.id, portId: 'in' }).graph;
  graph = connectPorts(graph, { nodeId: secondScene.id, portId: 'out' }, { nodeId: 'end-1', portId: 'in' }).graph;

  const tidied = autoLayoutGraph(graph);
  const posOf = (id: string) => tidied.nodes.find((n: any) => n.id === id).position;
  assert.ok(posOf('start-1').x < posOf('scene-1').x);
  assert.ok(posOf('scene-1').x < posOf(secondScene.id).x);
  assert.ok(posOf(secondScene.id).x < posOf('end-1').x);
  // Visual attached to scene-1 sits cleanly beneath scene-1.
  assert.equal(posOf('visual-1').x, posOf('scene-1').x);
  assert.ok(posOf('visual-1').y > posOf('scene-1').y);
});

test('bidirectional port wiring, compatibility states and actionable validation hints', () => {
  assert.deepEqual(Object.keys(NODE_COMPOSER_PORT_META).sort(), ['audio', 'flow', 'visual', 'world']);
  let graph = starterGraph();
  const worldRes = addNode(graph, 'world', { manifest: { scenes: [] } });
  graph = worldRes.graph;

  // Compatibility when selecting world output: scene-1.world is compatible, scene-1.in is incompatible, scene-1.visual is incompatible.
  const pending = { nodeId: worldRes.nodeId!, portId: 'out', direction: 'output' };
  assert.equal(portCompatibility(graph, pending, { nodeId: worldRes.nodeId!, portId: 'out', direction: 'output' }), 'selected');
  assert.equal(portCompatibility(graph, pending, { nodeId: 'scene-1', portId: 'world', direction: 'input' }), 'compatible');
  assert.equal(portCompatibility(graph, pending, { nodeId: 'scene-1', portId: 'in', direction: 'input' }), 'incompatible');
  assert.equal(portCompatibility(graph, pending, { nodeId: 'scene-1', portId: 'visual', direction: 'input' }), 'incompatible');

  // Input-first reverse connection also succeeds cleanly.
  const reverse = resolvePortConnection(
    graph,
    { nodeId: 'scene-1', portId: 'world', direction: 'input' },
    { nodeId: worldRes.nodeId!, portId: 'out', direction: 'output' },
  );
  assert.equal(reverse.ok, true);
  assert.equal(reverse.edge?.from.nodeId, worldRes.nodeId);
  assert.equal(reverse.edge?.to.nodeId, 'scene-1');
  assert.equal(reverse.edge?.to.portId, 'world');

  // Actionable validation hints provide concrete fixes for common creator errors.
  const disconnected = describeGraphFinding({ code: 'graph.disconnected_output', message: 'Output not connected.', nodeId: 'world-5' });
  assert.match(disconnected.fixHint, /Connect this node/i);
  const missingAudio = describeGraphFinding({ code: 'graph.audio.unknown_asset', message: 'Unknown audio asset.', nodeId: 'audio-6' });
  assert.match(missingAudio.fixHint, /Assets tab/i);
  const cycle = describeGraphFinding({ code: 'graph.cycle', message: 'Graph contains a cycle.' });
  assert.match(cycle.fixHint, /linear/i);
});

test('autoLayoutGraph supports optional multi-row grid layout without overlapping nodes on 43-node workshop graph', () => {
  const workshop = JSON.parse(readFileSync(resolve('examples/productions/stagemind-workshop/production.json'), 'utf8'));
  const singleRow = autoLayoutGraph(workshop.nodeGraph, { mode: 'row' });
  const multiRow = autoLayoutGraph(workshop.nodeGraph, { mode: 'grid', columnsPerRow: 5 });

  assert.equal(multiRow.nodes.length, 43);
  assert.equal(multiRow.edges.length, workshop.nodeGraph.edges.length);

  const spanOf = (g: any) => {
    const xs = g.nodes.map((n: any) => n.position.x);
    const ys = g.nodes.map((n: any) => n.position.y);
    return { width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
  };
  const rowSpan = spanOf(singleRow);
  const gridSpan = spanOf(multiRow);
  assert.ok(gridSpan.width < rowSpan.width * 0.35, `multi-row grid width (${gridSpan.width}) should be far narrower than single row (${rowSpan.width})`);
  assert.ok(gridSpan.height > rowSpan.height * 2, `multi-row grid height (${gridSpan.height}) should span multiple rows`);

  // Verify zero node bounding-box overlaps in multi-row grid layout.
  for (let i = 0; i < multiRow.nodes.length; i += 1) {
    const a = multiRow.nodes[i];
    const sa = estimateNodeSize(a.type);
    for (let j = i + 1; j < multiRow.nodes.length; j += 1) {
      const b = multiRow.nodes[j];
      const sb = estimateNodeSize(b.type);
      const overlaps = !(
        a.position.x + sa.width <= b.position.x ||
        b.position.x + sb.width <= a.position.x ||
        a.position.y + sa.height <= b.position.y ||
        b.position.y + sb.height <= a.position.y
      );
      assert.equal(overlaps, false, `multi-row nodes ${a.id} and ${b.id} must not overlap`);
    }
  }
});
