// The active presentation plan, as first-class private context.
//
// What must hold:
//   - the briefing describes the deck that is actually LOADED and the position
//     the stage is actually IN, composed at call time (no snapshot, no example
//     deck hardcoded anywhere);
//   - it is bounded, and never leaks a filesystem path;
//   - speaker notes stay director-only unless the operator explicitly disclosed
//     them, in private mode;
//   - a deck with no plan fields still answers sensibly instead of throwing;
//   - the tool surface is closed: one enum, nothing else, and no plan tool at all
//     in public mode.
//
// Everything here is offline and pure: no socket, no provider, no bridge.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_PLAN_CHARS,
  answerPlanQuestion,
  composePlanBriefing,
  deckIdentity,
  type NoteDisclosure,
} from '../server/presentation-plan.ts';
import {
  createContextGateway,
  createPresentationPlanGateway,
  parsePlanArguments,
  presentationPlanDefinition,
} from '../server/context-bridge.ts';
import { instructionsFor, ELI_PERSONA_WITH_CONTEXT, SPOKEN_INSTRUCTIONS } from '../server/protocol.ts';
import { initialStage, transition, type Deck } from '../server/stage.ts';
import { settingsFromEnv } from '../server/config.ts';

/** A deck that is NOT the example deck shipped in the repo. */
const DECK: Deck = {
  slides: [
    { title: 'Opening', body: 'Stand still.', notes: 'Wait two seconds before speaking.' },
    { title: 'The middle bit', body: 'The hard part.', notes: 'Slow down here.' },
    { title: 'Closing', body: 'Thank them.' },
  ],
};

const stageAt = (index: number) => {
  const first = initialStage(DECK);
  return index === 0 ? first : transition(first, DECK, { type: 'goto', slide: index }).state;
};

// Same minimal env the rest of the suite uses. OPENAI_LIVE_VOICE is a VOICE
// name and must not be reused as a boolean switch.
const baseEnv = { PORT: '3031' } as NodeJS.ProcessEnv;

test('the briefing describes the loaded deck and the live position', () => {
  const briefing = composePlanBriefing(DECK, stageAt(1), { deckPath: '/home/someone/presentations/q4.json' });
  assert.match(briefing.text, /loaded deck q4\.json#3, 3 slides/);
  assert.match(briefing.text, /Position: slide 2 of 3, "The middle bit"/);
  assert.match(briefing.text, /Next planned slide: 3\. Closing/);
  assert.match(briefing.text, /Previous: 1\. Opening/);
  assert.equal(briefing.slide, 1);
  assert.equal(briefing.slideCount, 3);
});

test('the briefing never exposes a filesystem path or the deck directory', () => {
  const briefing = composePlanBriefing(DECK, stageAt(0), { deckPath: '/home/someone/presentations/q4.json' });
  assert.doesNotMatch(briefing.text, /\/home\//, 'the operator directory layout is not for speaking aloud');
  assert.ok(!briefing.text.includes('presentations/'));
});

test('the briefing follows the stage instead of going stale', () => {
  const options = { deckPath: 'deck.json' };
  let state = initialStage(DECK);
  const first = composePlanBriefing(DECK, state, options);
  state = transition(state, DECK, { type: 'next' }).state;
  const second = composePlanBriefing(DECK, state, options);
  assert.match(first.text, /slide 1 of 3/);
  assert.match(second.text, /slide 2 of 3/);
  assert.notEqual(first.text, second.text, 'a briefing composed after a navigation must differ');
  assert.ok(second.revision > first.revision, 'the revision moves with the stage');
});

test('presenter notes are withheld by default', () => {
  const briefing = composePlanBriefing(DECK, stageAt(1), { deckPath: 'deck.json' });
  assert.equal(briefing.notesWithheld, true);
  assert.doesNotMatch(briefing.text, /Slow down here/);
  assert.match(briefing.text, /not disclosed to this session/);
});

test('notes are included only when disclosure is on', () => {
  const disclosure: NoteDisclosure = 'current';
  const briefing = composePlanBriefing(DECK, stageAt(1), { deckPath: 'deck.json', disclosure });
  assert.equal(briefing.notesWithheld, false);
  assert.match(briefing.text, /Slow down here/);
});

test('the notes question is refused when disclosure is off', () => {
  const refused = answerPlanQuestion('notes', DECK, stageAt(1), { deckPath: 'deck.json' });
  assert.equal(refused.ok, false);
  assert.match((refused as { error: string }).error, /not disclosed/);
  const allowed = answerPlanQuestion('notes', DECK, stageAt(1), { deckPath: 'deck.json', disclosure: 'current' });
  assert.equal(allowed.ok, true);
  assert.match((allowed as { text: string }).text, /Slow down here/);
});

test('a slide with no note says so rather than inventing one', () => {
  const answer = answerPlanQuestion('notes', DECK, stageAt(2), { deckPath: 'deck.json', disclosure: 'current' });
  assert.equal(answer.ok, true);
  assert.match((answer as { text: string }).text, /no recorded presenter note/);
});

test('the briefing is bounded even for a huge deck', () => {
  const huge: Deck = {
    slides: Array.from({ length: 400 }, (_, i) => ({ title: `Slide number ${i + 1} with a fairly long title`, body: 'x'.repeat(2000) })),
  };
  const briefing = composePlanBriefing(huge, initialStage(huge), { deckPath: 'huge.json' });
  assert.ok(briefing.text.length <= MAX_PLAN_CHARS, `briefing was ${briefing.text.length} chars`);
  // The current slide survives the truncation: the budget is spent on the tail.
  assert.match(briefing.text, /slide 1 of 400/);
  assert.match(briefing.text, /Position: slide 1 of 400/);
});

test('a deck with no titles or notes still briefs without throwing', () => {
  const bare: Deck = { slides: [{ title: '', body: '' }, { title: '', body: '' }] };
  const briefing = composePlanBriefing(bare, initialStage(bare), {});
  assert.match(briefing.text, /untitled slide/);
  assert.equal(briefing.notesWithheld, false, 'no notes exist, so nothing is withheld');
});

test('single-slide and last-slide decks are described honestly', () => {
  const one: Deck = { slides: [{ title: 'Only', body: 'b' }] };
  assert.match(composePlanBriefing(one, initialStage(one), {}).text, /1 slide\./);
  const last = composePlanBriefing(DECK, stageAt(2), {});
  assert.match(last.text, /none — this is the last slide/);
});

test('stage mode and the stop latch are carried into the briefing', () => {
  const stopped = transition(stageAt(1), DECK, { type: 'emergency-stop' }).state;
  const briefing = composePlanBriefing(DECK, stopped, {});
  assert.match(briefing.text, /emergency stop latched/);
});

test('deck identity is stable and does not include the directory', () => {
  assert.equal(deckIdentity('/a/b/c/deck.json', DECK), 'deck.json#3');
  assert.equal(deckIdentity(undefined, DECK), 'deck.json#3');
  assert.equal(deckIdentity('C:\\talks\\q4.json', DECK), 'q4.json#3');
});

test('the plan tool schema is one closed enum, nothing else', () => {
  const params = presentationPlanDefinition.parameters as { properties: Record<string, { enum: string[] }>; required: string[]; additionalProperties: boolean };
  assert.deepEqual(Object.keys(params.properties), ['what']);
  assert.equal(params.additionalProperties, false);
  assert.deepEqual(params.required, ['what']);
  assert.deepEqual(params.properties.what!.enum, ['briefing', 'current_slide', 'outline', 'notes', 'progress']);
});

test('plan arguments reject everything that is not a known question', () => {
  assert.equal(parsePlanArguments('{"what":"outline"}').what, 'outline');
  assert.match(parsePlanArguments('{"what":"everything"}').error!, /Unknown plan question/);
  assert.match(parsePlanArguments('{"what":"outline","slide":3}').error!, /Only "what"/);
  assert.match(parsePlanArguments('{"slide":3}').error!, /Only "what"/, 'an unexpected key is refused before the missing one is reported');
  assert.match(parsePlanArguments('not json').error!, /not valid JSON/);
  assert.match(parsePlanArguments('[]').error!, /must be an object/);
});

test('the plan gateway is off in public mode, with or without a deck', () => {
  const settings = settingsFromEnv({ ...baseEnv });
  const plan = createPresentationPlanGateway({ settings, plan: { deck: () => DECK, state: () => stageAt(0) } });
  assert.equal(plan.enabled, false);
  assert.deepEqual(plan.tools, []);
  assert.equal(plan.briefing(), null);
});

test('the plan gateway works in private mode even with no memory bridge credential', () => {
  const settings = settingsFromEnv({ ...baseEnv, OPENAI_CONVERSATION_MODE: 'eli' });
  const gateway = createContextGateway({ settings, plan: { deck: () => DECK, state: () => stageAt(1), deckPath: 'deck.json' } });
  assert.equal(gateway.enabled, true);
  assert.equal(gateway.memoryEnabled, false, 'no credential = no memory bridge');
  assert.equal(gateway.planEnabled, true);
  assert.deepEqual((gateway.tools as { name: string }[]).map((t) => t.name), ['read_presentation_plan']);
});

test('the plan gateway answers from live state through the gateway surface', async () => {
  const settings = settingsFromEnv({ ...baseEnv, OPENAI_CONVERSATION_MODE: 'eli' });
  let index = 0;
  const gateway = createContextGateway({
    settings,
    plan: { deck: () => DECK, state: () => stageAt(index), deckPath: 'deck.json' },
  });
  const first = await gateway.call('read_presentation_plan', '{"what":"current_slide"}');
  assert.equal(first.ok, true);
  assert.match(String((first.result as { text: string }).text), /Slide 1 of 3: "Opening"/);
  index = 2;
  const later = await gateway.call('read_presentation_plan', '{"what":"current_slide"}');
  assert.match(String((later.result as { text: string }).text), /Slide 3 of 3: "Closing"/);
});

test('the plan gateway cannot be used as a memory lookup, or the reverse', async () => {
  const settings = settingsFromEnv({ ...baseEnv, OPENAI_CONVERSATION_MODE: 'eli' });
  const gateway = createContextGateway({ settings, plan: { deck: () => DECK, state: () => stageAt(0) } });
  const memory = await gateway.call('recall_project_context', '{"topic":"anything"}');
  assert.equal(memory.ok, false, 'no credential, so the memory lookup is refused, not faked');
  await assert.rejects(() => gateway.call('something_else', '{}'));
});

test('notes disclosure needs private mode: the setting cannot leak into guide mode', () => {
  const guide = settingsFromEnv({ ...baseEnv, ELI_PLAN_NOTES: 'current' });
  assert.equal(guide.presenterNotes, 'off');
  const eli = settingsFromEnv({ ...baseEnv, OPENAI_CONVERSATION_MODE: 'eli', ELI_PLAN_NOTES: 'current' });
  assert.equal(eli.presenterNotes, 'current');
  assert.throws(() => settingsFromEnv({ ...baseEnv, ELI_PLAN_NOTES: 'yes' }), /'off' or 'current'/);
});

test('the persona is told to read the plan rather than guess it', () => {
  assert.match(ELI_PERSONA_WITH_CONTEXT, /read_presentation_plan/);
  assert.match(ELI_PERSONA_WITH_CONTEXT, /Never guess a slide title or number/);
  assert.equal(instructionsFor('guide', true), SPOKEN_INSTRUCTIONS, 'public mode never mentions the plan');
});
