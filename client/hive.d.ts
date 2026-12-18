export interface HivePreferences {
  intensity: number;
  static: boolean;
  contrast: 'standard' | 'projector';
}

export interface HiveResolvedConfig extends HivePreferences {
  reducedMotion: boolean;
}

export interface HiveBackgroundStats {
  running: boolean;
  started: boolean;
  active: boolean;
  static: boolean;
  intensity: number;
  contrast: 'standard' | 'projector';
  frames: number;
  lit: number;
  bees: number;
  cols: number;
  rows: number;
  width: number;
  height: number;
  dpr: number;
}

export interface HiveBackgroundController {
  start(): void;
  stop(): void;
  destroy(): void;
  redraw(): void;
  setConfig(next?: Partial<HivePreferences>): void;
  setActive(next: boolean): void;
  resize(): void;
  stats(): HiveBackgroundStats;
}

export interface HiveBackgroundOptions {
  window?: unknown;
  interactive?: boolean;
  intensity?: number;
  static?: boolean;
  contrast?: 'standard' | 'projector';
  seed?: number;
  onStats?: (stats: HiveBackgroundStats) => void;
}

export interface HiveAttachHandle {
  controller: HiveBackgroundController;
  getConfig(): HiveResolvedConfig;
  getPreferences(): HivePreferences;
  setPreferences(partial?: Partial<HivePreferences>): HivePreferences;
  setActive(next: boolean): void;
  redraw(): void;
  refresh(): HiveResolvedConfig;
  destroy(): void;
}

export const HIVE_PALETTE: Readonly<Record<string, string>>;
export const HIVE_STORAGE_KEY: string;
export const HIVE_DEFAULTS: Readonly<HivePreferences>;

export function normaliseHivePreferences(raw: unknown): HivePreferences;
export function loadHivePreferences(storage?: unknown): HivePreferences;
export function saveHivePreferences(preferences: unknown, storage?: unknown, eventTarget?: unknown): HivePreferences;
export function resolveHiveConfig(options?: {
  preferences?: Partial<HivePreferences>;
  reducedMotion?: boolean;
  search?: string;
}): HiveResolvedConfig;
export function applyHivePreferences(documentLike: unknown, preferences: HivePreferences): void;
export function createHiveBackground(canvas: unknown, options?: HiveBackgroundOptions): HiveBackgroundController | null;
export function attachHiveBackground(options?: Record<string, unknown>): HiveAttachHandle | null;
