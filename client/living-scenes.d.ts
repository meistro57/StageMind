// Type surface for client/living-scenes.js (plain JS browser module).

export interface LivingSceneInstance {
  element: any;
  rendererVersion: string;
  sceneId(): string;
  update(block: Record<string, any>, ctx?: { reducedMotion?: boolean; suspended?: boolean; animate?: boolean }): void;
  setFocused(focused: boolean): void;
  pause(): void;
  resume(ctx?: { reducedMotion?: boolean; suspended?: boolean }): void;
  step(deltaSeconds?: number): void;
  replay(): void;
  reset(): void;
  state(): Record<string, any>;
  positions(limit?: number): Array<[number, number, number]>;
  telemetry(): Record<string, number>;
  unmount(): void;
}

export function getLivingSceneTelemetry(): Record<string, number>;
export function resetLivingSceneTelemetryForTests(): void;
export function listLivingSceneRendererIds(): string[];
export function hasLivingSceneRenderer(sceneId: unknown): boolean;
export function mountLivingSceneBlock(
  doc: any,
  block: Record<string, any>,
  ctx?: { reducedMotion?: boolean; suspended?: boolean; animate?: boolean },
): LivingSceneInstance;
