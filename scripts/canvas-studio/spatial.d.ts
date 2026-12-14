export const SPATIAL_REPORT_SCHEMA_VERSION: number;
export const SPATIAL_REPORT_TYPE: string;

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
  options?: Record<string, unknown>,
): Record<string, unknown>;
