export interface Scene3DTelemetry {
  createdRenderers: number;
  activeRenderers: number;
  disposedRenderers: number;
  disposedGeometries: number;
  disposedMaterials: number;
  disposedTextures: number;
  inPlaceUpdates: number;
  preservedObjects: number;
  contextLostEvents: number;
  contextRestoredEvents: number;
  fallbackMounts: number;
  framesRendered: number;
}

export function getScene3DTelemetry(): Scene3DTelemetry;
export function resetScene3DTelemetryForTests(): void;
export function mountScene3DBlock(
  doc: Document,
  block: { id: string; kind: 'scene-3d'; region?: string; props?: Record<string, unknown> },
  ctx?: Record<string, unknown>,
): {
  element: HTMLElement;
  readonly canvas: HTMLCanvasElement | null;
  update(nextBlock: unknown, nextCtx?: Record<string, unknown>): void;
  setFocused(focused: boolean): void;
  pause(): void;
  resume(nextCtx?: Record<string, unknown>): void;
  orbitBy(dTheta: number, dPhi: number): void;
  zoomBy(factor: number): void;
  resetCamera(): void;
  setLocalPaused(flag: boolean): void;
  objectCount(): number;
  unmount(): void;
};
