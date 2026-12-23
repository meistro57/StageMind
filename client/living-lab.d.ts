// Type surface for client/living-lab.js (plain JS browser module).
//
// The faithful original-Lab parity port (issue #65). Exposes the same
// LivingSceneInstance-compatible lifecycle surface as client/living-scenes.js
// so web-stage.js and director.js can dispatch to either renderer uniformly.

export interface LivingLabInstance {
  element: any;
  rendererVersion: string;
  sceneId(): string;
  update(block: Record<string, any>, ctx?: { reducedMotion?: boolean; suspended?: boolean; animate?: boolean }): void;
  setFocused(focused: boolean): void;
  pause(): void;
  resume(ctx?: { reducedMotion?: boolean; suspended?: boolean }): void;
  step(deltaSeconds?: number): void;
  replay(): void;
  replayTransition(): void;
  reset(): void;
  state(): Record<string, any>;
  positions(limit?: number): Array<[number, number, number]>;
  telemetry(): Record<string, any>;
  unmount(): void;
}

export function mountLivingLabBlock(
  doc: any,
  block: Record<string, any>,
  ctx?: { reducedMotion?: boolean; suspended?: boolean; animate?: boolean },
): LivingLabInstance;

export function listLivingLabWorldFields(): string[];
export function listLivingLabTransitionStyles(): string[];
export function hasLivingLabWorldField(field: string): boolean;
export function getLivingLabTelemetry(): Record<string, number>;
export function resetLivingLabTelemetryForTests(): void;
