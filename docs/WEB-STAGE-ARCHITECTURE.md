# StageMind Live Web Stage — Architecture & Trust Boundaries (Slice 1 / #45)

> Parent epic: **#44** (`Epic: Live Web Stage — modular HTML presentations with embedded SVG and 3D`)  
> Tracking slice: **#45** (`Web Stage 1/7: architecture, versioned page/block contract and compatibility spike`)

## 1. Goals & Non-Goals of Slice 1

Slice 1 establishes the **versioned page/block state contract**, **server-authoritative runtime**, **opt-in compatibility spike**, and **security trust boundaries** inside the existing Node/TypeScript StageMind server — with **zero disruption** to legacy decks, legacy productions, SVG visuals, Live Sketch, Pocket Remote, Director controls, audio/narration, or continuity.

**In scope (Slice 1):**
- Opt-in feature flag (`WEB_STAGE_ENABLED=1`, default **OFF**).
- Versioned `webStage` v1 declarative schema (`pages`, stable `block.id`s, typed `props`, semantic `layout` and `theme` roles).
- Four-dimensional ownership & concurrency fencing (`productionId`, `productionRevision`, `activationEpoch`, `sessionGeneration`) plus monotonic `webRevision`, ordered event `seq`, and idempotent `transactionId`.
- Atomic multi-operation transactions with full validation and rollback to the last-good snapshot on any refusal.
- Safe audience rendering inside the existing `/stage` shell using zero `innerHTML` and confined local raster image serving.
- Three-page prototype cartridge (`examples/web-stage/web-stage-demo/`) proving layout variety, local media, coexistence with legacy SVG visuals, STOP/blackout/Private precedence, and reconnect convergence.

**Explicitly deferred (Slices 2–7):**
- Expanded trusted component library, charts, overlays, and Awakening Minds cartridge templates (**#46**).
- Conversational AI page/block tools, pending preview drafts, Director approval/undo, and Direct mode (**#47**).
- Isolated custom HTML/CSS/JS blocks in opaque-origin sandboxed iframes (**#48** — disabled and forbidden in Slice 1).
- First-class inline embedding of canonical SVG canvas and Live Sketch inside Web Stage pages (**#49**).
- Pinned locally bundled Three.js and interactive multimedia components (**#50**).
- Integrated rehearsal, performance budgets, and release gate (**#51**).

---

## 2. Single-Authority Architecture & Data Flow

Web Stage does **not** introduce a second server, framework, or competing state authority. It composes directly beside `server/stage.ts` and `server/live-visual.ts`:

```mermaid
flowchart LR
  D["Director / Pocket Remote"] -->|"HTTP Commands /api/stage/command"| SR["server/stage.ts (StageState Reducer)"]
  D -->|"Director Web Stage /api/web-stage/*"| WSH["server/web-stage-http.ts"]
  PR["server/production-runtime.ts"] -->|"preflight & activate (epoch++)"| WSC["server/web-stage.ts (WebStageController)"]
  SR -->|"onChange -> syncFromStage()"| WSC
  WSH -->|"scene-bound navigate -> goto-scene"| SR
  WSH -->|"atomic transaction"| WSC
  WSC -->|"event: web-stage (AUDIENCE_VISIBLE)"| BUS["server/events.ts (SSE Bus)"]
  SR -->|"event: state"| BUS
  BUS -->|"GET /api/stage/events?role=stage"| AUD["/stage (client/stage.js + client/web-stage.js)"]
  AUD -->|"Gap/Reconnect Resync: GET /api/stage/web/state"| WSH
  AUD -->|"Confined Raster Assets: GET /api/stage/web/asset/*"| WSH
```

### Authority Rules
1. **`server/stage.ts` remains the supreme safety authority.** `STOP`, `blackout`, `blank`, `private`, `muted`, and conversational modes (`discuss`, `explore`, `break`, `paused`, `demo`, `eli`) live solely in `StageState`.
2. **Scene-bound navigation stays in lockstep.** Each Web Stage page may bind to a stable `sceneId` from the production's `scenes[]`.
   - Navigating via existing Director or Pocket Remote controls (`next`, `previous`, `welcome`, `goto-scene`) transitions `StageState` and triggers `webStage.syncFromStage()`, moving `activePageId` atomically.
   - Navigating via `POST /api/web-stage/navigate` for a scene-bound page drives `stage.apply({ type: 'goto-scene', sceneId })` first so slide index, narration cues, continuity, and Web Stage never drift.
3. **Production activation increments `activationEpoch`.** Switching productions or deactivating resets transaction history, loads the new cartridge's `webStage` (or deactivates Web Stage when switching to a legacy production or default deck), and broadcasts an authoritative `web-stage` event.

---

## 3. Versioned Schema & Fencing Contract (`server/web-stage.ts`)

### 3.1 Document Shape (`version: 1`)
- `version`: literal `1` (`WEB_STAGE_SCHEMA_VERSION`).
- `theme`: `{ preset, accent?, density? }` drawn from closed allowlists:
  - `preset`: `midnight-prism` | `editorial-ink` | `aurora-studio` | `high-contrast`
  - `accent`: `cyan` | `violet` | `amber` | `emerald` | `rose`
  - `density`: `comfortable` | `compact` | `spacious`
- `initialPageId`: must match a declared `page.id`.
- `pages`: 1..24 `WebStagePage` entries, each with:
  - Stable `id` (`/^[a-z0-9][a-z0-9._-]{0,63}$/`), never an array index.
  - Optional unique `sceneId` validated against `production.scenes`.
  - Plain-text `title`, optional `subtitle` and `eyebrow`.
  - Allowlisted `layout`: `hero-landing` | `split-feature` | `editorial-grid` | `focus-stage` | `stack`.
  - Optional per-page `theme` override.
  - 1..24 `blocks`, each with a document-unique stable `id`, allowlisted `kind`, optional `region` (`main` | `header` | `aside` | `footer`), and strictly validated `props`.

### 3.2 Slice 1 Safe Block Allowlist
| Kind | Purpose | Key Trust Rules |
| --- | --- | --- |
| `hero` | Landing display headline, badge, lead, highlight pills | Bounded plain text only; max 6 highlights |
| `heading` | Section/page title with optional eyebrow | Level 1..3; plain text |
| `text` | Narrative block with `normal`/`lead`/`muted` emphasis | Bounded plain text (<=1600 chars) |
| `bullets` | `list`, numbered `steps`, or 3-col `cards` | 1..10 items; plain text |
| `callout` | Highlighted notice (`info`/`accent`/`ok`/`warn`) | Bounded plain text |
| `metrics` | Key metric cards with provenance | Non-illustrative metrics MUST declare `source` (or set `illustrative: true`) |
| `media` | Local raster image with alt/caption/credit | Manifest-relative local raster only (`.png/.jpg/.jpeg/.webp/.gif/.avif`), declared in `production.media` |

### 3.3 Ownership, Revision & Event Fencing
Every authoritative mutation and event carries:
- **`scope` (`WebStageScope`)**:
  - `productionId` (hashed to 16-hex `productionKey` on audience wire payloads via `publicWebStageScope`, matching `publicLiveSketchScope` in `server/live-visual.ts`)
  - `productionRevision`
  - `activationEpoch`
  - `sessionGeneration`
- **`webRevision`**: monotonic integer incremented on every committed state change.
- **`seq`**: monotonic event sequence number incremented on every published SSE frame.
- **`transactionId`**: caller-supplied bounded idempotency key (`[A-Za-z0-9_.:-]{1,100}`).

### 3.4 Atomic Transactions (`applyTransaction`)
A `WebStageTransaction` executes 1..20 ops (`navigate`, `add-block`, `update-block`, `remove-block`, `reorder-block`, `set-theme`) against a deep copy of the active document and re-runs full `validateWebStageDocument()` before committing:
- Refused with `code: 'stopped'` if `STOP` is latched.
- Refused with `code: 'stale_scope'` if any of the 4 scope fields mismatches.
- Refused with `code: 'stale_revision'` if `baseRevision !== webRevision`.
- Refused with `code: 'duplicate_transaction'` if `transactionId` was already applied in this epoch.
- Refused with `code: 'validation_failed'` (or `unknown_page`/`unknown_block`) with **zero partial mutations**; `activeDoc` remains at `lastGoodDoc`.

### 3.5 Audience Client Convergence (`client/web-stage.js`)
`createWebStageClient()` enforces four wire-level protections on `event: web-stage`:
1. **Stale epoch or stale revision** -> ignored cleanly.
2. **Duplicate delivery or replayed `transactionId`** -> ignored idempotently.
3. **Sequence gap (`payload.seq > lastSeq + 1`)** -> client refuses to apply partial/skipped state and immediately fetches an authoritative snapshot from `GET /api/stage/web/state`.
4. **Reconnect / window focus** -> re-syncs from `GET /api/stage/web/state` so missed production switches or deactivations converge cleanly.

---

## 4. Trust Boundaries & Security Invariants

1. **No Arbitrary HTML, CSS, or JavaScript (Slice 1):**
   - Block kinds `html`, `raw-html`, `raw`, `script`, `iframe`, `custom`, `custom-code`, `embed`, `svg-raw` are rejected with `webstage.block_kind_forbidden`.
   - Forbidden keys (`html`, `rawHtml`, `innerHTML`, `script`, `js`, `css`, `style`, `on*`, `notes`, `briefing`, `directorNotes`) are rejected anywhere in the document tree with `webstage.forbidden_field`.
   - `client/web-stage.js` **never** writes `innerHTML`, `outerHTML`, or `insertAdjacentHTML`; every DOM node is constructed with `document.createElement` and `textContent`.
2. **Zero Leakage of Director Material:**
   - `WebStageDocument`, `WebStagePage`, `WebStageBlock`, and `WebStagePublicSnapshot` contain no notes, briefing, or director fields by type and schema validation.
   - `server/events.ts` classifies `'web-stage': true` in `AUDIENCE_VISIBLE` only because the payload is structurally audience-safe.
3. **Confined Local Media Assets:**
   - `media.props.src` rejects `http://`, `https://`, `data:`, `javascript:`, `file:`, leading `/`, `\`, `..`, query strings, fragments, and active formats like `.svg`/`.html`/`.js`.
   - Every referenced asset must be declared in `production.media` (so preflight confirms it exists on disk and `.stagemind` cartridge export/import packages and checksums it).
   - `GET /api/stage/web/asset/<path>` checks `webStage.isDeclaredMedia(path)`, `isSafeWebMediaPath(path)`, and `resolveProductionAsset(activeDir, path)`, serving with `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`, and `Content-Security-Policy: default-src 'none'; sandbox`.
4. **Safety Mode Precedence:**
   - `STOP` latches in `stage.ts`: `#web-stage` hides immediately (`display: none !important` + `hidden = true`), audio cuts, and all Web Stage navigation/transactions are refused until `clear-emergency`.
   - `Private` and `blackout` immediately blank `#web-stage` (and `Private` mutes audio).
   - `blank` hides `#web-stage`; conversational modes (`discuss`, `explore`, `break`, `paused`, `demo`, `eli`) dim `#web-stage` to `0.12` opacity behind `#mode-word`.
   - Existing SVG `#canvas` and Live Sketch (`body[data-canvas="true"]`) render cleanly above `#web-stage` with zero interference.
5. **Director Auth & Origin Gates:**
   - All `/api/web-stage/*` routes enforce `authorizeDirector` (loopback or constant-time `DIRECTOR_TOKEN`) and exact `Origin` matching on `POST`.

---

## 5. Migration, Coexistence & Rollback

### Enabling Opt-In Web Stage
```sh
WEB_STAGE_ENABLED=1 PRODUCTIONS_DIR=examples/web-stage npm run stage
```
Then activate `web-stage-demo` from the Director console (or `POST /api/production/activate` with `{"id":"web-stage-demo"}`) and open `http://127.0.0.1:3000/stage`.

### Coexistence Matrix
| `WEB_STAGE_ENABLED` | Active Production | Audience `/stage` Behavior |
| --- | --- | --- |
| `0` / unset (default) | Default deck or legacy (`showcase`/`workshop`) | Classic slide/SVG stage, zero `web-stage` SSE traffic |
| `0` / unset (default) | Cartridge with `webStage` (e.g. `web-stage-demo`) | Preflight still validates `webStage`; runtime falls back cleanly to its `scenes[]` & `visuals[]` on classic stage |
| `1` / `true` | Default deck or legacy (`showcase`/`workshop`) | Classic slide/SVG stage unchanged (`active: false`) |
| `1` / `true` | Cartridge with `webStage` | Opt-in `#web-stage` active; legacy SVG/Live Sketch overlay and all safety modes work seamlessly |

### Instant Fallback / Rollback
- **Per-show rollback:** Deactivate the Web Stage production or activate a legacy production — `activationEpoch` advances and `#web-stage` immediately unmounts back to the classic stage.
- **Process rollback:** Unset `WEB_STAGE_ENABLED` (or set `WEB_STAGE_ENABLED=0`) and restart — even cartridges containing `webStage` continue to present via their required `scenes[]` fallback.

---

## 6. Extension Points for Slices 2–7 (Review Notes)

Before moving to **#46–#51**, reviewers should verify these Slice 1 contract choices:
1. **Block ID uniqueness scope:** Currently `block.id` is enforced unique across the entire `WebStageDocument` (not only per page) so future conversational AI tools (#47) can address a block unambiguously by ID without page-ambiguity bugs.
2. **Inline SVG/Live Sketch ownership (#49):** Slice 1 keeps legacy `#canvas` as a top overlay over `#web-stage` (`z-index: 2` vs `z-index: 1`). Slice 5 (#49) can add an `svg-visual` / `live-sketch` block kind that mounts the canonical renderer inside a page region while maintaining single canvas ownership.
3. **Draft/approval pipeline (#47):** Slice 1's `applyTransaction` commits directly for Director-authenticated calls. Slice 3 (#47) will add a `pending` draft layer and `approve(expectedRevision)` mirroring `server/live-visual.ts` before exposing `web-stage` tools in `server/show-tools.ts`.
4. **Custom code isolation (#48):** `FORBIDDEN_BLOCK_KINDS` explicitly blocks `custom-code`/`iframe`/`html`/`script` in v1 until Slice 4 passes its opaque-origin iframe + CSP + adversarial browser security gate.

---

## 7. Slice 2 (#46) Architectural Decisions — Trusted Component Registry, Themes & Keyed Reconciliation

Slice 2 extends the Slice 1 contract additively (maintaining `version: 1` backwards compatibility so Slice 1 cartridges like `web-stage-demo` continue validating and rendering untouched).

### 7.1 Modular Trusted Component Registry (`server/web-stage-registry.ts` + `client/web-stage-registry.js`)
- **Closed 13-component vocabulary:** `hero`, `heading`, `text`, `rich-text`, `bullets`, `cards`, `grid`, `timeline`, `chart`, `callout`, `metrics`, `media` (local image + local muted video), and `overlay`.
- **Zero-`innerHTML` rendering:** Every HTML and SVG chart node is constructed strictly via `document.createElement` / `document.createElementNS` and `textContent` (enforced by static test across both `client/web-stage.js` and `client/web-stage-registry.js`).
- **Declarative rich prose (`rich-text`) without raw HTML:** Inline emphasis uses typed `runs` (`normal`, `strong`, `accent`, `muted`, `code`) and structured `quote` blocks with `attribution`, eliminating HTML sanitization drift.
- **Local declarative SVG charts (`chart`):** Supports `bar`, `line`, `donut`, and `comparison` charts backed either by inline `points` or by a validated cartridge dataset (`dataRef` -> `webStage.data`). Enforces the same provenance rule as StageMind's canonical SVG engine: non-illustrative charts must declare a non-empty `source`.

### 7.2 Semantic Theme Tokens, Brand Masthead & Cartridge Templates
- **Semantic token set (zero arbitrary CSS):**
  - `preset`: `midnight-prism` | `editorial-ink` | `aurora-studio` | `high-contrast` | `awakening-dusk` | `ivory-atelier` (dark & warm light-editorial palettes with WCAG projector contrast).
  - `accent`: `cyan` | `violet` | `amber` | `emerald` | `rose` | `gold`.
  - `surface`: `glass` | `elevated` | `solid` | `minimal`.
  - `typography`: `editorial` (serif display + sans UI) | `geometric` | `humanist`.
  - `density`: `comfortable` | `compact` | `spacious`.
  - `radius`: `sharp` | `soft` | `pill`.
  - `motion`: `smooth` | `crisp` | `none`.
- **Cartridge-level `brand`, `templates`, and `data`:** Cartridges declare a non-interactive website masthead (`brand`), reusable named page templates (`templates` carrying layout + theme tokens inherited by `page.template`), and validated local datasets (`data`), all verified at preflight and preserved across `.stagemind` cartridge export/import.
- **8 responsive projector layouts:** `hero-landing`, `split-feature`, `editorial-grid`, `showcase-bento`, `magazine-story`, `data-brief`, `focus-stage`, and `stack` tuned for both 1280×720 and 1920×1080 with zero overflow and zero block overlap.

### 7.3 Keyed Block Reconciliation & Bounded Cancellable Transitions (`client/web-stage.js`)
- `createWebStageRenderer(container, doc)` maintains a keyed map of mounted blocks (`blockId -> { signature, element, instance, descriptor }`).
- **On same-page updates:** Only blocks whose deterministic `wsBlockSignature(block)` changed are patched; newly added blocks mount with a bounded `<= 340ms` compositor transition; removed blocks call `instance.unmount()` before DOM removal; **unchanged blocks keep their exact DOM node reference (`===`) and internal state (including live `<video>` playback position)** even across sibling edits and block reorders.
- **Safety & reduced-motion cancellation:** `setSuspended(true)` runs synchronously on `STOP`, `blackout`, `blank`, or `Private`, clearing all transition timers, stripping `.ws-page-enter`/`.ws-block-enter`/`.ws-block-updated` classes, hiding `#web-stage` (including floating `.ws-overlay-layer` overlays), and calling `pause()` on every mounted video component. Under `prefers-reduced-motion: reduce`, `data-motion` forces `none` and local videos do not autoplay.

### 7.4 Confined Local Video & Archive Memory Bounds
- Local videos (`mediaType: 'video'`, `.mp4`/`.webm`) must be declared in `production.media`, are served from `/api/stage/web/asset/<path>` with HTTP byte-range (`206 Partial Content`), `X-Content-Type-Options: nosniff`, and `Content-Security-Policy: default-src 'none'; sandbox`, and are always mounted muted (`muted = true`, `playsInline = true`) to prevent surprise room audio.
- Archive extraction (`server/cartridge.ts`) uses `yauzl.fromBuffer` (fixing the Node 24 `fd-slicer` stall on >450 KiB compressed assets) with explicit test coverage verifying `maxArchiveBytes`, `maxFileBytes`, `maxUncompressedBytes`, and `maxCompressionRatio` memory boundaries.

### 7.5 Awakening Minds Reference Cartridge
- Committed at `examples/web-stage/awakening-minds/` with 4 pages (`Overview`, `Atlas`, `Insights`, `Studio`), custom offline local artwork, a 47 KiB muted looping WebM clip, fallback `scenes[]`, legacy SVG coexistence cue, and full `.stagemind` roundtrip verification:
  ```sh
  WEB_STAGE_ENABLED=1 PRODUCTIONS_DIR=examples/web-stage npm run stage
  ```

