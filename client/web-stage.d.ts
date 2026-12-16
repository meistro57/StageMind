// Type surface for client/web-stage.js (plain JS browser module).

export {
  TRUSTED_COMPONENT_REGISTRY,
  isSafeWebStageImagePath,
  isSafeWebStageVideoPath,
  isSafeWebStageAssetPath,
  webStageAssetUrl,
  listTrustedComponentKinds,
} from './web-stage-registry.js';

export function wsBlockSignature(block: unknown): string;

export interface WebStageClientAdvice {
  action: 'ignore' | 'resync' | 'deactivate' | 'render';
  reason?: string;
  expectedSeq?: number;
  receivedSeq?: number;
  snapshot?: Record<string, any>;
}

export interface WebStageClientState {
  hasBaseline: boolean;
  active: boolean;
  activationEpoch: number;
  productionKey: string;
  productionRevision: number;
  webRevision: number;
  seq: number;
  activePageId: string | null;
}

export interface WebStageClient {
  acceptEvent(payload: unknown): WebStageClientAdvice;
  acceptSnapshot(snapshot: unknown): WebStageClientAdvice;
  state(): WebStageClientState;
  currentSnapshot(): Record<string, any> | null;
}

export interface WebStageReconcileStats {
  mode: 'idle' | 'unmount' | 'page-switch' | 'patch';
  pageId: string | null;
  preserved: number;
  patched: number;
  mounted: number;
  removed: number;
}

import type { SandboxTelemetry } from './web-stage-sandbox.js';
import type { Scene3DTelemetry } from './web-stage-3d.js';
export { getSandboxTelemetry } from './web-stage-sandbox.js';
export { getScene3DTelemetry } from './web-stage-3d.js';

export interface EmbeddedSvgCanvasTarget {
  element: HTMLElement;
  viewport: HTMLElement;
  blockId: string;
  readonly source: 'live-sketch' | 'visual';
  readonly visualId: string | null;
  update(nextBlock: unknown): void;
  setFocused(focused: boolean): void;
  setLiveState(label: string, hasSvg: boolean): void;
  clearVisual(): void;
  unmount(): void;
}

export interface WebStageRenderer {
  reconcile(snapshot: unknown, options?: { reducedMotion?: boolean }): WebStageReconcileStats;
  setSuspended(suspended: boolean): void;
  cancelTransitions(): void;
  stats(): WebStageReconcileStats;
  mountedBlockIds(): string[];
  sandboxTelemetry(): SandboxTelemetry;
  scene3DTelemetry(): Scene3DTelemetry;
  activeLiveCanvasTarget(): EmbeddedSvgCanvasTarget | null;
  visualCanvasTargets(): EmbeddedSvgCanvasTarget[];
  hasLiveCanvasInDocument(): boolean;
  focusedBlockId(): string | null;
}

export function createWebStageClient(): WebStageClient;
export function createWebStageRenderer(container: any, doc?: any): WebStageRenderer;
export function renderWebStageInto(
  container: any,
  snapshot: unknown,
  doc?: any,
  options?: { reducedMotion?: boolean },
): boolean;
