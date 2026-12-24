// Type declarations for client/studio-core.js so offline tests and server
// tooling can import the pure Studio timeline/editor helpers with types.

export const STUDIO_TRACK_KINDS: string[];
export const STUDIO_TRACK_LABELS: Record<string, string>;
export const STUDIO_DEFAULT_TRACK_IDS: Record<string, string>;
export const STUDIO_TRANSITION_STYLES: string[];
export const STUDIO_LIVING_WORLDS: string[];
export const STUDIO_AI_SAFE_ACTIONS: string[];

export function clamp(value: unknown, min: number, max: number): number;
export function formatClock(ms: number): string;
export function formatDurationMs(ms: number): string;
export function snapMs(value: number, options?: {
  boundaries?: number[];
  sceneBoundaries?: number[];
  stepMs?: number;
  thresholdMs?: number;
  snapToScenes?: boolean;
}): number;
export function msToX(ms: number, pixelsPerMs: number, scrollMs?: number): number;
export function xToMs(x: number, pixelsPerMs: number, scrollMs?: number, maxMs?: number): number;
export function createTransportClock(options?: {
  now?: () => number;
  durationMs?: number;
  loopRegion?: { startMs: number; endMs: number } | null;
  startMs?: number;
}): {
  position(): number;
  isPlaying(): boolean;
  duration(): number;
  setDuration(ms: number): void;
  setLoopRegion(region: { startMs: number; endMs: number } | null): void;
  play(): number;
  pause(): number;
  stop(): number;
  seek(ms: number): number;
  snapshot(): { positionMs: number; durationMs: number; playing: boolean; loopRegion: { startMs: number; endMs: number } | null; lastMs: number };
};
export function ensureStudio(manifest: Record<string, unknown>): Record<string, any>;
export function cloneManifest<T>(manifest: T): T;
export function uniqueSceneId(manifest: Record<string, unknown>, base?: string): string;
export function uniqueVisualId(manifest: Record<string, unknown>, base?: string): string;
export function addScene(manifest: Record<string, unknown>, options?: { title?: string; id?: string; index?: number }): { manifest: Record<string, any>; sceneId: string; visualId: string };
export function duplicateScene(manifest: Record<string, unknown>, sceneId: string): { manifest: Record<string, any>; sceneId: string | null; visualId: string | null };
export function deleteScene(manifest: Record<string, unknown>, sceneId: string): { manifest: Record<string, any>; deleted: boolean; reason?: string; nextSceneId?: string | null };
export function reorderScene(manifest: Record<string, unknown>, sceneId: string, direction: string | number): { manifest: Record<string, any>; moved: boolean };
export function setSceneDuration(manifest: Record<string, unknown>, sceneId: string, durationMs: number): Record<string, any>;
export function updateSceneInManifest(manifest: Record<string, unknown>, sceneId: string, patch: Record<string, unknown>): Record<string, any>;
export function upsertStudioCue(manifest: Record<string, unknown>, cue: Record<string, unknown>): Record<string, any>;
export function moveClipInManifest(manifest: Record<string, unknown>, clip: Record<string, any>, startMs: number, options?: Record<string, unknown>): Record<string, any>;
export function trimClipInManifest(manifest: Record<string, unknown>, clip: Record<string, any>, edge: string, deltaMs: number, options?: Record<string, unknown>): Record<string, any>;
export function saveEffectsLook(manifest: Record<string, unknown>, look: Record<string, unknown>): Record<string, any>;
export function applyLookToScene(manifest: Record<string, unknown>, sceneId: string, lookName: string): Record<string, any>;
export function assetUrl(draftId: string, path: string): string;
export function assetCategoryForExtension(filename: string): string;
