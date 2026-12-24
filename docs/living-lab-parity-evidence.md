# Living Lab parity — integration evidence (issue #65, slice 2)

**Branch:** `feat/issue65-living-worlds-parity`
**Commit:** `e0cb2e5` (`fix(director): serve per-scene transition vocabulary (Kepler review C1)`)
**PR:** #68 — https://github.com/meistro57/StageMind/pull/68
**Pinned source:** Eli Effects Lab `stage-effects.html`, GitHub blob `ec5a0ed5c2126354c15882c09697f91146ebe668`. The upstream repository declares no licence file. The earlier parity port was a conceptual approximation; mission 023 superseded it with a near-verbatim derivation (see `docs/effects-lab-authentic-evidence.md`), so this document does not claim otherwise.

## Checks

- `npm run check` → **824 pass / 0 fail** (829 tests, 5 skipped), typecheck clean.
- GitHub Actions "Node check (typecheck + offline tests)" → **SUCCESS**, mergeStateStatus **CLEAN**.
- `node --check` on `client/living-lab.js`, `client/living-worlds-renderers.js`, `client/web-stage.js`, `client/director.js` → all `SYNTAX_OK`.
- Demo cartridge `examples/web-stage/living-lab-parity/production.json` passes `preflightProduction` (4 pages, blocks `lab-fields` ×2, `lab-gravity-burst`, `lab-particle-text`).

## Motion evidence (offline DOM+canvas harness)

Each lab preset was mounted and stepped 12 × 16 ms; particle/body positions before vs after compared.

| Scene / preset | moved |
|---|---|
| lab-fields / spiral-stars | true |
| lab-fields / vivid-aurora (world=aurora) | true |
| lab-gravity-burst / collapse-burst | true |
| lab-particle-text / formed (phrase=STAGEMIND) | true |

Earlier runtime smoke (`SMOKE2_OK`) also confirmed `update()` drives world transition
`aurora → fractal` with a 4700-particle population and a live `rendererVersion:
living-lab-renderer-v1`. `frames`/`staticFrames` counters only advance on the real rAF
loop (not driven in the offline harness), but `positions()` deltas prove genuine motion.

## Count / pacing

- **Registry:** 10 scenes / 3 packs (added `living-lab-parity` with 3 scenes).
- **Renderers:** single dispatch map `client/living-worlds-renderers.js` →
  `canvas-2d-pool-v1` (legacy, ≤900) vs `living-lab-renderer-v1` (lab, 6400/3000 pools).
- **Budgets:** lab-fields/lab-particle-text 6400 particles @ 60 fps; lab-gravity-burst 3000 bodies @ 60 fps; reduced-motion → static frame (`staticFallback.reducedMotionInstant`).
- **Transitions:** generic set (`fade`, `dissolve`, `crossfade`, `none`, `ease`, `attract`, `gather`, `expand`, `vortex`, `converge`); the lab pack carries its own eleven canvas transitions (`honeycomb-bloom`, `portal-iris`, `liquid-glass`, `prismatic-sweep`, `star-dispersal`, `depth-zoom`, `gravity-burst`, `living-morph`, `gravitational-portal`, `liquid-typography`, `fractal-descent`), default `living-morph`, validated per scene via `transitions.supported`.

## Honest remaining gaps

1. **Side-by-side visual parity** against the pinned source on physical hardware is NOT yet
   demonstrated to Mark's eye — requires the physical projector/laptop review. #65 stays open
   until that acceptance (owner direction).
2. **Kepler independent review** round 2 returned **APPROVE** at `f3f5597` (BLOCK-1/2/3 verified independently); the residual C1 (Director transition picker) is fixed above. Merge to `main` proceeds once checks are green.
3. The offline motion harness cannot render true pixels (stub 2d context) — it proves position
   deltas, not composited frames. A browser screenshot comparison is the remaining evidence
   gap, and is gated on the physical review.

## One incidental fix

`server/live-voice-tools.ts` used a hardcoded 6000-byte tool-result budget vs the
system-wide `MAX_TOOL_RESULT_BYTES = 8192`. The larger catalog legitimately grows
`read_web_stage` to ~6.1 KB; the adapter now uses the shared constant so discovery no
longer truncates (root cause of the `web-stage-authoring` test regression).
