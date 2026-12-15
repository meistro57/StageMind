// Type surface for client/live-sketch.js (plain JS browser module).

export const LIVE_SKETCH_MIN_SPEED: number;
export const LIVE_SKETCH_MAX_SPEED: number;
export const LIVE_SKETCH_DEFAULT_SPEED: number;
export const LIVE_SKETCH_MAX_QUEUE: number;
export const LIVE_SKETCH_MAX_PLAN_FRAMES: number;
export const LIVE_SKETCH_FALLBACK_ELEMENTS: number;
export const LIVE_SKETCH_FALLBACK_STEPS: number;
export const LIVE_SKETCH_FINAL_DELAY_MS: number;
export const LIVE_SKETCH_FALLBACK_DELAY_MS: number;

export interface LiveSketchScope {
  productionKey: string;
  productionRevision: number;
  activationEpoch: number;
  sessionGeneration: number;
}

export interface LiveSketchFrame {
  document: any;
  delayMs: number;
  phase: string;
}

export interface LiveSketchPlan {
  frames: any[];
  mode: 'progressive' | 'fallback' | 'noop' | 'clear';
  changedIds: string[];
  fallback?: boolean;
}

export interface LiveSketchEngine {
  controlEvent(payload: Record<string, unknown>): Record<string, any>;
  observeStage(input?: Record<string, unknown>): Record<string, any>;
  setBaseline(document: any, revision: number, meta?: Record<string, unknown>): Record<string, any>;
  acceptVisualUpdate(payload: Record<string, unknown>, options?: { reducedMotion?: boolean }): Record<string, any>;
  currentFrame(): { document: unknown; delayMs: number; phase: string; jobRevision: number; frameIndex: number; frameCount: number; planMode: string } | null;
  advanceStep(): ReturnType<LiveSketchEngine['currentFrame']>;
  finishNow(): Record<string, any>;
  snapshot(): Record<string, any>;
  reset(): void;
  hasQueue(): boolean;
  isPaused(): boolean;
  isEnabled(): boolean;
  setSpeed(value: number): number;
  tailDocument(): unknown;
  canonicalDocument(): unknown;
}

export function normaliseLiveSketchSpeed(value: unknown): number;
export function buildSketchRevealPlan(previousDocument: any, nextDocument: any, options?: { maxFrames?: number; fallbackThreshold?: number }): LiveSketchPlan;
export function createLiveSketchEngine(options?: { maxQueue?: number; maxPlanFrames?: number; fallbackThreshold?: number }): LiveSketchEngine;
