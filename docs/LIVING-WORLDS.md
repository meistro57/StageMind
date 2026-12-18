# Living Worlds trusted-scene registry (issue #57, slice 1)

StageMind now exposes a versioned, closed registry of locally rendered **Living
Worlds** scenes inside the opt-in Live Web Stage. Slice 1 delivers the reusable
trusted-scene registry, the first illustrative pack (`living-worlds-core`), the
`living-scene` Web Stage block, a searchable Director preview/preset picker,
typed AI discovery through the existing show-tool contract, an offline example
cartridge, and browser evidence.

All scenes are illustrative, local and bounded. No network requests, arbitrary
JavaScript, remote assets or AI provider calls are required.

## Registry contract (`server/living-scenes.ts`)

| Field | Meaning |
| --- | --- |
| `registryVersion` | `1` — additive version for the scene manifest surface |
| `pack` | `living-worlds-core` v1 (`LIVING_SCENES_PACK_ID`) |
| Stable `id` / `label` | Same IDs are mirrored by the trusted client renderer |
| `parameters` | Bounded numbers, booleans, enums and palette colours with defaults |
| `presets` | Named parameter bundles validated against the scene schema |
| `provenance` | Pack, source, reference, upstream concept commit, original MIT implementation and illustrative flag |
| `budgets` | Particle/link caps, fps ceiling, canvas pixel and DPR caps, max 3 blocks per page |
| `transitions` | `fade`, `dissolve`, `crossfade`, `none` with bounded duration (`0–1200ms`) |
| `staticFallback` | Deterministic still frame for reduced motion / reduced-motion fallback |
| `lifecycleHooks` | `mount`, `update`, `pause`, `resume`, `step`, `replay`, `reset`, `setFocused`, `unmount` |
| `renderer` | Trusted local renderer id (`canvas-2d-pool-v1`) |

Slice 1 ships three scenes sharing one bounded Canvas 2D engine:

- `cosmic-gravity` — illustrative orbital particle field with bounded gravity
  and drift trails (presets: `deep-orbit`, `amber-accretion`, `quiet-nebula`).
- `emergent-network` — illustrative nodes and capped nearby links (presets:
  `golden-web`, `violet-mesh`, `quiet-constellation`).
- `resonance-field` — illustrative two-source wave interference (presets:
  `interference-bloom`, `harmonic-pulse`).

Scene definitions are declarative metadata only. A future pack adds a new
manifest entry, a matching locally bundled renderer entry and offline tests;
no second state authority or executable script is introduced.

### Extending the registry

1. Add a `LivingSceneDefinition` entry in `server/living-scenes.ts` with stable
   `id`, provenance, bounded parameter specs, presets, budgets and lifecycle
   declaration.
2. Add the matching trusted renderer in `client/living-scenes.js` (or a
   similarly reviewed local module wired into its closed renderer map).
3. Add registry/validation/renderer tests in `tests/living-scenes.test.ts` and
   update the browser evidence if the visual needs review.
4. Keep `listLivingScenes()` IDs and `listLivingSceneRendererIds()` identical;
   the offline test fails if server manifests and client implementations drift.

## Declarative Web Stage block (`living-scene`)

`living-scene` is a closed trusted block kind registered in
`server/web-stage-registry.ts` and `client/web-stage-registry.js`. Its closed
prop allowlist is:

- `sceneId`, optional `preset`, `title`, `caption`, `illustrative` (default
  `true`), `source` (required when `illustrative: false`), `aspectRatio`,
  `background` (`#RRGGBB` or `transparent`), `params`, `playback`, `transition`.

Validation is fail-closed:

- Unknown scenes, presets, parameters, playback fields, transition fields,
  non-finite numbers, out-of-range values and injected strings are refused.
- `playback.speed` (`0.1–2`), integer `maxFps` (`15–60`, capped by scene
  budget), integer `seed` (`0–2147483647`) are validated.
- `illustrative: false` requires a non-empty `source`.
- Maximum three `living-scene` blocks per page (`webstage.scene_budget`).
- Forbidden fields (`html`, `notes`, `style`, `onload`, etc.) remain refused by
  the existing trusted block validator.

The declarative `patch-scene` authoring op updates only bounded scene fields.
`applyPreviewTransaction()` always stages a private pending draft even when
Direct mode is enabled; publishing requires exact-revision approval. Undo,
revision/scope/generation fencing, STOP blocking and legacy rollback remain
unchanged.

## Trusted client renderer (`client/living-scenes.js`)

- Closed map of three local Canvas 2D renderers; zero `innerHTML`, `eval`,
  `new Function`, `fetch`, XHR or WebSocket usage (statically asserted).
- One persistent, bounded `Float32Array` particle pool and canvas per block;
  compatible scene switches reuse the canvas and pool, resetting deterministically
  from a seeded PRNG. In-place updates refresh the scene identity, canvas and
  chrome without replacing the DOM node.
- Bounded pixel budget (`<= 1920x1080`, DPR cap 2), fps ceiling, particle/link
  caps and bounded transition timers.
- Lifecycle methods: `mount` via `mountLivingSceneBlock`, `update`, `pause`,
  `resume`, `step`, `replay`, `reset`, `setFocused`, `unmount`.
- Reduced motion renders a deterministic static frame with no RAF loop.
- Canvas 2D unavailability renders a safe textual fallback and records
  telemetry; STOP/blackout/Private continue to hide `#web-stage` and suspend
  every scene loop.
- Every block is labelled illustrative in the caption unless explicitly sourced.

## Director picker and safety workflow

`client/director.html` / `client/director.js` expose a collapsible **Living
Worlds scene picker (Director only)** inside the existing Web Stage panel:

1. Search trusted scenes by id, label, description or tags.
2. Select a scene and a preset; tune bounded parameters with sliders/selects.
3. Stage a private pending preview (`POST /api/web-stage/living-scenes/preview`).
   When the active page already has a `living-scene` block the preview updates
   that block in place; otherwise it adds a new block on the active page.
4. Review and approve the exact pending revision in the existing approval
   controls; reject or wait if needed. STOP disables preview and approval until
   cleared.

Director-only routes are authenticated by the existing `/api/web-stage/*`
Director gate (loopback or bearer token, exact `Origin` on POST):

- `GET /api/web-stage/living-scenes` — full Director picker catalog with
  provenance, parameters, presets and budgets. Never forwarded on audience SSE.
- `POST /api/web-stage/living-scenes/preview` — validated, bounded preview
  transaction; refuses when disabled/inactive/STOP latched, unknown scenes,
  invalid parameters or stale scopes.

Audience routes never expose notes, briefings or pending drafts. The trusted
client renderer is served from the exact path `/living-scenes.js`.

## Coordination with issues #54 and #55

- **#54 (trusted scene ecosystem / laboratory integration):** scenes are
  registered as declarative metadata keyed by stable IDs, with provenance,
  budgets, lifecycle hooks and static fallback fields already present so later
  packs can add scenes without changing the block schema or adding a second
  authority. The renderer interface is an explicit closed map, not arbitrary
  imported code.
- **#55 (typed conversational authoring and tool budgets):** `read_web_stage`
  exposes a compact `capabilities.livingScenes` catalog (parameter tuples,
  presets, colors, budgets) sized to remain inside the existing 6 KiB tool
  output budget; `web_stage_patch` adds the typed `patch-scene` op. No new tool
  names, grant scopes or Direct-mode relaxations were added. Preview remains
  the default, STOP blocks tool writes, and replay/scope/revision fencing reuse
  the existing reducer and registry.

## Example cartridge

`examples/web-stage/living-worlds/production.json` provides four cues
(`cosmos`, `network`, `resonance`, `duet`) using five `living-scene` blocks.
The `duet` page mounts two independent living-scene instances through the same
registry entry; `cosmic-gravity` is reused across two cues with different
presets. It has no media assets, no external references and passes production
preflight and `.stagemind` cartridge roundtrip tests.

```sh
WEB_STAGE_ENABLED=1 PRODUCTIONS_DIR=examples/web-stage npm run stage
```

Then activate `living-worlds` from Director **Productions** and open `/stage`.

## Verification

```sh
npm run check
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/living-worlds-browser-check.ts
```

`npm run check` runs the offline typecheck and full Node test suite (including
`tests/living-scenes.test.ts` and the Living Worlds HTTP/controller/preflight
cases in `tests/web-stage-http.test.ts`).

**Existing API-key test caveat:** `tests/ai-conversation-http.test.ts` expects
the studio GPT-Live provider to report `not-configured` when no provider key is
configured. If the shell already exports `OPENAI_API_KEY`, that pre-existing
test observes `ready` instead and fails (`'ready' !== 'not-configured'`) even
though no provider call is made by Living Worlds or the other offline tests.
Run the offline gate with provider keys unset to match CI:

```sh
env -u OPENAI_API_KEY -u TEXT_PROVIDER_API_KEY npm run check
```

Reference result: `790+` tests pass (`798` pass, `5` expected native-audio
skips, `0` fail for this slice), including all Living Worlds and Web Stage
tests; targeted `tests/living-scenes.test.ts`,
`tests/web-stage-http.test.ts` and `tests/web-stage.test.ts` pass with or
without the shell API-key variable present.

`scripts/living-worlds-browser-check.ts` runs offline headless Chromium against
a real loopback server with no provider calls, captures a machine-readable
report under `.stagemind/living-worlds/report.json`, and verifies:

- all three scenes paint visible particles at 1280x720 and 1920x1080 with no
  document/Web Stage overflow, no overlapping blocks, no private leakage and
  zero console/page errors or external requests;
- the duet page mounts two independent renderers through the same component;
- in-place animation advances frames and the Director picker searches scenes,
  stages a private pending preview, requires exact-revision approval, and keeps
  the audience unchanged until approval;
- STOP hides Web Stage, stops the frame counter, disables Director preview and
  recovers on clear; `prefers-reduced-motion` holds a static frame.

### Review screenshots

Runtime evidence lives under `.stagemind/living-worlds/` (gitignored). Review
captures are committed under `docs/assets/living-worlds/`:

| View | Capture |
| --- | --- |
| Cosmic Gravity 720p | ![cosmos 720p](assets/living-worlds/01-cosmos-1280x720.jpg) |
| Emergent Network 720p | ![network 720p](assets/living-worlds/02-network-1280x720.jpg) |
| Resonance Field 720p | ![resonance 720p](assets/living-worlds/03-resonance-1280x720.jpg) |
| Living Worlds in Duet 720p | ![duet 720p](assets/living-worlds/04-duet-1280x720.jpg) |
| Cosmic Gravity 1080p | ![cosmos 1080p](assets/living-worlds/05-cosmos-1920x1080.jpg) |
| Director picker | ![director picker](assets/living-worlds/09-director-picker-1366x768.jpg) |
| Director pending preview | ![director pending](assets/living-worlds/10-director-pending-preview-1366x768.jpg) |
| Approved Resonance Field | ![approved](assets/living-worlds/11-cosmos-approved-resonance-1280x720.jpg) |
| Director STOP disabled | ![stop](assets/living-worlds/12-director-stop-disabled-1366x768.jpg) |
| Reduced motion still | ![reduced motion](assets/living-worlds/13-cosmos-reduced-motion-1280x720.jpg) |

Owner visual approval remains a separate gate. No paid calls, environment
changes or automatic merge were performed.

## Next slices (not in slice 1)

- More curated packs (biology: mycelium growth, membrane transport, microbial
  motion/division, particle typography/dissolution) with visual evidence.
- Scene library/resource handling and richer transition choreography.
- Scene-level provenance badges and optional sourced scene packs.
