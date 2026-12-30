# StageMind Workshop — Build a Cartridge

A self-paced, 16-lesson example production for Cartridge Studio and Node Composer (schema v1). The tutorial is itself a compiled and editable node graph, so learners can take it apart after following the exercises. It includes presenter notes, progressive-text visuals, a trusted Living World and an original short non-musical SFX click. No paid-provider calls or external assets are required.

## Start the workshop

From the StageMind repository:

```sh
mkdir -p ~/.stagemind/productions
cp -R examples/productions/stagemind-workshop ~/.stagemind/productions/
npm run stage
```

If that production ID already exists, do not overwrite it while active; import as a new ID instead. For a portable file, use Studio Export or Director cartridge export after installing the example. A supplied `.stagemind` file can also be imported via Director's Productions workspace and installed after preview/preflight.

1. Open `http://127.0.0.1:3000/director`. In **Productions**, select **StageMind Workshop — Build a Cartridge**, run Preflight and explicitly Activate.
2. Open `http://127.0.0.1:3000/stage` for the lessons; keep Director handy for the private notes and manual navigation.
3. Open `http://127.0.0.1:3000/studio` in a separate tab. Make a new conventional practice draft, then a second graph practice draft when prompted. Never edit the active tutorial directly.
4. Follow each lesson at your own pace. Use Director Next/Previous. The nominal scene duration is 45 seconds, but all workshop lessons use manual advance.
5. To inspect the tutorial's own graph, choose **Edit cartridge** in Studio, select `stagemind-workshop`, duplicate as new, open **Node Composer**, then Fit or zoom/pan. Graph positions are for editing only; flow edges determine scene order.

## Lesson sequence

- 01–07: the three workspaces, a conventional draft, scene editing, assets/timeline, offline AI configuration and rehearsal.
- 08–13: create a graph, wire a second scene, attach visual/world/audio nodes, validate and compile.
- 14–16: export/import, publish/activate, and modify a duplicate of the tutorial.

The graph contains 36 nodes and 35 typed edges across 16 manually advanced scenes. The World and Audio nodes are real attachments, not simulated controls. The local audio fixture can be imported into a separate practice draft from `examples/productions/stagemind-workshop/media/audio/workshop-click.wav`.

## Boundaries and verification

Graph schema v1 is a linear Start → Scene(s) → End chain, not a branching runtime. Studio is isolated from the active audience show; compile and publish are not activation. Graph-owned scene and timeline fields are locked; edit them through the graph. Studio preview does not claim live audio playback. Offline AI simulation is not a live provider.

The original production was compiled with the repository's actual `compileNodeGraph`, checked by `validateNodeGraphCompilation` and passed `preflightProduction` with its local asset. Browser, physical projector and speaker acceptance remain owner-run. Consult [CARTRIDGE-STUDIO.md](CARTRIDGE-STUDIO.md), [NODE-COMPOSER.md](NODE-COMPOSER.md) and [PRODUCTION-FORMAT.md](PRODUCTION-FORMAT.md).
