export const SANDBOX_PROTOCOL: 'stagemind-sandbox-v1';
export const SANDBOX_ALLOWED_INBOUND_TYPES: ReadonlySet<string>;
export const SANDBOX_MAX_MESSAGE_BYTES: number;
export const SANDBOX_MAX_MESSAGES_PER_SEC: number;
export const SANDBOX_INIT_TIMEOUT_MS: number;
export const SANDBOX_HEARTBEAT_TIMEOUT_MS: number;
export const SANDBOX_HEARTBEAT_INTERVAL_MS: number;
export const SANDBOX_MIN_HEIGHT: number;
export const SANDBOX_MAX_HEIGHT: number;
export const SANDBOX_PERMISSIONS_POLICY: string;

export interface SandboxTelemetry {
  isolationStatus: string;
  isolationDetail: { isolated: boolean; maxGapMs: number; ticks: number; reason: string } | null;
  mountsAttempted: number;
  mountsBlockedByPolicy: number;
  mountsBlockedByIsolation: number;
  activeIframes: number;
  destroyedCount: number;
  droppedStale: number;
  droppedOversized: number;
  rejectedCommands: number;
  rateLimitedCount: number;
  hangTerminatedCount: number;
  errorCount: number;
  nonOpaqueViolations: number;
  lastTerminationReason: string | null;
}

export function getSandboxTelemetry(): SandboxTelemetry;
export function resetSandboxProbeForTests(): void;
export function buildSandboxCsp(nonce: string): string;
export function buildSandboxSrcdoc(options: {
  block: { id: string; props?: Record<string, unknown> };
  mountToken: string;
  webRevision: number;
  activationEpoch: number;
  theme?: { preset?: string; accent?: string };
  reducedMotion?: boolean;
  nonce?: string;
}): string;
export function validateSandboxMessage(options: {
  origin: string;
  data: unknown;
  expectedMountToken: string;
  expectedBlockId: string;
  expectedRevision: number;
  expectedEpoch: number;
}):
  | { ok: true; type: 'ready' }
  | { ok: true; type: 'heartbeat'; seq: number }
  | { ok: true; type: 'status'; label: string }
  | { ok: true; type: 'runtime-error'; message: string }
  | { ok: false; reason: string; fatal: boolean };
export function probeSandboxProcessIsolation(
  doc?: Document,
  win?: Window,
): Promise<{ isolated: boolean; maxGapMs: number; ticks: number; reason: string }>;
export function mountCustomCodeBlock(
  doc: Document,
  block: { id: string; kind: 'custom-code'; region?: string; props?: Record<string, unknown> },
  ctx?: Record<string, unknown>,
): {
  element: HTMLElement;
  pause(): void;
  resume(nextCtx?: Record<string, unknown>): void;
  unmount(): void;
  syncTheme(nextTheme: { preset: string; accent: string; reducedMotion: boolean }): void;
};
