# Continuity runbook

Status: implemented on `main` with offline evidence. A real GPT-Live A-to-B
rehearsal has not been run without owner approval. Do not treat mocked provider
evidence as live evidence.

## What is local and what is not

- The stage, deck, STOP latch, mute, blackout and current slide are authoritative
  local state. Continuity only *reads* them when it builds a briefing.
- A checkpoint is local JSON under `.stagemind/checkpoints/`, mode `0600`,
  written by atomic rename. It is scoped by conversation mode and production id.
- Retention is off by default. Turning it on is an operator decision. Clearing or
  disabling retention is also an operator decision.
- Provider session ids are metadata. The provider conversation is **not** resumed;
  a new provider session receives one bounded local briefing after
  `session.started`.
- The browser posts completed turns. Interrupted turns are labelled and retained,
  not discarded.
- Continuity never calls the stage reducer. It cannot advance a slide, clear STOP,
  unmute, change mode or play audio.

## Offline verification

```sh
npm run typecheck
npm test
```

The continuity suites cover: atomic and stale writes, corruption quarantine,
retention off, clear/delete, production and mode isolation, long transcripts,
tiny budgets, duplicate inputs, malicious retrieved text, private/public
separation, storage failure, duplicate/late/out-of-order events, exactly-once
briefing per resumed generation, and a two-hour-equivalent fake-provider loop.

The fake-player harness is `tests/continuity-endurance.test.ts`. It asserts zero
stage commands were applied and that retained context stays within the contract
bounds.

## Manual physical laptop/phone + real-provider checklist

Only run the paid steps with Mark's explicit approval. Until then, stop after the
offline rehearsal and record the live steps as unverified.

1. On the laptop, start the stage with a director token:
   `DIRECTOR_TOKEN=$(openssl rand -hex 24) npm run stage:lan`.
2. Open `/director` on the laptop, turn **Retention on**, and confirm the status
   line. Open `/stage` in the audience window.
3. Start music and narration. Advance to a middle slide. Record the slide number
   and the stage revision.
4. Open the voice bench on the laptop, press **Connect**, and allow the
   microphone. Confirm a live session starts.
5. Say one decision and one unresolved question. Let the guide answer. Record the
   exact wording.
6. Force a handoff in one of three ways: press Disconnect, close the lid long
   enough for the server deadline, or stop the server-side provider session.
   Confirm the checkpoint age increases in the director console.
7. Confirm STOP, mute, blackout and the current slide are unchanged by the
   disconnect. Continuity must not replay them.
8. Press **Resume** in the director console. Confirm the button reports that the
   next session is armed. Do not let the browser auto-reconnect; there is no
   auto-reconnect.
9. Press **Connect** on the bench. Confirm the new session receives the briefing
   once, after `session.started`. Ask the guide to repeat the decision and the
   unresolved question. Confirm it uses the retained wording and marks uncertain
   details as uncertain.
10. Advance the deck manually and confirm the briefing reflected the live plan at
    session creation, not a stale slide.
11. Turn **Retention off** and confirm the status line changes. Then **Clear
    checkpoint** and confirm the age becomes `no checkpoint`.
12. On a paired phone, open `/remote`, pair, and confirm the phone still cannot
    read continuity notes or resume a session.

Record the observed result against each step. Any unrun step remains unverified.

## Limits

- The character and token numbers in the console are estimates
  (`estimatedTokens = ceil(chars / 4)`), not provider tokenizer counts.
- A local file store is single-machine. The optional Redis adapter is available
  for embedding, but the shipped server does not require or configure Redis.
- Qdrant retrieval is optional and scoped; when it is not configured, local
  continuity still works.
- Meeting notes require explicit consent. There is no automatic printing, email,
  upload or shared-Hive write.
- The provider may change or reject instruction appends. The browser sends the
  briefing at the verified `session.started` boundary; live provider behaviour
  remains unverified until the manual checklist is run.
