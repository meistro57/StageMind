// Type surface for client/web-stage.js (plain JS browser module).

export function isSafeWebStageAssetPath(src: unknown): boolean;
export function webStageAssetUrl(src: unknown): string | null;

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

export function createWebStageClient(): WebStageClient;
export function renderWebStageInto(container: any, snapshot: unknown, doc?: any): boolean;
