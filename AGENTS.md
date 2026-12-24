# AGENTS.md

StageMind is a local-first presentation stage: a Node server holds the show state, browser clients render the audience stage, director console, pocket remote and voice bench, and optional local narration/music play from the audience laptop. TypeScript runs directly with Node 24, with no build step.

## Commands

```sh
npm ci
npm run stage          # loopback stage + director on 127.0.0.1:3000
npm run stage:lan      # LAN bind; DIRECTOR_TOKEN is mandatory
npm run stage:adhoc    # laptop-hosted hotspot bind (needs scripts/ad-hoc-hotspot.sh)
npm run dev            # voice bench, reads .env if present
npm run typecheck      # tsc --noEmit
npm test               # offline Node test runner over tests/**/*.test.ts
npm run check          # typecheck + tests
node scripts/precommit-check.mjs   # run after staging, before commit
```

The suite binds test servers to a LAN address to prove remote auth. If that address is not assigned locally, set one of this machine's addresses:

```sh
STAGEMIND_TEST_LAN_IP=10.0.0.151 npm test
```

Android (only when touching `android/`):

```sh
cd android && ./gradlew --no-daemon assembleDebug
```

CI builds the debug APK only; it does not sign or publish.

## Architecture and data flow

```
phone (/remote) ─┐
director (/director) ─┼─ HTTP commands ─> server/stage.ts transition()
stage (/stage) <── SSE (/api/stage/events) ── one server-held StageState
```

- `server/index.ts` composes the process: settings, deck, stage, music, witness/admission, pairing, context gateway, continuity, production runtime, cartridge, rehearsal and the update manager.
- `server/http.ts` owns Phase 1 voice routes and the shared Host/Origin gates. It delegates to `server/stage-http.ts`, then `server/remote.ts`, then the health/update handler.
- `server/stage.ts` is a pure reducer. `transition(state, deck, command)` is the only legal set of moves. Refusals return the identical state object and do not bump `revision`.
- `server/stage-http.ts` owns stage routes, deck loading, narration/music serving and the audience view. `server/remote.ts` is the paired-phone surface and reuses the same stage object.
- `server/events.ts` is the single place that decides audience visibility. `AUDIENCE_VISIBLE` is an exhaustive allow-list: a new event type fails to compile until classified. Notes are director-only.
- `server/auth.ts`: loopback is trusted as director; non-loopback needs a constant-time bearer token. An unset token refuses remote access rather than degrading to open.
- `server/pairing.ts`: in-memory one-time codes, SHA-256 digests, HttpOnly `sm_remote` cookie. Pairing does not survive restart by design; see `docs/PAIRING-CONTINUITY.md`.
- `server/context-bridge.ts` + `server/presentation-plan.ts`: private-mode, read-only recall and live plan briefing. The browser never receives the bridge URL or credential.
- `server/continuity.ts` + `server/context-contract.ts` + `server/checkpoint-store.ts` + `server/context-builder.ts`: opt-in provider-independent checkpoints, bounded rehydration and handoff. Continuity reads the live stage; it never applies commands. Retention is off by default. See `docs/CONTINUITY.md`.
- `server/rollover.ts`: optional, operator-armed continuous-voice policy above continuity. Default off; it reuses the open microphone and never reconnects after manual disconnect, STOP, mute, mode change, production switch, consent revocation or terminal error.
- `server/audio-state.ts`: audience-document audio readiness reports (locked/armed/playing/blocked). Director-only SSE event; used to show actionable audio status.
- `server/production.ts` + `server/production-runtime.ts` + `server/production-http.ts`: production cartridge loading, preflight, activation, stable scene ids, inline visual documents and dynamic remote layouts. User productions live outside the checkout (`PRODUCTIONS_DIR`, default `~/.stagemind/productions`).
- `server/cartridge.ts` + `server/cartridge-http.ts`: secure portable `.stagemind` ZIP import/export, staging, checksums, conflict choices, backup/rollback and private-content sanitization. Uses `yauzl`/`yazl`, never shell extraction.
- `server/live-visual.ts` + `server/live-canvas-http.ts`: StageMind-owned live sketch documents, exact-revision pending/approved state, direct mode, opt-in Live Sketch runtime/control state (start/pause/resume/speed/finish/exit), bounded undo, revision/epoch/generation fencing and request replay rejection.
- `client/live-sketch.js`: pure deterministic progressive-reveal planner and bounded audience-stage queue/fence engine used by `client/stage.js`; commits only animate approved patches, final frames match canonical `renderVisual` output, and STOP/blackout/mode/production/generation changes cancel or settle without replay.
- `server/rehearsal.ts` + `server/rehearsal-http.ts`: director rehearsal drafts (notes, corrections, approved-visual captures, local narration audio) stored on disk keyed by production ID and revision, plus accepted-only reassemble into a staged, preflighted new revision with backup. `REHEARSAL_DIR` overrides `.stagemind/rehearsal`. See `docs/REHEARSAL-STUDIO.md`.
- `server/show-tools.ts`: closed, typed AI show-tool surface including `read_live_canvas` and `canvas-patch`, plus the authoritative registry/dispatcher with session-scoped grants, strict argument validation, bounded results, replay rejection, scope/generation fencing and STOP/revocation enforcement. Director opt-in via `/api/show/ai`; same reducer as human control; STOP and private/mute/blackout are not AI actions. `server/ai-conversation.ts`, `server/conversation-simulator.ts`, `server/ollama-provider.ts` and `server/remote-text-provider.ts` implement Canvas Studio conversation adapters; `server/live-voice-tools.ts` implements the mocked-verified GPT-Live Responses tool path. See `docs/CONVERSATIONAL-CANVAS.md`.
- `server/visual.ts` + `server/canvas.ts` + `client/visual.js`: versioned declarative visual schema, deterministic SVG renderer, reveal-step canvas state and the bounded `sketch` primitive set.
- `server/production-conversation.ts` + `server/production-conversation-http.ts` + `server/production-canvas-memory.ts` + `server/live-speech.ts`: production Director conversational canvas wired to the single production `liveCanvas`, `showToolRegistry`, stage reducer and production runtime, with visual memory save/restore-into-pending and explicit speech output ownership (`off`/`director`/`stage`) via targeted `live-speech` SSE frames. Production routes are director-gated under `/api/live-canvas/conversation/*` and `/api/live-canvas/memory*`; development `/api/studio/*` routes never mount on the production server.
- `server/gpt-live-session.ts`: server-side GPT-Live WebSocket session (`wss://api.openai.com/v1/live/sessions`) wired to the shared show-tool registry and Canvas Studio controller, with typed input, explicitly enabled PCM16 microphone input (`session.input_audio.append`), correlated tool results, progressive spoken output, rollover/termination fencing, usage and estimated cost. Working-draft (pending) inspection is explicitly Director-authorized and refuses otherwise; stale revision inspections are rejected. Pending drafts keep bounded revision history and undo without publishing.
- `server/audio-input.ts` + `client/microphone-capture.js` + `client/pcm-capture.worklet.js`: bounded 24 kHz mono PCM16 microphone capture, gain/mute/device/permission handling, energy VAD and barge-in, packet timing/duplicate rejection and full-duplex microphone diagnostics. The Director Conversation workspace exposes the panel; capture opens only explicitly and stops on STOP/mute/blackout/Private/disconnect. See `docs/FULL-DUPLEX.md`.
- `server/visual-memory.ts`: opt-in local approved-drawing visual history (`VISUAL_MEMORY_ENABLED=1`, `VISUAL_MEMORY_DIR` default `.stagemind/visual-memory`) with local atomic JSON persistence, production/revision isolation, schema-validated pending-only restores, thumbnails/search in Canvas Studio and conversational save/remember/compare/restore commands. No Redis/Qdrant/Hive required; never auto-restores drafts or overwrites approved drawings.
- `server/ai-conversation.ts` reconciles element/selection/recent references against the authoritative canvas before every model turn and after every tool result, invalidates stale references (including reused IDs) and keeps historical drawings separate from current state.
- Live canvas is in-memory only. Approved canvas survives provider rollover in the same production epoch but not a server restart. Pending drafts are director-only; STOP blocks patch/approve/undo; the remote may only request Clear.
- `server/updater.ts` / `server/update-*`: the server never runs git, npm or a shell. It queues a request; a separate unprivileged updater consumes it.
- `client/app.js` is the live voice bench. `client/stage.js`, `client/director.js`, `client/remote.js` are the presentation clients. `client/deck.json` is the example deck; `DECK_PATH` overrides it. `examples/productions/` contains two copyable production cartridges.
- `narration/` and audio files are gitignored private assets. The stage works without them. `NARRATION_DIR` overrides the directory. A production scene may carry `narration: { script, audio, audioState }`; preflight validates `audio` as an asset, and rehearsal sets `audioState` to `stale`/`missing` on script edits and `current` on replacement.

## Security and invariants

- Default bind is loopback. Any non-loopback `HOST` requires `DIRECTOR_TOKEN` (>=16 chars) or the server refuses to start.
- Speaker notes must never reach the audience view or the audience SSE stream. `audienceView()` has no notes field; the bus enforces the event allow-list.
- STOP is atomic and latched: it sets `stopped`, `blackout` and `muted` in one revision. Every other command is refused until `clear-emergency`. Clearing does not resume audio.
- Audience music reports require an admitted browser and a witness credential. A witness may describe the bed, never command it. See `server/witness.ts` and `server/audience-admission.ts`.
- Pairing and admission are server-side records; ignore a client claim that it is the audience or a director without checking the server record.
- Continuity must never persist credentials, raw audio, private-mode material into public output, or write to shared Hive memory. Meeting notes require explicit consent.
- The provider conversation identity does not persist across sessions. A resumed session receives one local briefing; do not claim provider memory continuity.
- No automatic reconnect, provider spend or microphone reopening. Manual Resume only arms the next briefing; continuous-voice rollover requires explicit director consent and reuses the already-open microphone.
- Audience audio preparation is a gesture in the audience document itself. A director click in another window cannot grant playback; report what the audience document observed, never a guessed ready state.
- Production notes, briefings and scene `notes` stay director-only. The remote layout and `/api/stage/visual/<id>` payload must contain no notes, briefing or director material. Fixed STOP/mute/blackout remain outside production layouts.
- Reassemble is not activation: it applies accepted items only, stages and preflights the new revision, installs with a backup, and never activates, moves a slide or clears STOP. When the source production is active, a new ID is mandatory. Rehearsal drafts are keyed by production+revision, not by session.

## Testing conventions

- Tests are TypeScript files under `tests/`, run directly by `node --test`. Import server modules with the `.ts` extension.
- The suite is offline: provider calls, bridge calls and Qdrant calls are injected or stubbed. Never add a test that can spend money or require the network.
- Prefer pure functions and injected dependencies. The stage, music, continuity, context builder and checkpoint store are all testable without a socket.
- HTTP tests start a real server on an ephemeral port and use `fetch`; include an exact `origin` header on POSTs.
- `tests/app-*.test.ts` and `tests/continuity-browser.test.ts` run the shipped `client/app.js` inside `node:vm` with a DOM stub. Append a `globalThis.__bench = { ... }` export in the test when you need to reach lexical state; do not add test-only exports to `client/app.js`.
- Fake native audio fixtures may produce a named skip on a clean clone. That is expected.
- After changing behavior, run `npm run check`, then run the narrow test file while iterating.

## Git and review workflow

This repository has a documented one-writer-per-branch rule after a real contamination incident. Read `docs/ENGINEERING-RULES.md` before committing.

- Stage explicit paths. Never `git add -A` or `git add .`.
- Run `git status --short --branch` and `git diff --cached --stat` before committing. The stat must contain only paths you touched.
- Use per-command identity if an identity is needed; do not set global git config.
- `scripts/precommit-check.mjs` refuses a staged set spanning multiple lanes unless the commit message contains an exact `lanes: ...` line. New paths under `server/` or `tests/` must be claimed in the lane table or the check fails closed.
- Preserve evidence. Do not `git reset --hard`, `git clean -fd` or force-push to recover from a bad commit.
- Do not push unless asked.

## Gotchas

- `package.json` uses ESM (`"type": "module"`), so imports include `.ts`; there is no bundler or compile output.
- `npm run dev`/`stage` use `node --env-file-if-exists=.env`; `npm test` does not load `.env`. Tests pass explicit env objects.
- `server/index.ts` route wrappers: `handleRemoteRoute` returns `{ handled }`, which is always truthy. Always test `.handled`, not the object.
- `client/director.html` must keep the `<!-- operator-chrome -->` marker; `decorateOperatorHtml` throws without it.
- The audience page must never load `director.js` or show the version badge; tests assert this.
- `client/deck.json` changes require a server restart. Deck loading validates shape and strips unknown keys.
- Music is a side-channel belief held outside `StageState` in `createMusicHolder`. Do not add a `music` case to the stage reducer; it would put unobservable browser state inside the deterministic table.
- Continuity store default is `.stagemind/checkpoints` relative to the repository, gitignored. Use `CONTEXT_STORE_DIR` to move it. Files are `0600`, atomic rename, and corrupt files are quarantined as `*.corrupt-<timestamp>`.
- Context budgets are character based and labelled as estimates. Do not present `estimatedTokens` as a provider tokenizer count.
- Environment variables that matter: `PORT`, `HOST`, `DIRECTOR_TOKEN`, `OPENAI_API_KEY`, `OPENAI_LIVE_MODEL`, `OPENAI_LIVE_VOICE`, `OPENAI_LIVE_SPEECH_EAGERNESS`, `OPENAI_CONVERSATION_MODE` (`guide`/`eli`), `OPENAI_BACKEND_MODEL`, `MAX_SESSION_SECONDS`, `MAX_SESSION_REAPER`, `IDLE_TIMEOUT_SECONDS`, `DECK_PATH`, `NARRATION_DIR`, `HOTSPOT_MODE`, `HOTSPOT_HOST`, `ELI_CONTEXT_ENABLED`, `ELI_BRIDGE_URL`, `ELI_BRIDGE_TOKEN`, `ELI_CONTEXT_COLLECTIONS`, `ELI_PLAN_NOTES`, `CONTEXT_RETENTION`, `CONTEXT_STORE_DIR`, `CONTEXT_BUDGET_CHARS`, `CONTEXT_QDRANT_URL`, `CONTEXT_QDRANT_COLLECTION`, `CONTEXT_QDRANT_API_KEY`, `PRODUCTIONS_DIR`, `OLLAMA_HOST`, `OLLAMA_MODEL`, `OLLAMA_NUM_CTX`, `OLLAMA_THINK`, `TEXT_PROVIDER_API_KEY`, `TEXT_PROVIDER_MODEL`, `VISUAL_MEMORY_ENABLED`, `VISUAL_MEMORY_DIR`.
- The update manager is not a phone-installable upgrade. The phone can see availability; installation is a local operator action.
- Audience `stage.js` has no visible enable-audio button. It creates a one-time `#audio-prep` pre-show prompt; tests look for that id, not `unlock-audio`.
- `client/visual.js` is served by the server at `/visual.js`; stage.js imports it. Visual render output is the only `innerHTML` operand.
- Production cue commands carry `productionRevision`; a stale layout must be refused with 409 and resynced. Scene navigation uses stable scene ids (`goto-scene`), not array indices.
- Continuity scope follows the active production ID and revision (`id#revision`). Import/export must not change the live show, activate a production, arm rollover or clear STOP.
- `.stagemind` imports are staged under the productions directory, validated fully, then atomically renamed. Replacement requires a newer revision, an inactive target and explicit confirmation; backups remain under `.backups/`.
- Export only manifest-declared media/references plus `production.json` and `cartridge.json`; runtime checkpoints, transcripts, logs, credentials, caches and `.env` are never packaged.
- `scripts/stage-kiosk.sh` is intentionally argv-only: no sudo, eval or download tools. It accepts only loopback `/stage` URLs and uses a dedicated profile.
