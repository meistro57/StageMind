// PHASE 2 DESIGN ONLY — not wired into the live session yet.
//
// StageMind may ask the StageMind backend exactly one read-only question:
// what is on deck right now. It must never dispatch agents, read private
// memory collections, or reach the network beyond the local bridge.
//
// The tool is allowlisted by name: any other tool name is rejected before any
// I/O happens. Arguments are validated against a closed schema, so a slide
// number cannot be used as a path or a prompt injection channel.

export interface DeckState {
  deckTitle: string;
  slideIndex: number;
  slideCount: number;
  slideTitle: string;
  speakerNote: string;
}

export interface ToolResult {
  ok: boolean;
  result: unknown;
}

/** The only tool StageMind's backend may ever call. */
export const ALLOWED_TOOL_NAMES = ['read_deck_state'] as const;
export type AllowedToolName = (typeof ALLOWED_TOOL_NAMES)[number];

export const readDeckStateDefinition = {
  type: 'function' as const,
  name: 'read_deck_state',
  strict: true,
  description:
    'Read the current StageMind presentation position and the slide that is on screen. Read-only; cannot change slides, dispatch agents, or access private memory.',
  parameters: {
    type: 'object',
    properties: {
      include: {
        type: 'string',
        enum: ['position', 'position_and_note'],
        description: 'How much of the current slide to return.',
      },
    },
    required: ['include'],
    additionalProperties: false,
  },
};

export class ToolNotAllowedError extends Error {}

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

export interface ToolHostOptions {
  /** Local bridge base URL; defaults to loopback only. */
  baseUrl?: string;
  fetchImpl?: Fetcher;
  /** Hard ceiling so a hung bridge cannot stall the voice session. */
  timeoutMs?: number;
}

const LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//;

export async function executeTool(
  name: string,
  rawArguments: string,
  options: ToolHostOptions = {},
): Promise<ToolResult> {
  if (!(ALLOWED_TOOL_NAMES as readonly string[]).includes(name))
    throw new ToolNotAllowedError(`Tool ${name} is not allowlisted.`);

  let args: unknown;
  try {
    args = rawArguments ? JSON.parse(rawArguments) : {};
  } catch {
    return { ok: false, result: { error: 'Arguments were not valid JSON.' } };
  }
  if (args === null || typeof args !== 'object' || Array.isArray(args))
    return { ok: false, result: { error: 'Arguments must be an object.' } };

  const include = (args as Record<string, unknown>).include;
  if (include !== 'position' && include !== 'position_and_note')
    return { ok: false, result: { error: 'Unsupported include value.' } };

  const baseUrl = options.baseUrl ?? 'http://127.0.0.1:8765/';
  if (!LOOPBACK.test(baseUrl))
    return { ok: false, result: { error: 'Deck source must be loopback.' } };

  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 2500;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const url = new URL('v1/stagemind/deck/state', baseUrl).toString();
    const response = await fetchImpl(url, {
      signal: controller.signal,
      headers: { accept: 'application/json' },
    });
    if (!response.ok)
      return { ok: false, result: { error: `Deck source returned ${response.status}.` } };

    const body = (await response.json()) as Partial<DeckState>;
    const deck: DeckState = {
      deckTitle: String(body.deckTitle ?? 'Untitled deck'),
      slideIndex: Number.isInteger(body.slideIndex) ? Number(body.slideIndex) : 0,
      slideCount: Number.isInteger(body.slideCount) ? Number(body.slideCount) : 0,
      slideTitle: String(body.slideTitle ?? ''),
      speakerNote: include === 'position_and_note' ? String(body.speakerNote ?? '') : '',
    };
    return { ok: true, result: deck };
  } catch {
    return { ok: false, result: { error: 'Deck source did not answer.' } };
  } finally {
    clearTimeout(timer);
  }
}
