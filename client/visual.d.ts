import type { VisualDocument } from '../server/visual.ts';

export interface RenderVisualOptions {
  reducedMotion?: boolean;
  step?: number;
  omitDuplicateTitle?: string;
}

export function renderVisual(
  document: VisualDocument,
  options?: RenderVisualOptions,
): string;

export function mountVisual(
  container: unknown,
  document: VisualDocument,
  options?: RenderVisualOptions,
): unknown;
