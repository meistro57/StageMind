# StageMind Workshop — Build a Cartridge

A self-paced, 19-lesson example production for Cartridge Studio and Node Composer (schema v1), including the **Awakening Minds three-scene practice project**. The tutorial is itself a compiled and editable node graph, so learners can take it apart after following the exercises. It includes presenter notes, progressive-text and node-link visuals, trusted Living Worlds (`cosmic-gravity` and `emergent-network`), and original procedural offline audio fixtures. No paid-provider calls or external assets are required.

## Start the workshop

From the StageMind repository:

```sh
mkdir -p ~/.stagemind/productions
cp -R examples/productions/stagemind-workshop ~/.stagemind/productions/
cp -R examples/productions/awakening-minds-practice ~/.stagemind/productions/
npm run stage
```

If either production ID already exists, do not overwrite it while active; import as a new ID instead. For a portable file, use Studio Export or Director cartridge export after installing the example. A supplied `.stagemind` file can also be imported via Director's Productions workspace and installed after preview/preflight.

1. Open `http://127.0.0.1:3000/director`. In **Productions**, select **StageMind Workshop — Build a Cartridge**, run Preflight and explicitly Activate.
2. Open `http://127.0.0.1:3000/stage` for the lessons; keep Director handy for the private notes and manual navigation.
3. Open `http://127.0.0.1:3000/studio` in a separate tab. On first visit you can take the optional **5-step Guided tour** or open **Help & shortcuts** in the top bar. Set **Show title** and **Production ID** right in the Studio header when creating practice drafts. Never edit the active tutorial directly.
4. Follow each lesson at your own pace. Use Director Next/Previous. The nominal scene duration is 45 seconds, but all workshop lessons use manual advance.
5. To inspect the tutorial's own graph, choose **Edit cartridge** in Studio, select `stagemind-workshop`, duplicate as new, open **Node Composer**, then click **Fit** (`F`) or use the node filter + **Center** to inspect any lesson. Graph positions are for editing only; flow edges determine scene order.

## Lesson sequence

- **01–07**: the three workspaces, a conventional draft, scene editing, assets/timeline, offline AI configuration and private rehearsal.
- **08–13**: create a node graph, wire a second scene with color-coded typed ports (`Flow`, `Visual`, `World`, `Audio`), click/drag wiring, select and disconnect wires directly on the canvas, run **Tidy** / **Fit**, review actionable validation fix hints, and click **Compile & save**.
- **14–16**: export/import (private vs sanitized), publish/activate, and modify a duplicate of the tutorial.
- **17–19 (Awakening Minds three-scene practice project)**:
  - **17 — Scene 1 (`spark`, "The Spark of Curiosity")**: create a fresh graph draft, author a 3-step `progressive-text` visual, and attach an opening SFX chime via the Assets tab.
  - **18 — Scene 2 (`connection`, "Connected Thinking")**: wire a second Scene into the amber Flow chain, attach the trusted `emergent-network` Living World (`constellation` preset) to the violet World port, and attach a looping ambient bed to the green Audio port.
  - **19 — Scene 3 (`awakening`, "Awakening Together")**: add a third Scene with a `node-link` visual (`Curiosity → Connection → Awakening`), run **Tidy**, **Fit**, **Validate & preview**, and **Compile & save**, export and re-import a sanitized `.stagemind` cartridge, and compare against the reference build.

The expanded workshop graph contains 43 nodes and 42 typed edges across 19 manually advanced scenes.

## Awakening Minds reference practice cartridge

`examples/productions/awakening-minds-practice/` ships as a ready-to-study compiled & editable 3-scene reference cartridge (`11 nodes`, `10 typed edges`, `3 scenes`: `spark`, `connection`, `awakening`) with original procedural WAV fixtures (`media/audio/awakening-chime.wav` and `media/audio/awakening-pulse.wav`) and director-only graph/node/scene private notes so learners can compare their build and test private vs sanitized `.stagemind` round-trips offline.

## Boundaries and verification

Graph schema v1 is a linear Start → Scene(s) → End chain, not a branching runtime. Studio is isolated from the active audience show; compile and publish are not activation. Graph-owned scene and timeline fields are locked in Cartridge workspace; edit them through Node Composer. Importing an audio asset preserves unsaved in-memory graph edits. Studio preview does not claim live audio playback. Offline AI simulation is not a live provider.

Both `stagemind-workshop` and `awakening-minds-practice` were compiled with the repository's actual `compileNodeGraph`, checked by `validateNodeGraphCompilation`, passed `preflightProduction` with their local assets, and verified offline in loopback Chromium across all 19 Workshop lessons, all 3 Awakening Minds scenes, Studio/Composer previews, normal & reduced-motion rendering, and 1280×720 / 1920×1080 projector contrast checks (see `docs/creator-experience-browser-evidence.json`, `docs/stage-visibility-browser-evidence.json`, and [STAGE-VISIBILITY.md](STAGE-VISIBILITY.md)). Physical projector and speaker acceptance remain owner-run. Consult [CARTRIDGE-STUDIO.md](CARTRIDGE-STUDIO.md), [NODE-COMPOSER.md](NODE-COMPOSER.md) and [PRODUCTION-FORMAT.md](PRODUCTION-FORMAT.md).
