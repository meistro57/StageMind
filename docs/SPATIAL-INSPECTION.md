# Spatial inspection in Canvas Studio

Canvas Studio includes a read-only geometry inspection layer for rendered live
sketch drawings. It measures the actual mounted SVG in the browser, reports
where elements exist in document and viewport coordinates, classifies spatial
relationships and diagnostics, and exports a versioned JSON report for future
AI tools. It does not modify drawings or production rendering.

## Coordinate systems and measurement

`scripts/canvas-studio/spatial.js` runs only in the browser and uses native SVG
DOM geometry APIs:

- `getBBox()` for local element geometry
- `getCTM()` for local-to-document/artboard transforms
- `getScreenCTM()` for document-to-browser-viewport transforms
- `getComputedTextLength()` for text advance width where supported
- `DOMPoint` and `DOMMatrix` for transformed corners, centres and matrices

Measurements wait for `document.fonts.ready` and two animation frames before
reading geometry. The report records API availability, font readiness, the
sampling frame and a measured/approximate/unsupported confidence summary.

### Coordinates

- **Local**: element geometry in its own SVG user coordinate space from
  `getBBox()`. For groups this is the child union before the group's own
  transform.
- **Document / artboard**: SVG user coordinates after nested transforms,
  component vertical offsets and `renderSketch()` translate offsets. These
  coordinates stay invariant under studio CSS zoom and pan.
- **Viewport**: browser viewport CSS pixels from `getScreenCTM()`, including
  studio CSS zoom/pan and browser viewport origin.

Document-space coordinates are stable under studio zoom and pan for non-text
geometry. Browser text layout can vary slightly with CSS zoom and font hinting;
text measurements are reported with that limitation.

### Accuracy and approximations

Measured values come from the browser's mounted SVG DOM. Known approximations
and limitations are explicit in the report:

- `getBBox()` excludes strokes, markers, filters and some text ink extents.
- Stroke extents are approximated by half-stroke expansion of the fill bounding
  box. Joins, caps and markers are not exact; findings using this are marked
  `confidence: "approximate"` and `spatial.stroke-extent-overflow` is separate
  from measured overflow.
- Text metrics use `getBBox()` plus `getComputedTextLength()` where available.
  The report records unavailable text advance measurements instead of inventing
  them.
- Bounding-box overlaps are candidate warnings. The report does not claim exact
  geometric intersection unless it is actually established.
- Parent-child hierarchy relationships are excluded from self-collision checks.
- Text inside a larger container shape is classified as likely intentional
  containment when the measured bounding box is strictly contained; partial
  overlaps remain candidate warnings.
- A single animation sample is never presented as the full trajectory.

## Production boundary investigation

`client/visual.js` `renderSketch()` wraps sketch elements in
`<g transform="translate(80,40)">` while the outer SVG uses the document width.
The browser-measured fixture `objects-touching-boundaries` confirms:

- A sketch component with default width equal to document width maps its
  artboard right edge to `documentWidth + 80`.
- The outer SVG uses `overflow: hidden`, so an element at the validated local
  right boundary maps to x `documentWidth..documentWidth+80` and is actually
  clipped by the outer SVG viewport.
- The left boundary maps to x `80` and the top boundary maps to y `40`, so
  those edges are not clipped by the document viewport.
- The bottom boundary maps exactly to the component bottom/document height, so
  half of a stroke at the bottom edge can extend outside (reported
  approximately by `spatial.stroke-extent-overflow`).

This is reported read-only as `spatial.sketch-viewport-mismatch` and in
`boundaryAnalysis`. No production rendering semantics were changed. A separate
architectural review should decide whether the renderer should reserve the
gutter from the sketch width, add horizontal padding, or render sketches inside
a nested viewport.

## Diagnostics

Named spatial finding codes:

- `spatial.sketch-viewport-mismatch` - sketch artboard overhang from renderer
  layout offsets (info; investigation finding)
- `spatial.artboard-overflow` - element outside its sketch artboard
- `spatial.transformed-group-overflow` - transformed group outside artboard
- `spatial.viewport-clipping` - element outside document viewport with confirmed
  SVG clipping
- `spatial.document-overflow` - element outside document artboard without
  confirmed SVG clipping
- `spatial.text-overflow` - text extends past available bounds
- `spatial.text-text-overlap` - candidate text-to-text bbox overlap
- `spatial.text-object-overlap` - candidate partial text/object bbox overlap
- `spatial.potential-object-interference` - candidate non-text bbox overlap
- `spatial.object-containment` - bbox containment candidate with intentional
  containment heuristic
- `spatial.stroke-extent-overflow` - approximate half-stroke extent overflow
- `spatial.measurement-unsupported` - native geometry API unavailable or threw

## Studio overlays and inspector

Overlays render in a separate `<svg id="spatial-overlay">` sibling to
`#canvas-mount`, with `pointer-events: none`. They do not enter the production
SVG, cannot intercept selection, are excluded from geometry measurements and
are never included in exported visuals or static gallery output.

Independently toggleable overlays:

- Bounding boxes
- Object centres
- Element IDs
- Coordinate rulers
- Collision highlights (candidate bbox overlaps)
- Overflow indicators
- Selected object dimensions

The Spatial Inspector shows selected element ID/type, local, transformed and
viewport coordinates, width/height, centre, parent hierarchy, artboard and
sketch edge distances, nearby objects, potential overlaps, containment,
text/stroke metrics, confidence and limitations.

Animation controls support pausing/resuming SMIL playback and deterministic
`pauseAnimations()` + `setCurrentTime()` sampling. The report always records
`trajectoryScope: "single-sampled-frame"` and a note that one frame is not the
complete animation trajectory.

## Machine-readable report

Export `spatial-report-<scenario>-<source>-r<revision>.json` from the Spatial
Report panel. Schema version 1, report type
`stagemind.canvas.spatial-inspection`, contains:

- `document` identity, revision, source, dimensions and artboards
- `coordinateSystem` for document, sketch and viewport spaces
- `measurement` method/API availability/readiness/confidence/limitations
- `animation` mode, sampling state and trajectory scope
- `boundaryAnalysis` sketch-to-viewport discrepancy evidence
- `components` measured component bounds
- `elements` local/document/viewport geometry, corners, centres, parents,
  nearby objects, text/stroke data, confidence and limitations
- `relationships` parent-child, containment, overlaps and nearby relations
- `diagnostics` named findings with evidence and confidence
- `availableSpace` content bounds and margins to the document artboard

A sample report from the solar-system browser verification is written to:

```text
.stagemind/spatial-browser/sample-spatial-report.json
```

## Fixtures and browser verification

`tests/spatial-fixtures.ts` contains validated fixtures for:

- overlapping labels
- rotated rectangles
- nested transformed groups
- oversized text
- objects touching boundaries
- intentional containment
- curved paths
- multiple components
- zoom and pan invariance
- animated crossings
- text/object partial overlap
- transformed group overflow

Offline tests (`tests/spatial.test.ts`) validate fixtures and rendering. Real
browser measurement tests use Playwright Chromium and run with:

```sh
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs npm run canvas:spatial-check
```

Results and screenshots are written under ignored paths:

```text
.stagemind/spatial-browser/
  results.json
  sample-spatial-report.json
  fixtures/<fixture>.json
  fixtures/<fixture>.png
  01-spatial-overlays-solar.png
  02-spatial-studio-diagnostics.png
```

## Limitations and future work

- Geometry is read-only; no automatic drawing corrections are implemented.
- Bounding-box relationships are candidates, not exact geometric intersection.
- Text measurement depends on system fonts and browser text layout.
- Stroke joins, caps, markers and filters are approximated or out of scope.
- The renderer boundary offset is reported, not changed. Any production layout
  fix requires separate evidence review.
- Future geometry inspection should add: exact path/curve intersection using
  browser-supported geometry or Path2D sampling, free-space region maps,
  hit-testing, text wrapping/fitting diagnostics, animation trajectory bounds
  across sampled frames, and an AI-facing tool adapter that reads the versioned
  report without granting drawing authority.
