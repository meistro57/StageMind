export const CORRECTION_REPORT_SCHEMA_VERSION: number;
export const CORRECTION_REPORT_TYPE: string;
export const CORRECTION_ENGINE_NAME: string;
export const MAX_CORRECTION_CANDIDATES: number;
export const MAX_CORRECTION_ITERATIONS: number;
export const MAX_CORRECTION_OPS: number;
export const CORRECTION_LIMITATIONS: string[];

export function documentElementIds(document: unknown): string[];
export function generateCorrectionCandidates(input: Record<string, any>): Record<string, any>;
export function evaluateCorrectionCandidate(input: Record<string, any>): Record<string, any>;
export function rankCorrectionCandidates(candidates: any[]): any[];
export function runCorrectionProposalEngine(options: Record<string, any>): Promise<Record<string, any>>;
