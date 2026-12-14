export const SPATIAL_REPORT_SCHEMA_VERSION: number;
export const SPATIAL_REPORT_TYPE: string;
export const SPATIAL_TIMELINE_SCHEMA_VERSION: number;
export const SPATIAL_TIMELINE_TYPE: string;
export const SPATIAL_QUALITY_REPORT_SCHEMA_VERSION: number;
export const SPATIAL_QUALITY_REPORT_TYPE: string;

export function waitForSpatialReady(view?: unknown): Promise<{
  fontsReady: boolean;
  fontsStatus: string;
  animationFrames: number;
  settled: boolean;
  measuredAfterFonts: boolean;
}>;

export function measureSpatialScene(
  svg: unknown,
  visualDocument: unknown,
  options?: Record<string, any>,
): Record<string, any>;

export function measureSpatialTimeline(
  svg: unknown,
  visualDocument: unknown,
  options?: Record<string, any>,
): Promise<Record<string, any>>;

export function hitTestSpatialPoint(
  report: Record<string, any>,
  point: { x: number; y: number },
  options?: Record<string, any>,
): Record<string, any>;

export function analyzeFreeSpace(
  report: Record<string, any>,
  options?: Record<string, any>,
): Record<string, any>;

export function evaluateSpatialExpectations(
  timelineReport: Record<string, any>,
  expectations: unknown[],
  options?: Record<string, any>,
): Record<string, any>;

export function buildVisualQualityReport(
  spatialReport: Record<string, any>,
  options?: Record<string, any>,
): Record<string, any>;
