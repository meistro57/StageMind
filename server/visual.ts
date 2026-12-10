// StageMind Phase 2 -- visual engine (issue #6, slice S6): schema + validation.
//
// The audience canvas is today blank: `stage.html`/`stage.js` render slides and
// `server/stage.ts` holds no visual state. This slice adds the FOUNDATION of the
// visual subsystem and nothing else: the versioned, declarative document schema
// that a visual scene must conform to, and the pure validator that turns
// untrusted input into either a typed VisualDocument or a precise named finding.
//
// Boundaries (Kepler's S6 spec, read at d5ab7f6):
//   - This is the SERVER side of the schema only. Rendering lives in
//     client/visual.js (deterministic, SVG/CSS-only), and wiring a visual
//     document into stage state (canvas:{documentId,step}, the set-document /
//     reveal-step / clear / return-to-plan ops) is a LATER slice (S7).
//   - NO route, NO network, NO clock, NO writes. Validation is a pure function
//     of its input, so every security claim is testable offline.
//   - The AI and a paired phone select from an allowlisted component set and
//     supply data this validator has already constrained. Arbitrary HTML/JS and
//     external executable code never reach the page, by construction: the
//     renderer emits a fixed SVG tag vocabulary and escapes every data value,
//     and this validator refuses anything that is not one of the known kinds.
//   - Every component carries provenance. A number is either backed by a
//     `source` reference or explicitly flagged `illustrative: true`; an
//     unverified number cannot be presented as measured fact.

/** Component kinds the canvas can show. S6 ships all seven; none may be added
 *  without a matching renderer and validation branch. */
export const VISUAL_COMPONENT_KINDS = [
  'bar',
  'line',
  'counter',
  'timeline',
  'progressive-text',
  'node-link',
  'image',
] as const;

export type VisualComponentKind = (typeof VISUAL_COMPONENT_KINDS)[number];

/** The one document schema version. Bumped only by a breaking, deliberate change. */
export const VISUAL_SCHEMA_VERSION = 1;

/** A stable, path-safe identifier used for cue ids and node/link keys. */
const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/** The fixed canvas width the renderer is told, in CSS px. Content is authored
 *  against this width so the SVG is deterministic at a given width. */
export const VISUAL_DEFAULT_WIDTH = 1280;

/** Data shared by every component. `source` is provenance; `units` is the
 *  measurement unit; `illustrative` is mandatory and cannot default. */
export interface VisualComponentBase {
  /** Stable cue id. Unique within a document; never an array index. */
  id: string;
  /** Where the numbers came from. Required unless illustrative is true. */
  source?: string;
  /** The measurement unit ("%", "ms", "people"), or undefined for unitless. */
  units?: string;
  /** Mandatory. true = a labelled illustration; false = asserted as real data,
   *  which then REQUIRES a `source`. There is no "maybe". */
  illustrative: boolean;
  /** Human label. Shown on the canvas and on the director console. */
  title: string;
}

export interface BarDatum {
  label: string;
  value: number;
}

export interface LineDatum {
  x: number;
  y: number;
  label?: string;
}

export interface CounterComponent extends VisualComponentBase {
  kind: 'counter';
  value: number;
  /** Optional target for a filled-vs-goal style display. */
  target?: number;
}

export interface TimelineEvent {
  label: string;
  /** A monotonic position on the timeline. Unit comes from the component. */
  at: number;
  note?: string;
}

export interface NodeLinkNode {
  id: string;
  label: string;
}

export interface NodeLinkLink {
  from: string;
  to: string;
}

export type VisualComponent =
  | (VisualComponentBase & { kind: 'bar'; data: BarDatum[] })
  | (VisualComponentBase & { kind: 'line'; data: LineDatum[] })
  | CounterComponent
  | (VisualComponentBase & { kind: 'timeline'; events: TimelineEvent[]; from?: number; to?: number })
  | (VisualComponentBase & { kind: 'progressive-text'; steps: string[] })
  | (VisualComponentBase & { kind: 'node-link'; nodes: NodeLinkNode[]; links: NodeLinkLink[] })
  | (VisualComponentBase & { kind: 'image'; src: string; alt?: string });

/** A versioned visual document: the declarative scene the canvas shows. */
export interface VisualDocument {
  version: typeof VISUAL_SCHEMA_VERSION;
  /** Stable document id. Unique within a production; used as the cue address. */
  id: string;
  /** The authored canvas width in px. Defaults to VISUAL_DEFAULT_WIDTH. */
  width: number;
  components: VisualComponent[];
}

export interface VisualFinding {
  code:
    | 'document.malformed'
    | 'document.invalid_version'
    | 'document.invalid_id'
    | 'document.invalid_width'
    | 'component.missing'
    | 'component.unknown_kind'
    | 'component.invalid'
    | 'component.missing_id'
    | 'component.duplicate_id'
    | 'component.missing_title'
    | 'component.invalid_illustrative'
    | 'component.missing_source'
    | 'component.invalid_data'
    | 'component.invalid_number'
    | 'component.invalid_path'
    | 'node-link.unknown_node';
  message: string;
}

export type VisualValidation =
  | { ok: true; document: VisualDocument }
  | { ok: false; findings: VisualFinding[] };

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/** A resource path (image src) must be relative, traversal-free, and free of
 *  URL schemes and backslashes. The resolved-path confinement happens at the
 *  serving layer; here we refuse anything that could smuggle a scheme or climb. */
function isSafeResourcePath(p: string): boolean {
  if (typeof p !== 'string' || p.length === 0) return false;
  if (p.includes('\0') || p.includes('\\')) return false;
  if (p.startsWith('/') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(p)) return false;
  return !p.split('/').some((seg) => seg === '..');
}

function stringField(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (s.length === 0) return null;
  return s.slice(0, max);
}

/** Validate common fields shared by every component. */
function validateBase(
  raw: Record<string, unknown>,
  findings: VisualFinding[],
  path: string,
): VisualComponentBase | null {
  const id = stringField(raw.id, 64);
  if (!id || !ID_PATTERN.test(id)) {
    findings.push({ code: 'component.missing_id', message: `${path} needs a stable "id" matching ${ID_PATTERN.source}` });
    return null;
  }
  const title = stringField(raw.title, 160);
  if (!title) {
    findings.push({ code: 'component.missing_title', message: `${path} "${id}" needs a non-empty "title"` });
    return null;
  }
  const illustrative = raw.illustrative;
  if (typeof illustrative !== 'boolean') {
    findings.push({ code: 'component.invalid_illustrative', message: `${path} "${id}" must declare "illustrative" as true or false` });
    return null;
  }
  const source = stringField(raw.source, 200);
  if (!illustrative && !source) {
    findings.push({
      code: 'component.missing_source',
      message: `${path} "${id}" is illustrative:false but has no "source" -- an unverified number cannot be presented as measured`,
    });
    return null;
  }
  const units = stringField(raw.units, 24);
  const base: VisualComponentBase = { id, title, illustrative };
  if (source) base.source = source;
  if (units) base.units = units;
  return base;
}

function validateDataPoints(
  raw: unknown,
  findings: VisualFinding[],
  path: string,
  makePoint: (entry: Record<string, unknown>, index: number) => BarDatum | null,
): BarDatum[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    findings.push({ code: 'component.invalid_data', message: `${path} needs a non-empty "data" array` });
    return [];
  }
  const out: BarDatum[] = [];
  raw.forEach((entry, i) => {
    if (!isPlainObject(entry)) {
      findings.push({ code: 'component.invalid_data', message: `${path} data[${i}] is not an object` });
      return;
    }
    const point = makePoint(entry, i);
    if (point) out.push(point);
  });
  return out;
}

/** Validate an untrusted payload into a typed, safe VisualDocument. Pure. */
export function validateVisual(payload: unknown): VisualValidation {
  const findings: VisualFinding[] = [];

  if (!isPlainObject(payload)) {
    return { ok: false, findings: [{ code: 'document.malformed', message: 'a visual document must be a JSON object' }] };
  }

  // -- version ------------------------------------------------------------
  if (payload.version !== VISUAL_SCHEMA_VERSION) {
    findings.push({
      code: 'document.invalid_version',
      message: `unsupported "version" (expected ${VISUAL_SCHEMA_VERSION}); an unknown schema must not be guessed at`,
    });
  }

  // -- id -----------------------------------------------------------------
  const docId = stringField(payload.id, 64);
  if (!docId || !ID_PATTERN.test(docId)) {
    findings.push({ code: 'document.invalid_id', message: `a visual document needs a stable "id" matching ${ID_PATTERN.source}` });
  }

  // -- width ---------------------------------------------------------------
  const width: unknown = payload.width === undefined ? VISUAL_DEFAULT_WIDTH : payload.width;
  if (typeof width !== 'number' || !Number.isInteger(width) || width < 1 || width > 8192) {
    findings.push({ code: 'document.invalid_width', message: '"width" must be an integer between 1 and 8192' });
  }
  const safeWidth: number = typeof width === 'number' ? width : VISUAL_DEFAULT_WIDTH;

  // -- components ----------------------------------------------------------
  let components: VisualComponent[] = [];
  if (!Array.isArray(payload.components) || payload.components.length === 0) {
    findings.push({ code: 'component.missing', message: 'a visual document needs a non-empty "components" array' });
  } else {
    const seenIds = new Set<string>();
    payload.components.forEach((entry, index) => {
      const path = `components[${index}]`;
      if (!isPlainObject(entry)) {
        findings.push({ code: 'component.invalid', message: `${path} is not an object` });
        return;
      }
      const raw = entry as Record<string, unknown>;
      if (typeof raw.kind !== 'string' || !(VISUAL_COMPONENT_KINDS as readonly string[]).includes(raw.kind)) {
        findings.push({ code: 'component.unknown_kind', message: `${path} has unknown "kind"` });
        return;
      }
      const base = validateBase(raw, findings, path);
      if (!base) return;

      if (seenIds.has(base.id)) {
        findings.push({ code: 'component.duplicate_id', message: `"${base.id}" is declared more than once` });
        return;
      }
      seenIds.add(base.id);

      let built: VisualComponent | null = null;
      switch (raw.kind) {
        case 'bar': {
          const data = validateDataPoints(raw.data, findings, `${path} "${base.id}"`, (e, i) => {
            const label = stringField(e.label, 120);
            if (!label) { findings.push({ code: 'component.invalid_data', message: `${path} "${base.id}" data[${i}] needs a label` }); return null; }
            if (!isFiniteNumber(e.value)) { findings.push({ code: 'component.invalid_number', message: `${path} "${base.id}" data[${i}] value must be a finite number` }); return null; }
            return { label, value: e.value };
          });
          built = { ...base, kind: 'bar', data };
          break;
        }
        case 'line': {
          const dataRaw = raw.data;
          if (!Array.isArray(dataRaw) || dataRaw.length < 2) {
            findings.push({ code: 'component.invalid_data', message: `${path} "${base.id}" needs a "data" array with at least two points` });
            break;
          }
          const lineData: LineDatum[] = [];
          dataRaw.forEach((e, i) => {
            if (!isPlainObject(e)) return;
            if (!isFiniteNumber(e.x) || !isFiniteNumber(e.y)) { findings.push({ code: 'component.invalid_number', message: `${path} "${base.id}" data[${i}] x/y must be finite numbers` }); return; }
            const d: LineDatum = { x: e.x as number, y: e.y as number };
            const label = stringField(e.label, 120);
            if (label) d.label = label;
            lineData.push(d);
          });
          built = { ...base, kind: 'line', data: lineData };
          break;
        }
        case 'counter': {
          if (!isFiniteNumber(raw.value)) {
            findings.push({ code: 'component.invalid_number', message: `${path} "${base.id}" "value" must be a finite number` });
            break;
          }
          const c: CounterComponent = { ...base, kind: 'counter', value: raw.value as number };
          if (raw.target !== undefined) {
            if (!isFiniteNumber(raw.target)) { findings.push({ code: 'component.invalid_number', message: `${path} "${base.id}" "target" must be a finite number` }); break; }
            c.target = raw.target as number;
          }
          built = c;
          break;
        }
        case 'timeline': {
          const eventsRaw = raw.events;
          if (!Array.isArray(eventsRaw) || eventsRaw.length === 0) {
            findings.push({ code: 'component.invalid_data', message: `${path} "${base.id}" needs a non-empty "events" array` });
            break;
          }
          const events: TimelineEvent[] = [];
          eventsRaw.forEach((e, i) => {
            if (!isPlainObject(e)) { findings.push({ code: 'component.invalid_data', message: `${path} "${base.id}" events[${i}] is not an object` }); return; }
            const label = stringField(e.label, 120);
            if (!label) { findings.push({ code: 'component.invalid_data', message: `${path} "${base.id}" events[${i}] needs a label` }); return; }
            if (!isFiniteNumber(e.at)) { findings.push({ code: 'component.invalid_number', message: `${path} "${base.id}" events[${i}] "at" must be a finite number` }); return; }
            const ev: TimelineEvent = { label, at: e.at as number };
            const note = stringField(e.note, 240);
            if (note) ev.note = note;
            events.push(ev);
          });
          const tl: VisualComponent = { ...base, kind: 'timeline', events };
          if (isFiniteNumber(raw.from)) (tl as unknown as Record<string, unknown>).from = raw.from;
          if (isFiniteNumber(raw.to)) (tl as unknown as Record<string, unknown>).to = raw.to;
          built = tl;
          break;
        }
        case 'progressive-text': {
          const stepsRaw = raw.steps;
          if (!Array.isArray(stepsRaw) || stepsRaw.length === 0) {
            findings.push({ code: 'component.invalid_data', message: `${path} "${base.id}" needs a non-empty "steps" array` });
            break;
          }
          const steps: string[] = [];
          for (const s of stepsRaw) {
            const t = stringField(s, 400);
            if (t) steps.push(t);
          }
          if (steps.length === 0) {
            findings.push({ code: 'component.invalid_data', message: `${path} "${base.id}" "steps" has no usable text` });
            break;
          }
          built = { ...base, kind: 'progressive-text', steps };
          break;
        }
        case 'node-link': {
          const nodesRaw = raw.nodes;
          const linksRaw = raw.links;
          if (!Array.isArray(nodesRaw) || nodesRaw.length === 0) {
            findings.push({ code: 'component.invalid_data', message: `${path} "${base.id}" needs a non-empty "nodes" array` });
            break;
          }
          const nodes: NodeLinkNode[] = [];
          const nodeIds = new Set<string>();
          nodesRaw.forEach((n, i) => {
            if (!isPlainObject(n)) return;
            const nid = stringField(n.id, 64);
            const label = stringField(n.label, 120);
            if (!nid || !label) { findings.push({ code: 'component.invalid_data', message: `${path} "${base.id}" nodes[${i}] needs id and label` }); return; }
            nodeIds.add(nid);
            nodes.push({ id: nid, label });
          });
          const links: NodeLinkLink[] = [];
          if (Array.isArray(linksRaw)) {
            linksRaw.forEach((l, i) => {
              if (!isPlainObject(l)) return;
              const from = stringField(l.from, 64);
              const to = stringField(l.to, 64);
              if (!from || !to) { findings.push({ code: 'component.invalid_data', message: `${path} "${base.id}" links[${i}] needs from and to` }); return; }
              if (!nodeIds.has(from) || !nodeIds.has(to)) {
                findings.push({ code: 'node-link.unknown_node', message: `${path} "${base.id}" link ${from}->${to} names a node that is not declared` });
                return;
              }
              links.push({ from, to });
            });
          }
          built = { ...base, kind: 'node-link', nodes, links };
          break;
        }
        case 'image': {
          const src = stringField(raw.src, 400);
          if (!src || !isSafeResourcePath(src)) {
            findings.push({ code: 'component.invalid_path', message: `${path} "${base.id}" "src" must be a safe relative resource path` });
            break;
          }
          const img: VisualComponent = { ...base, kind: 'image', src };
          const alt = stringField(raw.alt, 240);
          if (alt) (img as unknown as Record<string, unknown>).alt = alt;
          built = img;
          break;
        }
      }
      if (built) components.push(built);
    });
  }

  if (findings.length > 0) {
    return { ok: false, findings };
  }

  return {
    ok: true,
    document: {
      version: VISUAL_SCHEMA_VERSION,
      id: docId as string,
      width: safeWidth,
      components,
    },
  };
}
