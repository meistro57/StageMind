// Server-sent events fan-out for the shared presentation state.
//
// The audience screen and the director console are different browsers on the
// same stage. Both hold a GET /api/stage/events connection and both receive the
// same ordered stream of state renders. A client never polls and never guesses:
// if it missed a revision it can see the gap in `revision` and re-sync.
//
// Deliberately dumb: no reconnection policy, no backpressure handling, no
// replay buffer. A dropped audience display is re-synced by the browser's own
// EventSource retry plus a full-state render on connect. Adding a replay log
// here would be inventing a requirement nobody has.

import type { ServerResponse } from 'node:http';

export type LiveSpeechOwner = 'director' | 'stage';
export type LiveSpeechPayload =
  | {
      action: 'start';
      owner: LiveSpeechOwner;
      utteranceId: string;
      sessionGeneration: number;
      format: 'audio/pcm';
      rate: number;
      chunkCount: number;
      bytes: number;
      transcript?: string;
      timestamp: number;
    }
  | { action: 'chunk'; owner: LiveSpeechOwner; utteranceId: string; seq: number; data: string }
  | {
      action: 'end';
      owner: LiveSpeechOwner;
      utteranceId: string;
      chunkCount: number;
      bytes: number;
      transcript?: string;
      latencyMs?: number;
      timestamp: number;
    }
  | { action: 'cancel'; owner: LiveSpeechOwner; utteranceId?: string; reason: string; timestamp: number };

export type SubscriberRole = 'stage' | 'director' | 'remote';

export type StageEvent =
  | { type: 'state'; revision: number; payload: unknown }
  | { type: 'notes'; revision: number; payload: unknown }
  | { type: 'commentary'; payload: { text: string } }
  /**
   * Playback control for scripted narration. Carries a verb and nothing else:
   * no filenames, no paths, no slide notes. The audience client already knows
   * which clip belongs to the current slide; this only says whether to play it.
   */
  | { type: 'narration-command'; payload: { action: 'play' | 'pause' | 'stop' } }
  /**
   * Whether narration exists, plus the clip map the audience display needs.
   * The map travels on this channel rather than over HTTP because
   * /api/stage/narration is deliberately director-only: a LAN audience peer has
   * no director token and would get 401. The clips themselves stay ungated.
   */
  | {
      type: 'narration-available';
      payload: {
        enabled: boolean;
        problem?: string;
        count: number;
        slides?: Record<string, { url: string; label?: string }>;
      };
    }
  | { type: 'halted'; payload: { reason: string } }
  /**
   * Playback control for the ambient score. Carries a verb and, for volume, a
   * bare number -- no filenames, no paths. The audience client owns the only
   * music element and has already learned the bed's URL from music-available.
   */
  | { type: 'music-command'; payload: { action: 'play' | 'stop' | 'volume'; volume?: number } }
  /**
   * The audience client's report on the bed -- the only observation of an
   * <audio> element the server will ever get. Structurally safe for the same
   * reason music-command is: a fixed phase, a bounded number and a short
   * reason string. It carries no path, no filename and no note.
   */
  | { type: 'music-state'; payload: { phase: 'playing' | 'idle' | 'blocked'; reason?: string; volume?: number } }
  | { type: 'audio-state'; payload: { phase: 'unknown' | 'locked' | 'armed' | 'playing' | 'idle' | 'blocked'; reason?: string; at?: number } }
  | { type: 'production'; payload: { active: boolean; id?: string; revision?: number; title?: string } }
  | {
      type: 'visual-update';
      payload: {
        documentId: string;
        revision: number;
        document?: import('./visual.ts').VisualDocument | null;
        liveSketch?: { enabled: boolean; paused: boolean; speed: number };
        scope?: {
          productionKey: string;
          productionRevision: number;
          activationEpoch: number;
          sessionGeneration: number;
        };
        operationId?: string;
        reason?: 'patch' | 'approve' | 'undo' | 'clear';
        stageRevision?: number;
      };
    }
  | {
      type: 'live-sketch';
      payload: {
        documentId: string;
        action: 'enable' | 'pause' | 'resume' | 'speed' | 'finish' | 'disable' | 'resync';
        enabled: boolean;
        paused: boolean;
        speed: number;
        available: boolean;
        unavailableReason?: string | null;
        revision: number;
        reason?: string;
        scope: {
          productionKey: string;
          productionRevision: number;
          activationEpoch: number;
          sessionGeneration: number;
        };
      };
    }
  | { type: 'live-speech'; payload: LiveSpeechPayload }
  /**
   * Audience-safe conversation activity for soundstage ducking and stage
   * indicators. Fixed booleans/enums and an opaque generation only: no
   * transcript, notes, briefing, device labels or credentials.
   */
  | {
      type: 'conversation-activity';
      payload: {
        active: boolean;
        listening: boolean;
        thinking: boolean;
        speaking: boolean;
        status: 'disconnected' | 'connecting' | 'connected' | 'closing' | 'error';
        owner: 'off' | 'director' | 'stage';
        sessionGeneration: number | null;
        at: number;
      };
    }
  | { type: 'web-stage'; payload: import('./web-stage.ts').WebStageEventPayload }
  /**
   * Whether a score exists. A single availability flag, an initial volume and
   * the bed's fixed URL -- it cannot carry notes, so unlike the clip map there
   * is nothing here that needs to stay director-only. Announcing it per
   * subscriber means a late-joining laptop still shows correct controls.
   */
  | {
      type: 'music-available';
      payload: { available: boolean; url?: string; volume?: number; label?: string; problem?: string };
    }
  /**
   * Audience-safe audio plan for the active production: declared audio asset
   * URLs (selected by safe asset id), scene assignments, timed cues and mixer
   * presets. Never carries briefing, director notes or scene notes.
   */
  | {
      type: 'audio-plan';
      payload: import('./soundstage.ts').SoundstageAudioPlan | { active: false };
    }
  /** Fixed-verb show audio control, broadcast to the Stage and Director. */
  | {
      type: 'audio-command';
      payload: {
        action: 'emergency-mute' | 'clear-emergency-mute' | 'cue' | 'stop-all';
        cueId?: string;
        reason?: string;
        revision?: number;
      };
    }
  /** Show-audio playback ownership, so two Stage windows never double-play. */
  | {
      type: 'audio-owner';
      payload: {
        owner: string | null;
        role?: 'stage' | 'director';
        previous?: string | null;
        revision: number;
      };
    };

/**
 * Which event types may reach an unprivileged (audience) connection.
 *
 * This is an ALLOW list on purpose, and an exhaustive Record on purpose: the
 * previous version filtered with `if (event.type === 'notes')`, which meant any
 * event type added later was public by default -- the next thing written would
 * have leaked to the audience unless someone remembered. Adding a StageEvent
 * variant now fails to compile until it is classified here.
 */
const AUDIENCE_VISIBLE: Record<StageEvent['type'], boolean> = {
  // Structurally safe: the state event carries audienceView()'s enumeration.
  state: true,
  halted: true,
  // NOT structurally safe. `commentary` is { text: string }, and nothing
  // constrains what produced that text. It is visible because its producer is
  // trusted to write presenter-facing copy, not because its payload is
  // incapable of carrying notes. If a producer ever echoes slide notes into a
  // commentary line, this map will happily broadcast it and no test will go
  // red. The map guarantees the default for NEW event types; it cannot
  // guarantee a correct value assigned to an existing one.
  commentary: true,
  // Structurally safe: the payload is a fixed verb union plus a count/flag.
  // It cannot carry a path or a note, so there is nothing to leak.
  'narration-command': true,
  'narration-available': true,
  // Structurally safe: a fixed verb union, a bounded number and a boolean.
  // Neither can carry a path or a note.
  'music-command': true,
  'music-available': true,
  'music-state': true,
  // Structurally safe: only declared audio asset metadata, scene ids, bounded
  // cue timing and mixer settings. No briefing, notes or file paths outside the
  // production's declared audio assets.
  'audio-plan': true,
  // Structurally safe fixed verb union plus optional cue id.
  'audio-command': true,
  'audio-owner': true,
  // Audio readiness is for the director console, not the room. The audience
  // client owns the report; the director decides what to tell the operator.
  'audio-state': false,
  // Active production metadata is director/remote control-plane state. The
  // audience already sees the scene; it does not need the cartridge identity.
  production: false,
  // The document id and revision are public canvas metadata; the document itself
  // is fetched from the approved visual route and is already audience-safe.
  'visual-update': true,
  // Bounded Live Sketch control metadata only: booleans, clamped speed, an
  // opaque production key and the approved revision. It never carries pending
  // content, notes or raw drawing data.
  'live-sketch': true,
  // Routed by explicit owner below so a director-owned utterance never reaches
  // the stage and a stage-owned utterance never reaches the director console.
  'live-speech': true,
  // Fixed activity booleans and enums only; used by the stage to duck ambient
  // music during conversation. It cannot carry transcripts, notes or briefings.
  'conversation-activity': true,
  // Structurally safe: WebStageEventPayload carries validated declarative
  // pages/blocks, an opaque hashed productionKey and revision/seq fences.
  // Speaker notes, briefings and directorNotes cannot exist on this type.
  'web-stage': true,
  notes: false, // speaker notes are director-only
};

interface Subscriber {
  id: number;
  res: ServerResponse;
  /** Director connections may receive notes; audience connections never do. */
  privileged: boolean;
  /** Explicit display role for targeted live speech output ownership. */
  role: SubscriberRole;
  /** The paired-remote session that owns this stream, when one does. */
  sessionId?: string;
}

export interface Bus {
  subscribe(res: ServerResponse, options: { privileged: boolean; sessionId?: string; role?: SubscriberRole }): number;
  unsubscribe(id: number): void;
  /** Close every stream owned by a revoked paired-remote session. */
  revokeSession(sessionId: string): number;
  /** Broadcast to everyone. Notes events are dropped for audience subscribers. */
  publish(event: StageEvent): void;
  subscribers(): number;
  closeAll(): void;
}

function frame(event: StageEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

export function createBus(): Bus {
  const subs = new Map<number, Subscriber>();
  let nextId = 1;

  const bus: Bus = {
    subscribe(res, { privileged, sessionId, role }) {
      const id = nextId++;
      const resolvedRole: SubscriberRole = role ?? (privileged ? 'director' : 'stage');
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'keep-alive',
        // Ask any reverse proxy not to buffer this stream.
        'x-accel-buffering': 'no',
      });
      // Comment frame opens the stream immediately so a client knows it is live
      // before the first real event arrives.
      res.write(': connected\n\n');
      subs.set(id, { id, res, privileged, role: resolvedRole, ...(sessionId ? { sessionId } : {}) });
      res.on('close', () => bus.unsubscribe(id));
      return id;
    },
    unsubscribe(id) {
      const sub = subs.get(id);
      if (!sub) return;
      subs.delete(id);
      try {
        sub.res.end();
      } catch {
        // Already gone. Nothing to report.
      }
    },
    revokeSession(sessionId) {
      let closed = 0;
      for (const sub of [...subs.values()]) {
        if (sub.sessionId !== sessionId) continue;
        bus.unsubscribe(sub.id);
        closed += 1;
      }
      return closed;
    },
    publish(event) {
      const data = frame(event);
      const speechOwner = event.type === 'live-speech' ? event.payload.owner : null;
      if (speechOwner) {
        // Live speech has explicit output ownership AND a single browser target.
        // The newest subscriber for the owner role is the active playback
        // window; an older tab or a reconnecting EventSource must not play the
        // same utterance a second time.
        let target: Subscriber | null = null;
        for (const sub of subs.values()) {
          if (sub.role !== speechOwner) continue;
          if (!sub.privileged && !AUDIENCE_VISIBLE[event.type]) continue;
          if (!target || sub.id > target.id) target = sub;
        }
        if (!target) return;
        try {
          target.res.write(data);
        } catch {
          bus.unsubscribe(target.id);
        }
        return;
      }
      for (const sub of [...subs.values()]) {
        // One place decides visibility. A type missing from AUDIENCE_VISIBLE
        // cannot compile, so the default is 'director only', never 'public'.
        if (!sub.privileged && !AUDIENCE_VISIBLE[event.type]) continue;
        try {
          sub.res.write(data);
        } catch {
          bus.unsubscribe(sub.id);
        }
      }
    },
    subscribers() {
      return subs.size;
    },
    closeAll() {
      for (const sub of [...subs.values()]) bus.unsubscribe(sub.id);
    },
  };
  return bus;
}
