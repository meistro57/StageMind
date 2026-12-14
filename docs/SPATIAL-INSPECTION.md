# Spatial inspection and coordinate integrity in Canvas Studio

Canvas Studio includes a read-only spatial inspection system for rendered live
sketch drawings. It measures the actual mounted SVG in the browser, reports
element geometry and relationships in consistent coordinate systems, samples
animations across a deterministic timeline, evaluates explicit semantic
expectations, analyzes approximate free space, and exports versioned JSON for
future AI tools. It never modifies drawings or production rendering.

## Coordinate system repair

### Original problem

`client/visual.js` `renderSketch()` translated sketch content by `(80, 40)`
inside an outer SVG whose width was the authored document width. With the
default sketch width equal to document width, the sketch artboard mapped to
`x: 80..1360` inside a 1280-wide viewport. The outer SVG uses
`overflow: hidden`, so valid geometry near the local right edge was actually
clipped by 80 units. Bottom-edge strokes also had no footer padding and could be
clipped by the document viewport.

The original browser regression fixture confirmed:

- right-boundary element mapped to document `x: 500..580` inside a 500-wide
  outer SVG and was clipped;
- the sketch artboard overhung the document viewport by exactly 80 units on the
  right;
- bottom-edge strokes extended beyond the document height.

Before-repair evidence is stored in
`.stagemind/coordinate-repair/before-boundary-touch.png` and
`before-solar-overlays.png`.

### Solutions compared

1. **Shift sketch content to x = 0**: removes the right overhang for default
   widths, but moves every existing sketch left by 80 units, breaks visual
   compatibility, misaligns the header gutter and still fails for sketches wider
   than the document.
2. **Scale sketch content to fit**: would change authored display scale and text
   metrics or require nonuniform scaling for mixed documents.
3. **Clip or clamp to local artboard**: forbidden because it silently drops
   valid authored geometry and does not make strokes visible.
4. **Expand the rendered viewport with explicit sketch framing** (selected):
   preserve the existing sketch content origin `(80, 40)` and all authored
   coordinates; reserve a right gutter of `80` and a footer of `40`; keep
   authored document width as the chart layout width; expand the rendered SVG
   width and viewBox only to `max(document.width, sketchWidth + 2 * gutter)` and
   expand sketch component height to `header + sketchHeight + footer`.
   - Uniform 1:1 mapping; no scaling.
   - Authored coordinates, validation bounds and schema stay unchanged.
   - Sketches wider than the document expand the rendered viewport explicitly.
   - Chart-only documents render byte-identically to before.
   - Charts in mixed documents keep their authored layout width and component
     content; only the outer viewport expands when a sketch requires it.
   - Visible strokes at all four validated sketch boundaries stay inside the
     rendered viewport.

Implementation lives only in `client/visual.js` `renderSketch()` and
`renderVisual()`: renderers may return `requiredWidth`, and sketch components
include header/footer framing. Spatial inspection reads the mounted DOM's
`viewBox`, `getCTM()` and `getScreenCTM()` rather than duplicating these layout
constants, so renderer and inspection coordinates stay consistent.

After-repair evidence:

- `objects-touching-boundaries` renders `660 x 280` with zero artboard overhang
  and no viewport-clipping diagnostic.
- `coordinate-boundary-repair` uses maximum-width strokes at all four edges and
  keeps all stroke-adjusted bounds inside the rendered viewport.
- `wide-sketch-document` (400-wide document, 700-wide sketch) renders
  `860 x 330` at uniform scale with no nonuniform scaling and no clipping.
- Spatial reports distinguish `document.authoredWidth` from the rendered
  `document.width`/`documentArtboard`.
- Actual audience stage fit was measured in Chromium at 1920x1080, 1280x720,
  1024x768, 1440x900 and 2560x1080 for a mixed counter/bar/sketch document:
  SVG remained fully contained, aspect ratio stayed uniform, no body/document
  overflow occurred, right-edge geometry remained visible, authored sketch
  transform stayed `translate(80,40)`, authored element coordinates were
  unchanged, and reduced-media rendering emitted no SMIL animation. Maximum
  width-constrained text shrinkage versus the old viewport was 11.1%
  (`1280/1440`) at 1024x768; 16:9/16:10 viewports were constrained by document
  height with about 4.1% shrink. The 24px test label still rendered at about
  19px height at the tightest viewport; no text overflow was observed.

## Coordinate systems and measurement

`scripts/canvas-studio/spatial.js` runs in the browser and uses native SVG DOM
geometry APIs:

- `getBBox()` for local element geometry
- `getCTM()` for local-to-document/artboard transforms
- `getScreenCTM()` for document-to-browser-viewport transforms
- `getComputedTextLength()` for text advance width where supported
- `DOMPoint` and `DOMMatrix` for transformed corners, centres and matrices
- `SVGGeometryElement.getTotalLength()`/`getPointAtLength()` for approximate
  sampled path proximity

Measurements wait for `document.fonts.ready` and two animation frames before
reading geometry. Reports record API availability, font readiness, sampling
frame and measured/approximate/unsupported confidence.

Coordinates:

- **Local**: element geometry in its own SVG user coordinate space from
  `getBBox()`.
- **Document / artboard**: SVG user coordinates after nested transforms,
  component vertical offsets and sketch framing. Stable under studio CSS zoom
  and pan.
- **Viewport**: browser viewport CSS pixels from `getScreenCTM()`, including
  studio CSS zoom/pan and browser viewport origin.

### Accuracy and approximations

- `getBBox()` excludes strokes, markers, filters and some text ink extents.
- Stroke extents use half-stroke bbox expansion; findings are marked
  `confidence: "approximate"`.
- Text metrics use `getBBox()` plus `getComputedTextLength()` where available.
  Text bbox measurements can vary slightly with CSS zoom/font hinting while
  non-text document geometry stays invariant.
- Bounding-box overlaps and containment are candidate warnings, not exact
  geometric intersections. Reports explicitly set `exactIntersection: false`
  and `exactShapeContainment: false`.
- Parent-child hierarchy relationships are excluded from collision checks.
- Text strictly contained by a larger shape is treated as likely intentional
  containment; partial overlaps remain warnings.
- Path proximity uses sampled path points (`128` samples) and is approximate.
- Animation trajectory, collision and separation results cover sampled
  timestamps only and are explicitly marked not mathematically guaranteed.

## Single-frame spatial report

Schema version 2 (`stagemind.canvas.spatial-inspection`) includes:

- `document` identity, revision, authored width, rendered width/height and
  artboards
- `coordinateSystem` for document, sketch and viewport spaces
- `measurement` method/API availability/readiness/confidence/limitations
- `animation` current sampled frame metadata
- `boundaryAnalysis` sketch artboard mapping and overhang evidence
- `components` measured component bounds
- `elements` local/document/viewport geometry, corners, centres, parent
  hierarchy, nearby objects, text metrics, sampled path geometry, stroke
  approximations, visibility records, confidence and limitations
- `relationships` parent-child, containment, candidate overlaps and nearby
  relations
- `diagnostics` named findings with evidence and confidence
- `availableSpace` content bounds and margins
- `freeSpace` approximate occupied regions, occupancy grid, candidate empty
  rectangles and suggested label regions
- `interaction` hit-testing and free-space method metadata

Diagnostics include `spatial.artboard-overflow`,
`spatial.transformed-group-overflow`, `spatial.viewport-clipping`,
`spatial.document-overflow`, `spatial.text-overflow`,
`spatial.text-text-overlap`, `spatial.text-object-overlap`,
`spatial.potential-object-interference`, `spatial.object-containment`,
`spatial.stroke-extent-overflow`, `spatial.measurement-unsupported` and the
resolved boundary-mismatch check.

## Multi-frame visual inspection

`measureSpatialTimeline(svg, document, options)` extends inspection beyond one
frame:

- Deterministic timestamps via `pauseAnimations()` + `setCurrentTime()`.
- Start, intermediate and final frames always included.
- Configurable bounded interval: `intervalMs` (clamped 25..5000 ms),
  `maxFrames` (2..64), default 250 ms and 24 frames; excessive samples are
  compressed deterministically across start..end.
- Best-effort restoration of original playback state/time.
- Sampling metadata: duration, requested/effective interval, sample times,
  compression flag and coverage note (`type: "sampled"`,
  `mathematicallyGuaranteed: false`).
- Per-element trajectory bounds and stroke-adjusted trajectory bounds.
- Centre-point displacement: initial/final, delta, total, max from initial and
  path length.
- Generic scale-origin displacement detection when an element's size/scale
  changes while its sampled centre moves.
- Time-indexed potential collisions across sampled frames.
- Text-to-object separation changes across frames, using signed bbox clearance
  and centre distance.
- Timeline finding codes:
  - `trajectory.sampled-coverage` (info)
  - `trajectory.scale-origin-displacement` (warning, candidate)
  - `trajectory.time-indexed-collision` (warning, candidate, sampled times)
  - `trajectory.text-object-separation-change` (info, candidate)

Timeline report type: `stagemind.canvas.spatial-timeline`, schema version 1.
A single sampled frame or sampled sequence is never presented as continuous
mathematical coverage.

## Explicit semantic expectations

`evaluateSpatialExpectations(timelineReport, expectations)` evaluates generic
data-driven expectations without scenario-specific rules:

- `element-centre-stable` - centre stays within tolerance of an explicit or
  first-sample reference.
- `element-path-proximity` - element centre stays within tolerance of a path's
  sampled geometry.
- `element-proximity` - label/target bbox gap and/or centre distance stays
  within thresholds.
- `text-clearance` - minimum signed bbox clearance to other elements meets a
  required threshold (negative means overlap).
- `elements-visible` - target elements remain visible with opacity and optional
  stroke/fill requirements across sampled frames.
- `elements-within-viewport` - target/all leaf geometry remains inside the
  document viewport across sampled frames.
- `element-path-progress` - projected progress along a sampled path, net
  signed/absolute progress, monotonicity and optional direction/progress
  thresholds. A proximity pass alone does not establish progress.
- `element-path-coverage` - minimum path coverage fraction from sampled
  progress bins with bounded interpolation between continuous consecutive
  samples; partial or complete traversal modes are explicit.
- `element-angular-displacement` - signed/absolute angle swept around a fixed
  point or reference element, with clockwise/counterclockwise direction in
  screen coordinates (x right, y down, increasing atan2 angle is visually
  clockwise).
- `element-direction-of-travel` - first-to-last sampled centre displacement
  along an explicit axis and expected sign.
- `element-motion-continuity` - maximum sampled step distance, speed or path
  fraction between consecutive frames; teleportation between valid sampled
  positions is rejected when it exceeds the configured step limit.
- `element-path-completion` (alias `element-traversal-completion`) - completion
  of a partial or complete traversal using coverage and progress thresholds.
- `element-scale-centre-stable` - centre stability while scale or size changes
  are actually present; returns unsupported when no scale/size change exists.

Expectations are data only. The generic engine contains no solar-system-specific
IDs or rules. Proximity (`element-path-proximity`) is preserved as a separate
measurement and cannot by itself establish orbital motion or traversal
completion. Negative regressions in `tests/spatial-semantic.test.ts` cover a
stationary object on a path, horizontal translation near an ellipse,
oscillation over a short path segment, wrong-direction travel, motion ending
before required coverage, teleportation between valid sample positions, and a
complete passing circular traversal.

### Solar-system regression

The original `02-animated-solar-system` fixture in
`scripts/canvas-playground.ts` remains unchanged. `tests/solar-system-inspection.ts`
derives its approved document and supplies explicit intended expectations.

Observed results (250 ms sampling, 11 frames across 2400 ms):

- **Automatically detected by generic inspection**: scale-origin displacement
  of `sun` (53.642 units centre movement across the sampled frames with scale
  animation), time-indexed collisions (including persistent
  `label-sun`/`orbit-inner` overlap and `orbit-inner`/`planet-earth` or Mars
  stroke/fill contact), text-to-object separation changes, geometry candidate
  overlaps and hollow-path containment candidates.
- **Explicit semantic expectations** (14 total, 6 passed / 8 failed):
  - Failed: `sun-centred-during-scaling` (53.642 > 1.5),
    `earth-path-progress` (net progress 0.033 < 0.3),
    `earth-path-coverage` (0.04 < 0.25),
    `earth-angular-displacement` (74.535 degrees < 90),
    `earth-traversal-completion` (coverage 0.04 < 0.95 and progress 0.033 <
    0.9), `label-sun-associated` (centre distance 87.416 > 60),
    `label-sun-readable-clearance` (-9.321 < 4 with `planet-earth`),
    `label-earth-readable-clearance` (3.764 < 4 with `orbit-outer`).
  - Passed: `earth-follows-orbital-path` proximity (max 0.175 units),
    `earth-direction-of-travel` (x positive, displacement 24),
    `earth-motion-continuity` (linear motion is continuous),
    `label-earth-associated`, `orbital-paths-visible`,
    `geometry-inside-viewport`.

This demonstrates both the original false positive and its correction: Earth
passes proximity (it is near the ellipse) and horizontal direction/continuity,
but fails separate progress, coverage, angular-displacement and traversal
completion expectations. The original fixture is unchanged.

### Collision classification

`measureSpatialScene` separates overlap categories and reports uncertainty
rather than claiming exact intersections:

- **Bounding-box overlap**: always recorded with `bboxOverlap: true` and
  `exactIntersection: false`.
- **Filled-region overlap**: tested with native `SVGGeometryElement.isPointInFill`
  at sampled points inside the bounding-box overlap. Result is
  `sample-confirmed`, `not-demonstrated`, `not-applicable`,
  `uncertain-text-geometry` or `unsupported`, never an exact continuous proof.
- **Stroke/path proximity**: samples geometry outlines with
  `getPointAtLength()` and tests native `isPointInStroke` / `isPointInFill`.
  `strokePathProximity` is `sample-contact`, `not-demonstrated`,
  `uncertain-text-geometry` or `unsupported`; stroke-through-fill contact is
  classified separately from confirmed interference because connectors and
  layering may be intentional.
- **Intentional containment**: only likely when the container has a visible
  filled region and native fill sampling confirms contained bbox samples.
  Hollow paths have `filledRegionContainment: "not-applicable"` and
  `intentionalContainment: false` for bbox containment.
- **Confirmed visible interference**: true only for sampled filled-region
  overlap or sampled stroke-to-stroke contact with visible paint; evidence and
  sampling uncertainty are retained, and `exactIntersection` stays `false`.
- **Uncertain/unsupported geometry**: text glyphs, unavailable native APIs and
  unsampled regions remain explicit uncertainty entries. Text overlap stays a
  candidate and is never marked confirmed.

Native fill/stroke classification adds `spatial.confirmed-visible-interference`
only for sampled-confirmed cases; `spatial.potential-object-interference`
retains the candidate finding with classification fields. Hollow elliptical
path containment (`hollow-ellipse-containment`) produces no confirmed
interference warning; overlapping filled rectangles (`filled-region-overlap`)
confirm sampled fill overlap. Timeline collisions retain sampled classification
fields (`geometryClassifications`, `confirmedVisibleInterference`,
`samplingBased`, `uncertainty`) and `mathematicallyGuaranteed: false`.

## Free space and hit testing

Read-only, explicitly approximate:

- `hitTestSpatialPoint(report, point, { space: "document" | "viewport" })`
  returns bounding-box candidate hits, top candidate, nearest-object distance,
  viewport-to-document conversion and approximation limitations. Groups are
  represented by leaf elements for point hits.
- `analyzeFreeSpace(report, { minimumClearance, cellSize, maxRegions, labelWidth, labelHeight })`
  maps occupied leaf regions, builds a conservative occupancy grid blocked by
  stroke-adjusted bounds expanded by minimum clearance, finds candidate
  maximal empty rectangles, calculates nearest-object distance per region and
  suggests label regions fitting a minimum rectangle.
- Studio exposes clearance input, occupied-region grid summary, candidate label
  regions and click-to-hit-test results in the Spatial Inspector.

All free-space and hit-testing results are marked approximate and do not modify
the drawing.

## Visual quality report

`buildVisualQualityReport(spatialReport, { timelineReport, expectationsReport, hitTest })`
produces `stagemind.canvas.visual-quality` schema version 1 containing:

- document/revision identity
- geometry findings and boundary violations
- potential collisions and candidate relationships
- sampled animation findings, sampling metadata and coverage guarantees
- scale-origin displacements, time-indexed collisions and separation changes
- semantic expectation failures and passed expectations
- available placement regions (approximate)
- severity counts and measurement confidence
- suggested corrective actions as plain data (`automatic: false`; no drawing
  modification)

## Closed-loop correction proposals

`scripts/canvas-studio/corrections.js` is a deterministic, bounded proposal
engine inside Canvas Studio. It never mutates the approved source drawing and
never auto-publishes.

Workflow:

1. Inspect the original mounted drawing and record the baseline quality report.
2. Generate bounded deterministic candidate patches (`maxCandidates <= 16`,
   bounded operations and iterations).
3. Simulate each candidate on an isolated replay session through
   `POST /api/studio/corrections/simulate`, which uses the existing
   `CanvasPlaygroundSession` / `createLiveCanvas.applyPatch` validated patch
   pipeline. Live state and history are untouched.
4. Mount the resulting candidate document offscreen, wait for fonts/layout and
   re-measure spatial geometry, timeline and quality.
5. Compare against baseline and reject regressions:
   - new boundary violations
   - new high-severity findings
   - element identity changes
   - semantic regressions and failed immutable expectations
   - stale base revision or changed production/session scope
   - repeated candidate documents or oscillation back to baseline
   - candidates with no measurable improvement
6. Rank survivors lexicographically (semantic constraints first, then
   introduced severity, resolved weighted severity, remaining severity,
   deterministic order) rather than one aggregate score.
7. Present before/after previews, resolved/introduced/remaining findings and an
   explanation for each proposal.
8. Require explicit operator acceptance into pending preview through
   `POST /api/studio/patch`; approve/reject/undo remain explicit operations.
   Undo rejects the pending preview (or undoes the approved revision if it was
   later approved).

Supported correction types:

- `label-repositioning` - bounded local clearance offsets or approximate
  suggested label regions for overlapping labels.
- `minimum-clearance-recovery` - label movement driven by text-clearance
  semantic failures.
- `viewport-containment` - shift simple elements inside document/sketch bounds
  using authored coordinate fields; groups/paths that cannot be safely updated
  remain unresolved.
- `scale-origin-stabilization` - where the existing schema can represent it by
  removing scale animation while preserving other animation fields (for
  example an opacity pulse). The schema has no transform-origin; centred
  scaling is documented as requiring a separate schema extension.
- `element-alignment` - simple horizontal/vertical centre alignment to a
  selected/reference element.

Generated candidate patch envelopes use `baseRevision`, unique `requestId` and
typed `ops` only. The machine-readable report
(`stagemind.canvas.correction-proposals`, schema version 1) contains baseline
identity/revision/scope/quality summary, candidate ops and simulation findings,
acceptance rejection reasons, resolved/introduced/remaining findings, ranking
keys, selected proposal, unresolved findings, operator decisions and explicit
limitations. `tests/spatial-corrections.test.ts` covers bounded generation,
all supported types, acceptance rules, stale revision/scope/identity rejection,
semantic and immutable constraints, repeated/oscillating candidates, ranking
and validated document output.

### Corrected solar-system example

`examples/corrected-solar-system.scenario.json` is a separate corrected example
derived and tested in `tests/solar-system-corrected.ts` /
`tests/solar-system-corrected.test.ts`; the original
`02-animated-solar-system` fixture is preserved unchanged.

The corrected example demonstrates:

- stationary Sun centre (0 sampled centre displacement) during an opacity-only
  pulse (opacity varies 0.82..1; no scale animation);
- genuine circular orbital traversal using a translated group pivot plus
  rotate animation (Earth path coverage 1.0, 360 degrees clockwise angular
  displacement, continuous sampled motion, completed traversal);
- readable Sun and Orbit labels with passing clearance and stable association
  expectations;
- zero boundary diagnostics and all 14 semantic expectations passing;
- before/after semantic inspection: original solar has 8 failed expectations
  (including proximity passing while progress/coverage/angular/completion
  fail), corrected example has 0 failed;
- screenshots: `.stagemind/spatial-browser/before-solar-semantic.png` and
  `after-solar-semantic.png`; reports:
  `solar-inspection-*.json` and `corrected-solar-inspection-*.json`.

Schema limitation documented rather than faked: existing animation supports
linear translate/opacity/rotate/scale around the SVG origin, not arbitrary
path-following or transform-origin. Circular orbital traversal is represented
with a translated rotating pivot; true elliptical path following and
orientation-preserving labels attached to a moving body would require a
separate schema extension (for example `path-follow` motion with explicit
anchor/orientation semantics). A static Earth label is intentionally omitted
rather than claiming unstable association.

## Studio UI and overlays

Separate `<svg id="spatial-overlay">` sibling to `#canvas-mount` with
`pointer-events: none`; never included in production drawing, measurements or
exported visuals. Independently toggleable overlays: bounding boxes, centres,
element IDs, coordinate rulers, collision highlights, overflow indicators and
selected object dimensions.

Additional read-only panels: Temporal inspection (interval + Run timeline),
Free space and hit testing (clearance, occupied grid, suggested regions, hit
test), Spatial report export and Visual quality report export. The Inspection
and correction panel adds Inspect drawing, Generate proposals, before/after
previews, proposal list, resolved/new/remaining findings, explanations, Accept
into pending preview, Reject proposal, Undo and correction report export. All
actions remain operator-driven; production stage routes are untouched.

## Fixtures and browser verification

`tests/spatial-fixtures.ts` contains 16 validated fixtures covering required
scenarios, coordinate boundary repair, wide sketches, hollow-ellipse
containment and filled-region overlap. Offline tests are in
`tests/spatial.test.ts`, `tests/spatial-semantic.test.ts`,
`tests/spatial-corrections.test.ts`, `tests/visual.test.ts` and
`tests/solar-system-corrected.test.ts`.

Real browser verification:

```sh
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs npm run canvas:spatial-check
```

It verifies all 16 fixtures, coordinate regression fixtures, multi-frame
sampling and compression, reduced motion, original and corrected solar
semantic expectations, before/after screenshots, overlays, hit-testing,
free-space, report exports, audience stage fit, the interactive correction
panel (inspect, generate, previews, reject, accept into pending, undo,
machine-readable correction report) and absence of page/console errors.

Evidence directory:

```text
.stagemind/spatial-browser/
.stagemind/coordinate-repair/
```

## Limitations and next steps

- Inspection and correction generation are read-only; proposals require
  explicit operator acceptance into pending preview and never auto-publish or
  directly mutate the approved source drawing.
- Bounding-box relationships and hit testing remain candidates, not exact shape
  intersections. Native fill/stroke classification uses sampled points/outlines
  and preserves uncertainty.
- Occupancy-grid free space and label regions are approximate.
- Text metrics depend on fonts/browser layout; offscreen candidate measurement
  can differ by subpixel amounts from the on-screen baseline, so finding
  identity comparison is based on code/target/time rather than exact overflow
  values.
- Stroke joins/caps/markers are approximate; sampled path distance is
  approximate.
- Timeline findings are sampled-frame findings; continuous trajectory coverage
  is not mathematically guaranteed. Trajectory scale-origin detection now
  distinguishes local size/scale changes from document-AABB changes caused by
  rotation without scaling.
- Schema extension proposed separately: explicit transform-origin for centred
  scale animation, and path-following motion with orientation/association
  semantics for elliptical orbits and moving labels.
- Future work: exact path/shape intersection, continuous animation bounds,
  text wrapping/fit diagnostics, semantic expectation authoring UI, and a
  read-only AI adapter consuming the quality report without drawing authority.
