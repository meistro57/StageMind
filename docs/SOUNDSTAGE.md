# Living Soundstage (Mission 025)

Status: implemented and verified offline on 2026-12-23. Version 0.12.0.
No paid API call, microphone acquisition, physical HDMI/PipeWire measurement
or live GPT-Live session was performed by the automated checks.

## 1. What shipped

### Four-channel audio mixer

`client/audio-mixer.js` implements independent **voice**, **narration**,
**music** and **sfx** buses with:

- master volume, master mute and a separate emergency master mute;
- per-channel gain, mute and solo (solo silences every non-solo channel);
- peak/RMS meters per channel and post-fader master peak/RMS;
- clipping detection per channel and on the master bus;
- mixer preset serialization, recall and application (emergency mute is safety
  state and survives preset recall);
- deterministic fade curves (`linear`, `equal-power`, `exponential`) and
  crossfade gain helpers.

`createAudioMixGraph` also exposes optional Web Audio analyser metering
(`sampleMeters`) while remaining compatible with minimal/injected contexts.
The mixer plan is shared by the audience Stage, the Director Soundstage
workspace and the Voice Diagnostics Lab. The AudioWorklet engine accepts a
shared output gain (`setGain`) so the voice bus applies the mixer without
changing PCM streaming, prebuffering, ordering or fallback behaviour.

### Intelligent music ducking

`createDuckingController` (shared by the mixer plan) reduces only the music bus
when measured/observed speech crosses the configurable threshold. It provides
adjustable depth, threshold (dBFS), attack, hold and release, and is driven by
wall-clock milliseconds and measured speech levels, never by animation frames.
Speech sources are actual narration playback and active/playing GPT-Live
speech (with engine peak when available). Music recovers smoothly without
abrupt jumps or pumping.

### Cinematic transitions and cues

`client/stage.js` consumes the active production's audience-safe audio plan and
plays scene audio through a dedicated show-audio engine:

- seamless looping beds (`loop` default true);
- crossfades and fades with per-scene/asset/default durations and curves;
- scene-specific atmosphere assignments by stable scene id;
- persistent background music across selected scenes;
- music-only intermission scenes (narration and SFX cues suppressed);
- sound effects synchronised on scene entry, scene exit, visual change
  (`syncTo` a visual document id) or manual Director trigger;
- timed cues with `offsetMs` scheduled on wall-clock timers, independent of
  visual frame rate.

Scene transitions only operate on the music/SFX buses. They never stop live
speech and do not cancel narration except the explicit music-only intermission
rule. STOP/blackout/mute close the shared sound permission gate.
Clearing STOP, emergency master mute or the Soundstage stop-all does not
automatically resume audio in the same scene.

### Director Soundstage workspace

Director Workspace 07 (`client/director.html`, `client/soundstage.js`) is a
honey-themed audio workspace containing a four-channel mixer, master meter and
clipping indicators, audio asset browser, local audio import (local preview
plus packaging into a production media asset), single-element track preview,
loop controls, scene assignment, crossfade controls, ducking controls, mixer
preset save/recall and manual cue triggers. Preview is explicitly separated
from show playback: the Director preview never auto-plays show cues and never
claims show-audio ownership.

### Cartridge and production schema

`server/production.ts` validates a backward-compatible optional `audio` block:

```json
{
  "audio": {
    "assets": [
      { "id": "midnight-honey", "file": "media/audio/midnight-honey.wav", "kind": "music", "loop": true, "volume": 0.55 }
    ],
    "mixer": {
      "master": { "gain": 0.9, "muted": false },
      "channels": { "voice": { "gain": 1 }, "narration": { "gain": 0.9 }, "music": { "gain": 0.65 }, "sfx": { "gain": 0.8 } },
      "ducking": { "enabled": true, "depth": 0.25, "thresholdDb": -35, "attackMs": 70, "holdMs": 250, "releaseMs": 700 },
      "transitions": { "durationMs": 1200, "crossfadeMs": 1600, "curve": "equal-power" }
    },
    "presets": [{ "name": "Living Soundstage" }],
    "scenes": { "midnight-honey": { "music": "midnight-honey", "persistent": true, "loop": true } },
    "cues": [{ "id": "hive-chime-cue", "asset": "honey-chime", "channel": "sfx", "sceneId": "living-hive", "trigger": "visual", "syncTo": "living-hive-visual" }],
    "transitions": { "durationMs": 1200, "crossfadeMs": 1600, "curve": "equal-power" }
  }
}
```

Scenes may also carry an inline `audio` assignment. Asset files must be safe
relative paths with a supported browser audio extension (`.wav`, `.mp3`,
`.m4a`, `.ogg`, `.opus`, `.aac`, `.flac`), must exist under the production
directory and are packaged into `.stagemind` cartridges (including assets that
were only declared in `audio.assets[]`). Scene assignments and cues refer to
assets by safe id, never by filesystem path. Unknown assets/scenes/visuals,
duplicate ids and escapes fail preflight with named findings. Manifests without
an `audio` block behave exactly as before.

Local audio import (`POST /api/production/audio/import`) writes the file under
`media/audio/` with a sanitized basename, adds an asset entry, bumps the
production revision, validates preflight and refreshes the active audio plan
without moving the live deck. Audio plan edits (`POST /api/production/audio/save`)
are expected-revision fenced.

### Demonstration cartridge

`examples/productions/living-soundstage/` is an offline demonstration cartridge
of the same name. It includes original procedural 24 kHz mono 16-bit WAV
fixtures generated by `scripts/generate-living-soundstage-audio.ts`:

- **Midnight Honey** — warm slow pad, persistent across the opening scenes;
- **Gravity Well** — deep pulse with a timed low impact SFX;
- **Living Hive** — pentatonic arpeggio with a visual-synchronised chime;
- **Beyond the Known** — airy closing atmosphere with a rising swell.

It also demonstrates a music-only intermission, two mixer presets, a 65% music
bus with SFX bus, smooth equal-power crossfades and scene assignments.
Replace the files in `media/audio/` with produced tracks (keeping filenames or
updating `audio.assets[].file` and `media`) to swap in professional audio.

### Safety and duplicate playback

- The Director STOP latch is unchanged in the stage reducer.
- The Soundstage holder latches an **emergency master mute** server-side and
  broadcasts a fixed `audio-command` verb. Clearing it never auto-resumes.
- Show audio ownership is a server-side lease (`/api/stage/audio/owner`). A
  new Stage window claims ownership; the previous window receives
  `audio-owner` and yields/stops instead of double-playing.
- The Director preview uses one local preview element and never claims show
  ownership.
- Scene audio transitions do not interrupt GPT-Live live speech; music-only
  intermissions suppress narration and SFX cues.
- Production audio is served by safe asset id from the active production
  directory only (`GET /api/stage/production/audio/<assetId>`), with
  `cache-control: no-store` and no path input from the client.

## 2. Measurements before and after

Mission 024 audio-integrity evidence was re-checked before and after this
mission. `npm run audio:soundstage-check` compares the current offline harness
against `docs/audio-integrity-evidence.json`:

| Scenario | Before ring underruns / startup | After ring underruns / startup |
| --- | --- | --- |
| jitter-180ms | 0 / 241.5 ms | 0 / 241.5 ms |
| burst-duplicate-delay | 0 / 280 ms | 0 / 280 ms |
| heavy-render-stalls | 0 / 257 ms | 0 / 257 ms |
| extreme-jitter-recovery | 2 / 559.5 ms | 2 / 559.5 ms |

Result: identical (no playback regression from the mixer integration).

Mission 025 mixer/ducking benchmark on this offline environment (Node
`performance.now()`, 50,000 operations combining ducking envelope update,
music-bus gain application, meter update and effective-gain reads):

- 31.388 ms total, **0.628 µs per operation**, ~1.59 million operations/second.
- Deterministic envelope conformance: attack 0 → 0.5 → 1.0, hold stays 1.0,
  release mid 0.5 → 0.0; full duck gain 0.25 at depth 0.25.
- Fade midpoints: linear 0.5, equal-power √½ ≈ 0.7071, exponential ≈ 0.269.

Full evidence: `docs/soundstage-evidence.json`.

## 3. Automated verification

- `npm run typecheck` — clean.
- `npm test` — 881 tests: 877 passing, 4 expected fixture/live-bridge skips,
  zero failures.
- `tests/soundstage.test.ts` — mixer channels/master/emergency mute, meters and
  clipping, fade curves and presets, ducking threshold/attack/hold/release,
  production audio preflight (valid, legacy, missing, escape, bad extension,
  unknown references, inline assignments), cartridge audio packaging/import,
  demo cartridge WAV validation, Soundstage holder, stage HTTP audio plan/asset/
  control/ownership routes, production audio import/save/stale revision,
  workspace HTML/JS contract and static module serving.
- `tests/stage-client.test.ts` — boots the shipped `client/stage.js` in
  `node:vm` with a DOM stub and verifies audio-plan subscription, preparation
  not auto-starting sound, scene music start/crossfade, STOP and emergency
  master mute silence with no auto-resume, and duplicate-window yield.
- `npm run audio:integrity` — deterministic; unchanged from Mission 024.
- `npm run audio:soundstage-check` — writes `docs/soundstage-evidence.json`.
- `scripts/soundstage-browser-check.ts` — Playwright/Chromium check for the
  Director workspace, scene/safety playback and duplicate-window handoff.

## 4. Browser verification evidence and pending owner acceptance

This offline development environment has no Playwright/Chromium runtime, so
the Playwright script was not executed here. Browser-equivalent evidence was
produced by the `node:vm` Stage client test and real loopback HTTP tests above;
see `docs/soundstage-browser-evidence.json` for the recorded limitation. On a
machine with Playwright:

```sh
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/soundstage-browser-check.ts
```

Pending owner-run physical acceptance:

- Listen to the Living Soundstage demo through the venue laptop's real browser
  and HDMI/PipeWire output, including ducking under real narration/GPT-Live
  speech and clipping meter behaviour.
- Confirm the Director preview and Stage automatic playback do not duplicate on
  the physical audio device.
- Re-run the Mission 024 Voice Diagnostics Lab physical checks after the mixer
  integration.
