export const VOICE_LAB_SCHEMA: string;

export interface VoiceLabMetric {
  available: boolean;
  value: unknown;
  unit: string | null;
  source: 'measured' | 'simulated' | 'unavailable';
  note?: string;
}

export interface VoiceLabReport {
  schema: string;
  schemaVersion: number;
  generatedAt: string;
  applicationVersion: string | null;
  capabilities: Record<string, unknown>;
  activeTest: Record<string, unknown> | null;
  fixtures: unknown[];
  measurements: Record<string, any>;
  mixer?: Record<string, any> | null;
  limitations: string[];
}

export function formatMetricValue(value: unknown, unit?: string, options?: { digits?: number; noValueText?: string }): string;
export function computeCorrelation(pairs: Array<[number, number]>): { value: number; samples: number } | null;
export function buildVoiceLabReport(input?: Record<string, any>): VoiceLabReport;
export function mountVoiceLab(options?: {
  root?: unknown;
  document?: any;
  liveSpeechPlayer?: any;
  getProductionDiagnostics?: () => Record<string, any> | null;
  productionDiagnostics?: () => Record<string, any> | null;
  diagnostics?: any;
  audioContext?: unknown;
  appVersion?: string | null;
}): Record<string, any> | null;
