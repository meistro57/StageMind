// Type surface for client/living-worlds-renderers.js (plain JS browser module).

export const LIVING_LAB_RENDERER: string;
export const CANVAS_POOL_RENDERER: string;
export const LIVING_LAB_SCENE_IDS: readonly string[];

export function rendererForSceneId(sceneId: unknown): string;
export function isLivingLabSceneId(sceneId: unknown): boolean;
