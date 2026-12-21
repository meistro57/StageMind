# StageMind Live Web Stage — Architecture & Trust Boundaries (Slices 1–7 / #45–#51)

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

---

## 8. Slice 3 (#47) Conversational AI Authoring Contract & Operator Guide

Slice 3 wires the Web Stage into StageMind's existing governed AI show-tool architecture (`server/show-tools.ts`), continuity rehydration (`server/context-builder.ts` + `server/continuity.ts`), and Director authorization model — preserving Preview-by-default governance, exact-revision approval, bounded undo, session-generation fencing, and zero widening of the trusted component boundary.

### 8.1 Bounded Typed Show Tools (`server/show-tools.ts`)

All AI access runs through the authoritative `ShowToolRegistry` (requiring Director AI opt-in via `POST /api/show/ai` and an active session-scoped grant):

| Tool | Read/Write | Purpose & Key Arguments | Governance / Fencing |
| --- | --- | --- | --- |
| `read_web_stage` | Read-only (`READ_ONLY_SHOW_TOOLS`) | Reads current Web Stage `approvedRevision`, `pendingRevision`, `hasPending`, `directMode`, `workingDraftInspectionEnabled`, `scope`, `activePageId`, `pages` summary, active page `blocks` (IDs, kinds, regions, props), `theme`, `brand`, `templates`, `dataKeys`, `availableComponents`, `availableLayouts`, and `themeTokens`. Optional `target` (`'approved'` \| `'pending'`, default `'approved'`) and optional `pageId`. | Reading `target: 'pending'` requires explicit Director opt-in (`workingDraftInspection: true`); otherwise fails closed with `draft.unauthorized`. Also rejects stale `expectedRevision` with `inspection.stale`. |
| `web_stage_patch` | Write (Director AI opt-in) | Applies an atomic transaction (`baseRevision`, `transactionId`, `ops[]`, optional `reason`) of 1..20 typed ops: `add-page`, `update-page`, `remove-page`, `reorder-page`, `set-layout`, `navigate`, `add-block`, `update-block`, `remove-block`, `reorder-block`, `set-theme`. | Enforces `STOP` (`safety.stop`), scope/epoch/generation fencing (`generation.stale` / `scope.stale`), replay rejection (`request.replayed`), exact `baseRevision` (`webstage.stale_revision`), full document & registry validation (`webstage.validation_failed`, including provenance checks on charts/metrics and forbidden HTML/script/notes rejection), and zero partial mutations on failure. |
| `request_show_action` | Write (Director AI opt-in) | Extended with three Web Stage actions: `web-stage-navigate` (`pageId`), `web-stage-undo`, and `web-stage-pending-undo` (alongside existing slide/cue/live-canvas actions). | `web-stage-navigate` syncs `StageState` via `goto-scene` when the target page is scene-bound so slides, narration, and Web Stage stay in lockstep. STOP, Private, mute, and blackout remain non-AI actions. |

### 8.2 Private Pending Drafts, Exact-Revision Approval, Direct Mode & Bounded Undo

- **Preview mode (default, `direct: false`):**
  - `web_stage_patch` writes exclusively to a private server-held `pendingDoc` / `pendingRevision` / `pendingActivePageId`.
  - The audience `/stage` view and `GET /api/stage/web/state` **never** see pending drafts, pending revisions, or pending page switches.
  - Consecutive `web_stage_patch` calls while a pending draft exists chain against `pendingRevision` (using `baseRevision === pendingRevision`) so multi-turn drafting composes cleanly before approval.
  - Each pending edit records a bounded snapshot in `pendingHistory` (max 20 entries) so `pending-undo` can revert draft steps without touching the live audience stage.
- **Exact-revision approval (`POST /api/web-stage/approve`):**
  - Director supplies `{ expectedRevision }`. If `expectedRevision !== pendingRevision`, approval is refused (`409 stale_revision`) so the Director can never accidentally publish a draft that changed mid-review.
  - On match, the previous approved snapshot is pushed onto bounded `approvedHistory` (max 20 entries), `pendingDoc` promotes atomically to `activeDoc`, `webRevision` advances to `pendingRevision`, pending state clears, and a single ordered `event: web-stage` SSE frame broadcasts to `/stage`.
  - If the approved active page is scene-bound, the server synchronizes `StageState` via `goto-scene` in the same step.
- **Direct mode (explicit Director opt-in, `POST /api/web-stage/direct` with `{ enabled: true }`):**
  - When enabled, `web_stage_patch` validates and commits atomically to the live `activeDoc`, records the previous snapshot in `approvedHistory`, and publishes immediately to `/stage` with keyed reconciliation preserving unchanged sibling DOM nodes.
  - If an unapproved pending draft is already open when switching to Direct mode, `web_stage_patch` remains guarded (approve or reject the pending draft first, or stay in Preview).
- **Rejection & Undo:**
  - `POST /api/web-stage/reject` discards the private pending draft and its pending undo stack without modifying the audience stage.
  - `POST /api/web-stage/undo` (and `request_show_action` `web-stage-undo`) pops the most recent snapshot from `approvedHistory`, increments `webRevision` monotonically (never rewinds revisions), and broadcasts the restored document cleanly.
  - `POST /api/web-stage/pending-undo` (and `request_show_action` `web-stage-pending-undo`) reverts the latest step in the private pending draft.
- **Pocket Remote & Audience Boundary:**
  - All `/api/web-stage/*` governance endpoints enforce `authorizeDirector` (loopback or constant-time `DIRECTOR_TOKEN`) plus exact `Origin` matching on `POST`.
  - Non-loopback paired Pocket Remote sessions (`sm_remote` cookie) are refused with `401` on all `/api/web-stage/*` routes; the Pocket Remote cannot approve drafts, toggle Direct mode, or mutate Web Stage content.

### 8.3 Continuity & Session Rollover Semantics

- `webStage.setSessionGeneration(n)` advances `scope.sessionGeneration` while preserving the approved `activeDoc`, `activePageId`, and `webRevision` within the same production epoch.
- Any in-flight or stale tool call bound to the old session generation is immediately refused (`generation.stale`).
- `server/context-builder.ts` includes `webStage.briefing()` in the local rehydration briefing for a new provider session:
  - Contains **only** the current approved Web Stage summary (active page ID/title, page list, approved revision, and current theme tokens).
  - **Never** includes private pending drafts, director notes, or historical mutation/tool-call logs.
  - Explicitly instructs the resumed model to call `read_web_stage` for full block IDs/revision and **never** replay historical edits.

### 8.4 Operator Instructions (Offline Walkthrough)

1. **Start StageMind with Web Stage enabled:**
   ```sh
   WEB_STAGE_ENABLED=1 PRODUCTIONS_DIR=examples/web-stage npm run stage
   ```
2. **Activate the Awakening Minds cartridge** (loopback Director):
   ```sh
   curl -s -X POST http://127.0.0.1:3000/api/production/activate \
     -H 'Content-Type: application/json' \
     -H 'Origin: http://127.0.0.1:3000' \
     -d '{"id":"awakening-minds"}'
   ```
   Open `http://127.0.0.1:3000/stage` in the audience browser and `http://127.0.0.1:3000/director` in the Director console.
3. **Enable AI show control and mint a session grant** (`POST /api/show/ai` with `{"enabled":true}`), keeping Preview mode (`direct: false`) by default.
4. **Inspect or toggle governance controls** (all Director-authenticated with exact `Origin`):
   - Inspect authoritative state + pending draft: `GET /api/web-stage/state`
   - Allow/disallow AI inspection of private pending drafts: `POST /api/web-stage/working-draft-inspection` with `{"enabled":true|false}`
   - Approve exact pending revision: `POST /api/web-stage/approve` with `{"expectedRevision":<n>}`
   - Discard pending draft: `POST /api/web-stage/reject` with `{}`
   - Toggle Direct mode (optional): `POST /api/web-stage/direct` with `{"enabled":true|false}`
   - Undo approved or pending edit: `POST /api/web-stage/undo` or `POST /api/web-stage/pending-undo`
5. **Emergency safety:** Press **STOP** (`{"type":"stop"}`) at any time — `#web-stage` hides immediately, audio cuts, and all AI/Director Web Stage mutations are refused until explicit `clear-emergency`.
6. **Run the automated offline Slice 3 Chromium proof:**
   ```sh
   PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/web-stage-slice3-browser-check.ts
   ```
   This drives the full 9-step conversational authoring sequence offline against a real loopback StageMind server and writes screenshots + tool-call/revision evidence under `.stagemind/web-stage-slice3/`.

---

## 9. Slice 4 (#48) Isolated Custom-Code Runtime, Trust Boundaries & Residual Risk

Slice 4 introduces **optional, default-disabled** `custom-code` blocks inside Web Stage (`WEB_STAGE_CUSTOM_CODE_ENABLED=1`, default **OFF**) behind defense-in-depth process, origin, CSP, bridge, watchdog, and Director SHA-256 code-review boundaries.

### 9.1 Opt-In Policy & Director Code Review Governance

- **Disabled by default (fail-closed everywhere):**
  - `WEB_STAGE_CUSTOM_CODE_ENABLED` defaults to `false` and requires `WEB_STAGE_ENABLED=1` as well (`server/config.ts`).
  - When disabled, `custom-code` is rejected by schema validation (`webstage.block_kind_forbidden`), cartridge preflight, runtime activation, AI show tools, and client rendering (zero `<iframe>` elements created).
  - Permanently forbidden kinds (`html`, `raw-html`, `raw`, `script`, `iframe`, `custom`, `embed`, `svg-raw`) remain rejected even when `WEB_STAGE_CUSTOM_CODE_ENABLED=1`.
- **Direct mode NEVER publishes arbitrary code:**
  - Even when Director has enabled `direct: true` for fast declarative edits, any `web_stage_patch` that adds or modifies a `custom-code` block is refused with `custom_code_direct_forbidden`.
  - Editing unrelated declarative sibling blocks on a page that already holds a previously approved `custom-code` block still works in Direct mode without remounting the sandboxed iframe.
- **Director code review + exact-revision SHA-256 approval:**
  - `custom-code` edits must be drafted in Preview (`direct: false`), staying Director-private in `pendingDoc`.
  - `GET /api/web-stage/state` returns `customCodeReview[]` with full `html`, `css`, `js`, `libraries`, byte counts, and a canonical SHA-256 `digest` (`computeCustomCodeDigest`) for every added or modified `custom-code` block.
  - `POST /api/web-stage/approve` (and Director `/api/web-stage/transaction`) refuses any unreviewed custom code with `409 custom_code_review_required` unless the Director explicitly supplies `approveCustomCode: true` AND exact matching `customCodeDigests: { [blockId]: sha256 }` alongside the exact `revision`. Any 1-byte change invalidates the digest.
  - Non-loopback paired Pocket Remote sessions (`sm_remote`) continue receiving `401` on all `/api/web-stage/*` governance endpoints.
- **Zero server-side code execution:** The Node server never runs `eval`, `new Function`, `vm`, shell commands, or filesystem writes for custom-code payloads; it only validates bounded strings, computes SHA-256 digests, and serves snapshots.

### 9.2 Opaque-Origin Sandbox, Restrictive CSP, Vetted Libraries & Message Bridge (`client/web-stage-sandbox.js`)

- **Opaque-origin sandboxed iframe (`sandbox="allow-scripts"` ONLY):**
  - Never grants `allow-same-origin`, `allow-forms`, `allow-popups`, `allow-top-navigation`, `allow-modals`, `allow-downloads`, `allow-pointer-lock`, or `allow-presentation`.
  - Sets `referrerpolicy="no-referrer"`, `credentialless`, and restrictive `allow="..."` Permissions Policy denying `microphone`, `camera`, `geolocation`, `display-capture`, `autoplay`, `fullscreen`, `clipboard-*`, `usb`, `serial`, `hid`, `bluetooth`, `midi`, `payment`, `publickey-credentials-get`, `screen-wake-lock`, and `xr-spatial-tracking`.
- **Per-mount nonce CSP & network deny by default:**
  ```
  default-src 'none'; script-src 'nonce-<random>'; style-src 'unsafe-inline';
  img-src 'none'; font-src 'none'; connect-src 'none'; media-src 'none';
  object-src 'none'; child-src 'none'; frame-src 'none'; worker-src 'none';
  manifest-src 'none'; form-action 'none'; base-uri 'none'
  ```
  - Blocks `eval()`, `new Function()`, external scripts, inline `onerror`/`onload` handlers, `fetch()`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `navigator.sendBeacon()`, `<img src=...>`, CSS `url(...)`/`@import`, `<form>`, nested iframes, and workers.
  - **Parent `/stage` navigation lock (`frame-src 'none'; object-src 'none'`):** Sent as both an HTTP `Content-Security-Policy` response header (`server/stage-http.ts`) and `<meta http-equiv="Content-Security-Policy">` (`client/stage.html`), permitting `srcdoc` frames while blocking ALL outbound iframe self-navigation (`window.location.href/assign/replace`, `<a href>`, `<meta http-equiv="refresh">`) before a single network packet leaves the browser. A host `iframe.load` count guard also immediately destroys the iframe (`self_navigation_detected`) if any secondary load occurs (e.g. `about:blank` or reload).
  - The bootstrap harness strips `nonce` attributes from `<script>` tags before user JS runs, and strips dangerous tags/attributes from `props.html` inside the sandbox container before mounting.
- **Vetted locally bundled libraries (`WEB_STAGE_SANDBOX_LIBRARIES`):**
  - Closed allowlist: `stage-math`, `stage-easing`, `stage-svg` (bundled inline inside `client/web-stage-sandbox.js` with zero network access and allowlisted SVG geometry tags only).
- **Input & page budgets:**
  - `html <= 16 KiB`, `css <= 16 KiB`, `js <= 24 KiB`, combined `<= 40 KiB`, `data <= 8 KiB` (max depth 4, no forbidden director/prototype keys), `height` integer `120..900`, max `4` `custom-code` blocks per page.
- **Explicit bounded `postMessage` bridge (`stagemind-sandbox-v1`):**
  - Host verifies exact `ev.source === iframe.contentWindow`, mandatory opaque origin `ev.origin === 'null'` (non-opaque origin immediately destroys the iframe!), per-mount random `mountToken`, `blockId`, `webRevision`, `activationEpoch`, `<= 2048` byte payload cap, and sliding-window rate cap (`15 msg/sec`).
  - Closed inbound type allowlist: `ready`, `heartbeat`, `status`, `runtime-error`. **Zero privileged commands** (`stop`, `navigate`, `clear-emergency`, `command`, `tool`, `approve`, `fetch`, etc. are rejected and dropped).

### 9.3 Hang Containment, Browser Process Isolation & Fail-Closed Guarantee

- **Empirical Chromium 145 finding:**
  - Without out-of-process sandboxed iframe isolation, a synchronous `while (true) {}` loop inside an `<iframe sandbox="allow-scripts">` freezes the parent `/stage` renderer thread and breaks emergency STOP/blackout responsiveness.
  - With Chromium's Site Isolation + `IsolateSandboxedIframes` (`--site-per-process --enable-features=IsolateSandboxedIframes`, now enforced in `scripts/stage-kiosk.sh`), `<iframe sandbox="allow-scripts" srcdoc="...">` executes in a **separate OS renderer process**: host `/stage` timers stay responsive (~40ms on a 40ms timer) and emergency STOP destroys an actively hanging iframe in **< 10ms** (measured 5–6ms in Chromium 145).
- **Runtime process-isolation self-probe (fail closed — narrow scope):**
  - Before mounting the first `custom-code` block on `/stage`, `probeSandboxProcessIsolation()` runs a one-time invisible 220ms busy-spin inside a probe sandboxed iframe while sampling host 25ms ticks.
  - If host jitter exceeds `120ms` or fewer than `3` host ticks fire, `/stage` **fails closed** (`data-sandbox-state="isolation-blocked"`), mounts **zero** custom-code iframes, and preserves STOP/blackout safety.
  - **Important caveat:** A passing iframe hang probe verifies only that a short synchronous busy-spin in a sandboxed iframe does not block the parent `/stage` main thread. It must **not** be treated as proof of comprehensive CPU, GPU, or OS memory isolation.
- **Active challenge-response watchdog & instant teardown:**
  - Host issues periodic challenge `ping` messages with fresh random nonces every `450ms` and requires a matching `heartbeat` echo within `1200ms` (plus `2000ms` startup timeout, `>15 msg/s` flood breaker, runtime error / unhandled rejection / `webglcontextlost` handlers, and `load`-count navigation guard). Any failure immediately destroys the iframe and renders a declarative fallback card while preserving sibling blocks and the last-good stage.
  - `STOP`, `blackout`, `blank`, `Private`, page switches, block removal, and production deactivation **immediately destroy** every active custom-code `<iframe>` (not merely CSS-hiding it).

### 9.4 Documented Residual Risk

Even with all Slice 4 controls enabled (`WEB_STAGE_CUSTOM_CODE_ENABLED=1`), operators must understand the residual risks that remain inherent to running custom browser-side code:
1. **Browser engine zero-day / renderer sandbox escape:** StageMind relies on Chromium's Blink/V8/Site Isolation boundary; an unpatched browser renderer vulnerability could bypass process or origin isolation. Keep the presentation Chromium binary patched and run only in the dedicated kiosk profile (`scripts/stage-kiosk.sh`).
2. **Host-wide OS CPU / GPU / RAM contention:** Although out-of-process iframes prevent main-thread `/stage` freezes and the `1200ms` heartbeat watchdog destroys hung blocks, a malicious script allocating large GPU textures or spinning 100% of one CPU core briefly before watchdog teardown can still cause momentary system fan/frame jitter on low-power laptops.
3. **Visual / audience content safety (social engineering / flashing visuals):** Sandboxing cannot judge whether approved visual output is appropriate, accurate, or photosensitive-safe for a live audience — **Director visual + code review before SHA-256 approval** remains essential, and `STOP` / `Private` remain the instant kill switches.
4. **Non-Chromium / non-isolated browsers:** On browsers that do not isolate opaque-origin `srcdoc` iframes into separate processes (including Firefox/WebKit without OOPIF for `srcdoc` or Chromium launched without Site Isolation), the runtime probe intentionally fails closed and blocks custom-code blocks from mounting.

### 9.5 Operator Opt-In & Adversarial Verification Commands

- **Keep disabled (recommended default):** Do not set `WEB_STAGE_CUSTOM_CODE_ENABLED`.
- **Opt in locally with process-isolated kiosk browser:**
  ```sh
  WEB_STAGE_ENABLED=1 WEB_STAGE_CUSTOM_CODE_ENABLED=1 PRODUCTIONS_DIR=examples/web-stage npm run stage
  # In a second terminal (enforces --site-per-process --enable-features=IsolateSandboxedIframes):
  scripts/stage-kiosk.sh --url http://127.0.0.1:3000/stage
  ```
- **Run the automated Slice 4 adversarial Chromium security gate:**
  ```sh
  PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/web-stage-slice4-adversarial-check.ts
  ```
  Writes machine-readable verification evidence and screenshots under `.stagemind/web-stage-slice4/`.

---

## 10. Slice 5 (#49) Embedded SVG Canvas & Live Sketch — Ownership & Lifecycle

Slice 5 embeds StageMind's canonical SVG renderer (`client/visual.js`) and Live Sketch engine (`server/live-visual.ts` + `client/live-sketch.js`) directly inside Web Stage pages as a first-class trusted declarative component (`svg-canvas`) — with **one drawing-state authority** and zero duplicated state.

### 10.1 Explicit Single Drawing-State Ownership Decision

- **`server/live-visual.ts` (`liveCanvas`) remains the sole authoritative owner of live drawing state:** pending drafts, exact-revision approval, Live Sketch progressive enable/pause/resume/speed/finish/clear, undo, and generation fencing across session rollover all live in `liveCanvas`.
- **`server/stage.ts` (`StageState.canvas`) remains the sole authoritative owner of production visual cues (`canvas-set`, `canvas-reveal`, `canvas-clear`).**
- **Web Stage (`server/web-stage.ts`) stores zero drawing primitives or stroke state.** Its `svg-canvas` block is a declarative viewport descriptor (`source: 'live-sketch' | 'visual'`, optional `visualId`, `title`, `caption`, `aspectRatio`, `fit`, `emptyMessage`, `showStatus`, `illustrative`).
- **Single live-sketch mount per page:** `validateWebStageDocument` enforces at most one `svg-canvas` block with `source: 'live-sketch'` per page, preventing ambiguous dual live mounts. Multiple pages may reference `'live-sketch'`; they all view the same single authoritative `liveCanvas`.

### 10.2 Audience Rendering Adapter & Legacy Coexistence (`client/stage.js`)

1. **Legacy decks & non-Web-Stage productions (`WEB_STAGE_ENABLED=0` or legacy productions):** `#web-stage` is inactive (`active === false`); `#canvas` and `liveSketchEngine` behave 100% identically to prior releases.
2. **Web Stage active, page contains an embedded `svg-canvas` (`source: 'live-sketch'`):**
   - `client/stage.js` routes `renderLiveSketchDocument(...)`, `renderCanvas(...)`, and Live Sketch control updates directly into the embedded `svg-canvas` viewport via `mountVisual(target.viewport, document, { reducedMotion })`, keeping the legacy full-screen `#canvas` overlay hidden (`body.dataset.canvas = 'embedded'`).
   - `client/web-stage.js` and `client/web-stage-registry.js` continue to contain **zero `innerHTML`**, preserving the single canonical `mountVisual` write boundary.
   - During `discuss`, `explore`, or `eli` mode with `body[data-canvas="embedded"]`, `#web-stage` stays full opacity (and `#mode-word` fades out) so progressive drawing remains crisp alongside editorial prose — while `STOP`, `blackout`, `blank`, and `Private` still unconditionally hide `#web-stage` and cancel drawing.
3. **Navigating away from and back to an `svg-canvas` page:**
   - When `hasLiveCanvasBlock === true` on the active Web Stage document, navigating to a non-canvas page (e.g. `home` or `atlas`) keeps the legacy `#canvas` overlay hidden so no stray overlay covers unrelated pages.
   - Navigating back to the `svg-canvas` page immediately re-hydrates the exact approved drawing from `GET /api/stage/visual/live-sketch` and `liveSketchEngine` baseline.
   - `webStage.syncFromStage()` tracks `lastSyncedSceneId` so non-navigation stage transitions (`mode: discuss`, `mute`, `canvas`, `clear-emergency`) never pull the presenter off an unbound Web Stage page.
4. **Production visual cues (`canvas-set`):** Inline `source: 'visual'` blocks render their declared `visualId` inline; legacy production visual overlay cues (`awakening-legacy-svg`) continue working on `#canvas` when no matching inline block owns them.

### 10.3 In-Place Component Update Hooks & Full-Screen Focus Lifecycle

- **In-place `update(block, ctx)` hook (`client/web-stage.js` + `client/web-stage-registry.js`):**
  - `wsBlockSignature(block)` uses canonical sorted-key JSON serialization so key order cannot trigger spurious remounts.
  - When an `svg-canvas` block's own metadata (`title`, `caption`, `aspectRatio`, `fit`, `showStatus`) changes, `createWebStageRenderer` invokes `existing.instance.update(block, ctx)` **in place**, preserving exact DOM node identity (`===`) and the live `<svg class="visual-scene">` inside `viewport`.
  - Unrelated sibling block updates (e.g. adjacent text or cards) preserve the `svg-canvas` DOM node and active progressive drawing state untouched.
- **Server-authoritative Full-Screen Focus (`focusedBlockId`):**
  - Controlled via Director `POST /api/web-stage/focus` (`{ blockId: string | null }`, Director-authenticated + exact `Origin`, `401` for non-loopback Pocket Remote) or AI `request_show_action` (`web-stage-focus-canvas` / `web-stage-exit-focus`).
  - Toggling focus updates `data-focused="true"|"false"` and `#web-stage[data-canvas-focused]` without remounting the component or resetting drawing state; navigating to another page or switching productions automatically clears focus (`focusedBlockId = null`); `STOP` refuses focus changes.

### 10.4 Safety, Continuity Rollover & Verification

- **Pending isolation:** Pending live-canvas drafts remain Director-private until exact-revision approval; audience `svg-canvas` never displays unapproved sketches.
- **Session rollover:** Advancing `sessionGeneration` across both `liveCanvas` and `webStage` rejects stale-generation tool calls (`generation.stale`), retains the approved diagram and page context in continuity briefings, and allows continued drawing in the new generation.
- **STOP & reduced motion:** `STOP` cancels active progressive drawing timers in one revision, hides `#web-stage`, refuses further mutations (`safety.stop`), and never replays canceled strokes after `clear-emergency`. `prefers-reduced-motion: reduce` renders canonical static SVG frames with zero `<animate>` elements.
- **Run the automated Slice 5 Chromium proof:**
  ```sh
  PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/web-stage-slice5-browser-check.ts
  ```
  Writes revision traces, checks, and 10 screenshots (720p & 1080p) under `.stagemind/web-stage-slice5/`.

---

## 11. Slice 6 (#50) Locally Bundled Three.js 3D & Bounded Streaming Multimedia

Slice 6 adds first-class declarative 3D scenes (`scene-3d`) powered by a pinned local copy of Three.js, typed conversational 3D updates (`patch-3d`), in-place WebGL context preservation, full-screen 3D focus, explicit GPU resource disposal, static no-WebGL fallback, and bounded streaming for larger local multimedia assets. Custom executable components (`WEB_STAGE_CUSTOM_CODE_ENABLED`) remain **disabled by default**.

### 11.1 Local Three.js Bundling (Zero CDN / Zero Transitive Runtime Dependencies)

- **Pinned package:** `three@0.174.0` installed locally in `package.json` / `package-lock.json` with zero transitive dependencies.
- **Local static routes (`server/stage-http.ts`):**
  - `/web-stage-3d.js` → `client/web-stage-3d.js`
  - `/vendor/three/three.module.min.js` → `node_modules/three/build/three.module.min.js`
  - `/vendor/three/three.core.min.js` → `node_modules/three/build/three.core.min.js`
- **Lazy offline import:** `client/web-stage-3d.js` loads `/vendor/three/three.module.min.js` on demand only when a page contains a `scene-3d` block, makes zero external network/CDN requests, and contains zero `innerHTML`, `eval`, or `new Function`.

### 11.2 Declarative `scene-3d` Schema & Resource Bounds (`server/web-stage-registry.ts`)

Every `scene-3d` block is strictly schema-validated on cartridge preflight, production activation, and AI/Director mutations:

- **Allowed object kinds:** `group`, `sphere`, `box`, `cylinder`, `cone`, `torus`, `plane`, `octahedron`, `icosahedron`, `ring`, `line`, `arrow`.
- **Hierarchy & transforms:** Optional `parentId` grouping with cycle detection and max nesting depth (`MAX_SCENE3D_GROUP_DEPTH = 4`); finite bounded `position`, `rotation`, `scale`, `size` (`MAX_SCENE3D_SEGMENTS = 48`), `material` (`color`, `emissive`, `emissiveIntensity`, `roughness`, `metalness`, `opacity`, `wireframe`, optional local relative `textureSrc` validated as a cartridge image asset), optional `label`, and bounded `motion` (`spin`, `orbit`, `bob`).
- **Lighting, camera & helpers:** Up to `6` bounded lights (`ambient`, `directional`, `point`, `hemisphere`), perspective `camera` (`position`, `target`, `fov` 20–90°, `near`, `far`, optional `autoRotate`/`autoRotateSpeed`), optional `axes` with custom X/Y/Z axis labels, and optional `grid`.
- **Enforceable GPU & memory caps:**
  - Max `3` `scene-3d` blocks per page (`MAX_SCENE3D_BLOCKS_PER_PAGE = 3`)
  - Max `48` objects per scene (`MAX_SCENE3D_OBJECTS = 48`)
  - Max `6` lights (`MAX_SCENE3D_LIGHTS = 6`), max `4` local textures (`MAX_SCENE3D_TEXTURES = 4`), max `48` geometry segments (`MAX_SCENE3D_SEGMENTS = 48`), max `64` line/arrow points
  - `animation.maxFps` capped at `1..60` (default `45`) and `renderer.setPixelRatio` capped at `<= 2`, canvas backing size capped at `<= 1920x1080`
- **Provenance invariant:** Every `scene-3d` block requires `illustrative: true` or a non-empty `source` string, surfacing an explicit `ILLUSTRATIVE` badge on conceptual models.

### 11.3 Typed Conversational 3D Updates (`patch-3d`) & In-Place WebGL Preservation

- **Typed mutation op (`server/web-stage.ts` + `server/show-tools.ts`):** `web_stage_patch` supports `op: 'patch-3d'` targeting `(pageId, blockId)` to atomically update:
  - `camera` (position, target, fov, autoRotate, autoRotateSpeed)
  - `animation` (`playing`, `speed`, `maxFps`)
  - `axes` / `grid` visibility & styling
  - `upsertObjects` (adds new objects or deep-merges `material`, `size`, `motion`, `position`, `rotation`, `scale`, `label` into existing objects by `id`)
  - `removeObjectIds`
- **Governance & continuity:** Reuses exact Preview/Direct semantics, Director exact-revision approval, bounded undo, `sessionGeneration` / `activationEpoch` / `productionRevision` fencing, and continuity rollover without replaying historical mutations.
- **In-place WebGL context & object preservation (`client/web-stage-3d.js` + `client/web-stage.js`):**
  - When a `scene-3d` block is patched (or an unrelated sibling block is updated, or focus is toggled), `createWebStageRenderer` invokes `instance.update(nextBlock, ctx)` in place.
  - The existing `<canvas class="ws-3d-canvas">` and WebGL context remain identical (`===`), unchanged `THREE.Object3D` instances are preserved untouched (tracked via `getScene3DTelemetry().preservedObjects`), and only modified geometries/materials/textures are replaced and explicitly disposed.
- **Interactive controls & full-screen focus:**
  - Supports pointer-drag spherical orbit, scroll-wheel zoom, double-click camera reset, local `Pause`/`Resume` and `Reset` buttons, and server-authoritative full-screen focus (`POST /api/web-stage/focus` or `web-stage-focus-canvas` / `web-stage-exit-focus`) returning cleanly to the originating page layout.

### 11.4 Explicit Disposal, Context Loss, Static Fallback & Safety Suspension

- **Explicit cleanup on unmount / page switch / deactivation:** `destroy()` stops `requestAnimationFrame`, disconnects `ResizeObserver`, removes all pointer/wheel/dblclick/`webglcontextlost`/`webglcontextrestored` listeners, disposes every `BufferGeometry`, `Material`, `Texture`, and `ArrowHelper`, calls `renderer.dispose()`, and decrements `activeRenderers` to `0`.
- **WebGL context loss & restoration:** `webglcontextlost` prevents default browser discard, halts the RAF loop, retains the declarative scene spec, and shows an explicit recovery notice (`data-scene-state="context-lost"`); `webglcontextrestored` rebuilds GPU resources from the authoritative spec and resumes cleanly (`data-scene-state="ready"`).
- **Static no-WebGL fallback:** When WebGL is unavailable (or disabled via `window.__STAGEMIND_FORCE_NO_WEBGL = true`), `scene-3d` mounts a zero-WebGL declarative isometric SVG projection (showing axes, orbital rings, vector arrows, and object labels) via safe `createElementNS` DOM calls (`data-scene-state="fallback"`).
- **Safety & reduced motion:**
  - `STOP`, `blackout`, `blank`, `Private`, and page deactivation immediately suspend all 3D animation loops and rendering (`data-scene-state="suspended"`).
  - `prefers-reduced-motion: reduce` renders a single authoritative static frame with zero continuous RAF animation (`data-scene-state="static"`).
  - Fixed a fresh-load SSE race in `client/stage.js` where an incoming `stage` event could paint the legacy full-screen `#canvas` before the `web-stage` event hydrated an embedded `svg-canvas` slot (`canvasRenderSeq` cancellation + post-fetch `webStageOwnsLiveCanvas()` check).

### 11.5 Bounded Streaming for Larger Local Multimedia Assets (`server/web-stage-http.ts`)

- `GET /api/stage/web/asset/<path>` streams local cartridge assets directly via `fs.createReadStream(safePath, { start, end })` instead of buffering whole files in memory.
- Enforces `MAX_WEB_MEDIA_ASSET_BYTES = 128 MiB` for media files (`206 Partial Content` with valid `Accept-Ranges: bytes` and `Content-Range`), and caps open-ended `Range: bytes=start-` windows to `MAX_STREAM_CHUNK_BYTES = 4 MiB` per HTTP response to bound per-request server memory and bandwidth spikes.

### 11.6 Awakening Minds Spatial Studio & Observed Headless Performance / Limitations

- `examples/web-stage/awakening-minds/production.json` adds a 5th `spatial` page (`layout: "spatial-gallery"`) hosting:
  1. `am-spatial-solar` — illustrative orbital mechanics demonstration (`Orbital System`)
  2. `am-spatial-geo` — 3D nested polyhedra & harmonic symmetry model (`Geometric Relationships`)
  3. `am-spatial-vectors` — illustrative semantic vector space (`Vector Space`)
  4. `am-spatial-text` — adjacent editorial narrative
  5. `am-spatial-sketch` — embedded canonical Live Sketch canvas
- **Observed offline headless Chromium telemetry & explicit limitations:**
  - Verified in headless Chromium 145 (`scripts/web-stage-slice6-browser-check.ts`) at both 1280×720 and 1920×1080: `0` external/CDN network requests, `0` horizontal/vertical overflow, `3ms` STOP suspension latency, `~47–61fps` observed `requestAnimationFrame` cadence with 3 simultaneous scenes, `activeRenderers === 0` after navigating away, and verified `webglcontextlost`/`webglcontextrestored`, no-WebGL fallback, and `prefers-reduced-motion` static rendering.
  - **Caveat:** These observations come from offline headless Chromium (software/SwiftShader WebGL on the development machine) and **do not** constitute a physical laptop + projector GPU benchmark or live paid AI provider execution. Operators running on lower-power presentation laptops should keep `animation.maxFps <= 30–45`, stay within 1–3 concurrent `scene-3d` blocks per page, and rehearse on the target venue hardware.
- **Run the automated Slice 6 Chromium proof:**
  ```sh
  PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/web-stage-slice6-browser-check.ts
  ```
  Writes telemetry, checks, and 7 screenshots (720p & 1080p) under `.stagemind/web-stage-slice6/`.



---

## 12. Slice 7 (#51) Integrated Rehearsal, Resource Budgets & Release Gate

Slice 7 closes the Web Stage epic with a unified Director control panel, a real-browser end-to-end rehearsal, an extended mount/unmount resource check, a documented rollback/migration path and the release-gate checklist. The default feature flag stays **OFF** and custom executable components (`WEB_STAGE_CUSTOM_CODE_ENABLED`) stay **disabled by default**.

### 12.1 Unified Director Web Stage Panel (`client/director.html` + `client/director.js`)

- A single **Web Stage** panel is automatically hidden when `WEB_STAGE_ENABLED` is off or no Web Stage production is active. It uses safe DOM APIs only (`createElement` / `textContent`, zero `innerHTML`).
- Controls: page navigation buttons, full-screen focus controls for `svg-canvas` / `scene-3d` blocks (including Exit focus), Direct mode toggle, private pending-draft status, **Approve draft** (exact `pendingRevision`), **Reject draft**, **Undo** (governed by `approvedHistoryCount`), and **Refresh**.
- Pending AI drafts intentionally never broadcast on the audience SSE stream, so the Director panel performs a lightweight one-second Director-authenticated refresh only while the panel is visible. The Director response uses `document` and `approvedHistoryCount` (not `approvedDocument` / `undoDepth`), and STOP/blackout safety state re-renders immediately from the existing stage SSE `state` frame.
- The panel disables edit/navigation controls whenever STOP is latched, surfaces custom-code approvals as blocked for browser-side approval (exact SHA-256 review remains the Director API workflow), and never exposes pending or Director material to `/stage`.

### 12.2 Automated Offline Rehearsal Evidence

`scripts/web-stage-slice7-rehearsal-check.ts` runs real headless Chromium against an offline StageMind server (no API keys, no Ollama, no CDN) and `tests/web-stage-rehearsal.test.ts` covers the same lifecycle at the HTTP/controller layer. The browser rehearsal covers:

1. Load the Awakening Minds cartridge and hydrate the unified Director panel.
2. Navigate editorial, scientific, multimedia (local WebM) and spatial pages.
3. Apply a typed conversational page addition in Preview, approve the exact revision in Director, navigate, and return to spatial.
4. Create and approve a Live Sketch diagram while keeping embedded canonical SVG ownership.
5. Apply a typed `patch-3d` update and confirm the three WebGL canvas elements remain identical (`===`).
6. Switch embedded <-> full-screen focus for 3D and Live Sketch and return.
7. Reject a pending draft, test blackout, engage Emergency STOP, and clear STOP without auto-resuming music or Live Sketch animation.
8. Exercise repeated session rollover (generation 1 -> 2 -> 3), reject a stale-generation tool call (`409 generation.stale`), and apply a fresh generation-3 3D patch.
9. Simulate network offline/online plus an audience browser reload; confirm the spatial page, 3D patches and approved sketch recover from authoritative server state with no unintended playback.
10. Confirm zero external network requests and zero browser page errors across the offline run.
11. Run 25 page transitions (five rounds of home -> atlas -> insights -> studio -> spatial), confirm `0` WebGL canvases remain after navigating off spatial, check DOM/JS-heap/event-listener growth via CDP, and record STOP-latency measurements.

**Evidence-based budgets and observed results (headless Chromium, SwiftShader WebGL, no forced GC):**

| Budget / check | Gate | Observed in reference run |
| --- | --- | --- |
| External network requests | `0` | `0` |
| Browser page errors | `0` | `0` |
| STOP suspension latency | `< 2000 ms` (fast UI latch; sibling slices observe `2–5 ms`) | `33 ms` integrated; `40 ms` in Slice 6 |
| Orphaned WebGL canvases after leaving spatial page | `0` | `0` |
| DOM node growth after 25 transitions | `< +150` nodes | `-1760` nodes (report baseline page DOM was replaced; no leak) |
| JS heap growth over stress loop | no unbounded growth | `-4.85 MB` (not a GC-forced physical GPU soak) |
| Custom executable code default | disabled | `webStageCustomCodeEnabled === false` |

**Caveat:** these are offline headless observations, not a physical laptop + projector GPU benchmark. Physical frame pacing, projector contrast, venue audio and physical phone behaviour remain owner-run checks (see `docs/REHEARSAL-CHECKLIST.md`).

**Run the automated proofs:**

```sh
npm run check
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/web-stage-slice7-rehearsal-check.ts
```

Writes the machine-readable report and 6 screenshots (Director panel, audience spatial 720p/1080p, Director focus, STOP suspended, post-reload recovery) under `.stagemind/web-stage-slice7/`.

### 12.3 Verification Harness Note (Recovered Scenario 9 Failure)

During Slice 7 completion, Scenario 9 failed because the rehearsal server wrapper passed `webStage` but omitted `liveCanvas` when mounting `handleStageRoute`, so the audience endpoint `GET /api/stage/visual/live-sketch` returned `404` after reload even though the controller held the approved drawing. The production server (`server/index.ts`) already passed `liveCanvas`; the rehearsal script and offline test wrapper were corrected, and a direct endpoint assertion was added. No STOP, revision-fencing or pending-isolation behavior was weakened.

### 12.4 Migration, Rollback & Release Gate

- **Enable (opt-in):**
  ```sh
  WEB_STAGE_ENABLED=1 PRODUCTIONS_DIR=examples/web-stage npm run stage
  ```
  Activate `awakening-minds` (or another Web Stage cartridge) from Director **Productions**. Custom executable components remain off unless `WEB_STAGE_CUSTOM_CODE_ENABLED=1` is explicitly set.
- **Rollback:** deactivate the Web Stage production or activate a legacy production (activation epoch advances and `#web-stage` unmounts); process rollback is unsetting `WEB_STAGE_ENABLED` and restarting. The original slide/SVG/Live Sketch renderer is intact and no migration rewrites legacy cartridges.
- **Pre-commit release gates:** `npm run check` (typecheck + offline suite), the seventeen offline Chromium verification suites (`director-browser-check.ts`, `live-sketch-browser-check.ts`, `mission-013-browser-check.ts`, `conversation-browser-check.ts`, `visual-memory-browser-check.ts`, `context-reconciliation-browser-check.ts`, `stage-audio-browser-check.ts`, `spatial-browser-check.ts`, `animation-browser-check.ts`, `web-stage-browser-check.ts`, `web-stage-slice2-browser-check.ts`, `web-stage-slice3-browser-check.ts`, `web-stage-slice4-adversarial-check.ts`, `web-stage-slice5-browser-check.ts`, `web-stage-slice6-browser-check.ts`, `web-stage-slice7-rehearsal-check.ts`, `living-worlds-browser-check.ts`), `node scripts/mission-014-portability-check.ts`, and `node scripts/precommit-check.mjs` on the staged set.
- **Not claimed:** physical projector/laptop GPU performance, physical Android phone/hotspot rehearsal, speaker audio, live paid GPT-Live tool execution or microphone A-to-B rollover. No paid inference calls are part of these gates.

---

## 13. Living Worlds Trusted-Scene Registry (#57, Slices 1–2)

Issue #57 provides a versioned, closed registry of locally rendered scenes
(`server/living-scenes.ts`, registry version 1) and the declarative
`living-scene` Web Stage block rendered by `client/living-scenes.js`. Two packs
ship seven illustrative Canvas 2D scenes (`cosmic-gravity`, `emergent-network`,
`resonance-field`, `mycelium`, `cellular-membrane`, `microbial-world`,
`particle-typography`) sharing one bounded particle pool, presets, bounded
parameters, provenance, transition policy (`fade`, `dissolve`, `crossfade`,
`none`, `ease`, `attract`, `gather`, `expand`, `vortex`, `converge`;
`0–8000 ms`), deterministic static fallback and lifecycle hooks.

- **Presentation layouts:** validated page-level `presentation` supports
  `showcase`, `cinematic` and `overlay`, with optional title/subtitle/caption
  overlays (appearance, duration, fade). Title control stays in Director; the
  audience renders no Hide title or dismissal control (legacy `dismissible` is
  schema-accepted and ignored). Cinematic/overlay modes are full-bleed and remove
  audience developer chrome; showcase remains unchanged. Captions, subtitles
  and illustrative labels use projector-legible sizes and contrast, and
  cinematic/overlay page changes keep the carried canvas at full opacity so a
  transformation never fades to an empty background.
- **Persistent transformation engine:** compatible scene changes and compatible
  Web Stage page switches carry the renderer/canvas/pool, preserving particle
  identity, position, velocity and colour while morphing through bounded
  interpolated paths with graceful interruption/retargeting. Transition
  completion never advances cues. Reduced motion/resume/pause/step/replay/reset
  and adaptive quality/low-power fallbacks are bounded; hidden/suspended views
  stop rendering; unmount disposes listeners, timers, RAF and canvases.
- **Controls preserved:** `patch-scene` authoring (scene selection, presets,
  bounded params, playback speed/playing, transition, pause/resume/step/replay/
  reset), `set-presentation`, exact-revision approval, private preview drafts,
  STOP/blackout/Private precedence, bounded undo and revision/scope/generation
  fencing reuse the existing Web Stage reducer. The Director picker includes an
  immediate Director-only private preview and progressive-disclosure controls.
- **#54 / #55 coordination:** Director picker catalog and compact typed AI
  discovery (`read_web_stage` capabilities plus `patch-scene` / `set-presentation`)
  extend the existing routes and show-tool contract without new tool names,
  arbitrary code, unrestricted parameter injection or Direct-mode relaxations;
  the compact AI catalog/page summary stays inside the existing tool-output
  budget. `scripts/living-worlds-ai-simulation.ts` demonstrates offline
  simulated tool calls.
- **Demonstration cartridge:** `examples/web-stage/cosmos-to-consciousness/`
  provides eleven manually navigable cinematic worlds with presenter notes,
  discussion prompts, overlay content and exploratory-metaphor disclaimers; the
  legacy `living-worlds` showcase cartridge remains compatible.
- **Offline evidence:** `tests/living-scenes.test.ts`,
  `tests/web-stage-http.test.ts`, `scripts/living-worlds-browser-check.ts`
  (13 screenshots under `.stagemind/living-worlds/`),
  `scripts/living-worlds-slice2-browser-check.ts` (30 screenshots, 55-transition
  frame/memory/canvas/STOP/disposal report under `.stagemind/living-worlds-slice2/`),
  `scripts/living-worlds-demo-capture.ts` (audience-only eleven-world
  comfortable-pace WebM and JSON report under `.stagemind/living-worlds-slice2/`
  outside Git), and committed review captures under
  `docs/assets/living-worlds/` and `docs/assets/living-worlds-slice2/`. See
  [Living Worlds](LIVING-WORLDS.md) for the full contract, cartridge and
  extension guide.
