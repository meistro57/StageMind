// Presentation plan — the ACTIVE show as first-class, private context.
//
// WHAT THIS IS
//   A bounded briefing of the presentation that is actually loaded right now:
//   its title, how many slides, where we are, what is planned next, and -- when
//   the operator allows it -- the presenter note for this slide.
//
//   It is built from the SAME deck the stage is running and the SAME live stage
//   state the audience screen renders. There is no second copy of the plan to go
//   stale, no hardcoded example deck, and no cached snapshot to fall behind when
//   the presenter moves a slide.
//
// WHAT IT DELIBERATELY IS NOT
//   - Not a controller. Nothing here can advance, blank, mute or stop the show.
//     It reads state; the stage is the only thing that changes it.
//   - Not audience content. Speaker notes are director-only everywhere else in
//     this server and they stay that way here: they are omitted unless the private
//     session was explicitly given note disclosure (PRESENTATION_PLAN_NOTES).
//   - Not free-form. There is no path parameter, no file read, no "load this
//     deck" argument. The plan always describes the deck this process loaded.
//
// STALENESS
//   Every briefing is composed at call time from live state, and carries the
//   deck's identity (path basename + slide count + revision) so a reader can tell
//   that it is describing the current show rather than an earlier one.

import type { Deck, StageState } from './stage.ts';

export const MAX_PLAN_CHARS = 1800;
export const MAX_NOTE_CHARS = 600;
export const MAX_BEAT_CHARS = 300;

/** How much of the presenter note a private session may be told. */
export type NoteDisclosure = 'off' | 'current';

/**
 * One prompt-visible chunk of the presentation plan. Built by a pure function so
 * the format is testable without a server, a socket or a key.
 */
export interface PlanBriefing {
  /** Stable identifier of what is loaded: basename plus slide count. */
  deckId: string;
  slideCount: number;
  /** Live revision, so a caller can notice the state moved after it was built. */
  revision: number;
  slide: number;
  mode: StageState['mode'];
  /** The composed text handed to the spoken model, already bounded. */
  text: string;
  /** True when the deck carries notes but disclosure was not granted. */
  notesWithheld: boolean;
}

/** Trim to a character budget on a word boundary where possible. */
function clip(value: string, limit: number): string {
  const clean = value.replace(/\s+/g, ' ').trim();
  if (clean.length <= limit) return clean;
  const cut = clean.slice(0, limit - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > limit * 0.6 ? cut.slice(0, space) : cut).trim()}…`;
}

/**
 * Deck identity from its path. Deliberately NOT the full path: the spoken side
 * does not need the operator's directory layout, and a private-but-verbose model
 * should not be able to read it back out loud.
 */
export function deckIdentity(deckPath: string | undefined, deck: Deck): string {
  const base = (deckPath ?? 'deck.json').split(/[\\/]/).pop() || 'deck.json';
  return `${base}#${deck.slides.length}`;
}

/**
 * Compose the briefing. Pure: same inputs, same text. `notes` is included only
 * when disclosure is on AND the current slide actually has a note.
 */
export function composePlanBriefing(
  deck: Deck,
  state: StageState,
  options: { deckPath?: string; deckTitle?: string; disclosure?: NoteDisclosure } = {},
): PlanBriefing {
  const disclosure = options.disclosure ?? 'off';
  const deckId = deckIdentity(options.deckPath, deck);
  const total = deck.slides.length;
  const index = Math.min(Math.max(state.slide, 0), total - 1);
  const current = deck.slides[index]!;
  const next = index + 1 < total ? deck.slides[index + 1]! : null;
  const previous = index > 0 ? deck.slides[index - 1]! : null;

  const speakableTitle = (slide: { title?: string; body?: string }) =>
    clip(slide.title || (slide.body ?? '').split('\n')[0] || 'untitled slide', 90);

  // The outline is a route card, not the deck: titles only, and truncated if a
  // long deck would otherwise push the current slide out of the budget.
  const outline = deck.slides.map((s, i) => `${i === index ? '>' : ' '}${i + 1}. ${speakableTitle(s)}`);

  const lines: string[] = [];
  const anyNotes = deck.slides.some((s) => typeof s.notes === 'string' && s.notes.trim() !== '');
  const currentNote = typeof current.notes === 'string' ? clip(current.notes, MAX_NOTE_CHARS) : '';

  lines.push(
    `Current presentation: ${options.deckTitle ? `"${clip(options.deckTitle, 120)}" — ` : ''}loaded deck ${deckId}, ${total} slide${total === 1 ? '' : 's'}.`,
  );
  lines.push(
    `Position: slide ${index + 1} of ${total}, "${speakableTitle(current)}". Stage mode: ${state.mode}${state.stopped ? ' (emergency stop latched)' : ''}${state.muted ? ' (audio muted)' : ''}.`,
  );
  // The audience-facing body is presentation-safe by construction: it is the same
  // string the room can already see.
  const body = clip(current.body ?? '', MAX_BEAT_CHARS);
  if (body) lines.push(`On screen now: ${body}`);
  if (next) lines.push(`Next planned slide: ${index + 2}. ${speakableTitle(next)}`);
  else lines.push('Next planned slide: none — this is the last slide in the deck.');
  if (previous) lines.push(`Previous: ${index}. ${speakableTitle(previous)}`);
  if (disclosure === 'current' && currentNote) lines.push(`Presenter note for this slide (operator-disclosed, not audience text): ${currentNote}`);
  else if (disclosure === 'current' && anyNotes) lines.push('Presenter note for this slide: none recorded.');
  else if (anyNotes) lines.push('Presenter notes are available but were not disclosed to this session.');

  lines.push('Outline:');
  lines.push(...outline);

  const text = clip(lines.join('\n'), MAX_PLAN_CHARS);
  return {
    deckId,
    slideCount: total,
    revision: state.revision,
    slide: index,
    mode: state.mode,
    text,
    notesWithheld: anyNotes && !(disclosure === 'current'),
  };
}

/**
 * Answer one of the plan questions from live state. `kind` is a closed set, so a
 * caller cannot ask for arbitrary deck fields.
 */
export type PlanQuestion = 'briefing' | 'current_slide' | 'outline' | 'notes' | 'progress';

export const PLAN_QUESTIONS: readonly PlanQuestion[] = ['briefing', 'current_slide', 'outline', 'notes', 'progress'];

export function answerPlanQuestion(
  kind: PlanQuestion,
  deck: Deck,
  state: StageState,
  options: { deckPath?: string; deckTitle?: string; disclosure?: NoteDisclosure } = {},
): { ok: true; text: string } | { ok: false; error: string } {
  const briefing = composePlanBriefing(deck, state, options);
  const total = deck.slides.length;
  const index = Math.min(Math.max(state.slide, 0), total - 1);
  const current = deck.slides[index]!;
  const title = clip(current.title || 'untitled slide', 90);

  switch (kind) {
    case 'briefing':
      return { ok: true, text: briefing.text };
    case 'current_slide':
      return { ok: true, text: `Slide ${index + 1} of ${total}: "${title}". Stage mode: ${state.mode}.` };
    case 'outline':
      return {
        ok: true,
        text: `Outline of ${briefing.deckId} (${total} slides):\n${deck.slides
          .map((s, i) => `${i === index ? '>' : ' '}${i + 1}. ${clip(s.title || 'untitled slide', 90)}`)
          .join('\n')}`,
      };
    case 'notes': {
      if ((options.disclosure ?? 'off') !== 'current')
        return { ok: false, error: 'Presenter notes are not disclosed to this session.' };
      const note = typeof current.notes === 'string' ? clip(current.notes, MAX_NOTE_CHARS) : '';
      return { ok: true, text: note ? `Presenter note for slide ${index + 1}: ${note}` : `Slide ${index + 1} has no recorded presenter note.` };
    }
    case 'progress':
      return {
        ok: true,
        text: `Slide ${index + 1} of ${total} — ${index} slide${index === 1 ? '' : 's'} behind, ${total - index - 1} to go. Stage mode: ${state.mode}.`,
      };
    default:
      return { ok: false, error: 'Unknown plan question.' };
  }
}
