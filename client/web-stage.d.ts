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
export { getSandboxTelemetry } from './web-stage-sandbox.js';

export interface WebStageRenderer {
  reconcile(snapshot: unknown, options?: { reducedMotion?: boolean }): WebStageReconcileStats;
  setSuspended(suspended: boolean): void;
  cancelTransitions(): void;
  stats(): WebStageReconcileStats;
  mountedBlockIds(): string[];
  sandboxTelemetry(): SandboxTelemetry;
}

export function createWebStageClient(): WebStageClient;
export function createWebStageRenderer(container: any, doc?: any): WebStageRenderer;
export function renderWebStageInto(
  container: any,
  snapshot: unknown,
  doc?: any,
  options?: { reducedMotion?: boolean },
): boolean;
