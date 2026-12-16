// Type surface for client/web-stage-registry.js (plain JS browser module).

export function isSafeWebStageImagePath(src: unknown): boolean;
export function isSafeWebStageVideoPath(src: unknown): boolean;
export function isSafeWebStageAssetPath(src: unknown): boolean;
export function webStageAssetUrl(src: unknown): string | null;

export interface TrustedComponentInstance {
  element: any;
  videoEl?: any;
  autoplay?: boolean;
  pause?: () => void;
  resume?: (ctx?: { reducedMotion?: boolean; suspended?: boolean }) => void;
  unmount?: () => void;
}

export interface TrustedComponentDescriptor {
  kind: string;
  mount(doc: any, block: Record<string, any>, ctx?: { reducedMotion?: boolean; suspended?: boolean }): TrustedComponentInstance;
}

export const TRUSTED_COMPONENT_REGISTRY: Readonly<Record<string, TrustedComponentDescriptor>>;
export function listTrustedComponentKinds(): string[];
