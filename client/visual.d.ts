import type { VisualDocument } from '../server/visual.ts';

export function renderVisual(
  document: VisualDocument,
  options?: { reducedMotion?: boolean; step?: number },
): string;

export function mountVisual(
  container: unknown,
  document: VisualDocument,
  options?: { reducedMotion?: boolean; step?: number },
): unknown;
