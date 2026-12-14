export const VISUAL_INTENT_SCHEMA_VERSION: number;
export const VISUAL_INTENT_TYPE: string;
export const VISUAL_INTENT_EVALUATION_SCHEMA_VERSION: number;
export const VISUAL_INTENT_EVALUATION_TYPE: string;

export function visualIntentFingerprint(contract: unknown): string;
export function validateVisualIntent(input: unknown): Record<string, any>;
export function freezeVisualIntent(input: unknown): Record<string, any>;
export function evaluateVisualIntent(input: Record<string, any>): Record<string, any>;
export function evaluateIntentModifications(input: Record<string, any>): Record<string, any>;
