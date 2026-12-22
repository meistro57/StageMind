// StageMind Living Worlds — renderer dispatch map (single source of truth).
//
// Resolves a trusted sceneId to the client renderer that authenticates and
// renders it. This is the one place that decides whether a `living-scene`
// block is drawn by the legacy bounded pool engine (client/living-scenes.js,
// renderer `canvas-2d-pool-*`) or by the faithful original-Lab port
// (client/living-lab.js, renderer `living-lab-renderer-v1`).
//
// Any newly registered scene must declare its renderer here AND have a
// matching server/living-scenes.ts provenance entry, so a block can never be
// routed to a renderer the server did not authorise.

export const LIVING_LAB_RENDERER = 'living-lab-renderer-v1';
export const CANVAS_POOL_RENDERER = 'canvas-2d-pool-v1';

// Scene ids that must be drawn by the original-Lab port. Kept set-equal with
// the server's living-lab-parity pack entries (server/living-scenes.ts).
export const LIVING_LAB_SCENE_IDS = Object.freeze([
  'lab-fields',
  'lab-gravity-burst',
  'lab-particle-text',
]);

const LAB_SCENE_SET = new Set(LIVING_LAB_SCENE_IDS);

export function rendererForSceneId(sceneId) {
  if (typeof sceneId !== 'string') return CANVAS_POOL_RENDERER;
  return LAB_SCENE_SET.has(sceneId) ? LIVING_LAB_RENDERER : CANVAS_POOL_RENDERER;
}

export function isLivingLabSceneId(sceneId) {
  return typeof sceneId === 'string' && LAB_SCENE_SET.has(sceneId);
}
