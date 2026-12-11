#!/usr/bin/env python3
"""Synthesize an original understated cinematic ambient bed, stereo, loop-safe.

Design goals (from the task):
  - atmospheric / cinematic, understated, speech-friendly
  - no vocals, no clipping, seamless loop, sensible gain
Everything is generated from scratch here: sine/triangle partials, gentle
LFO movement, a slow chord progression, soft pad attack. No samples, no
external assets, so provenance is "synthesized locally by this script".
"""
import math, struct, wave, random, sys

SR = 44100
random.seed(20261210)

# Slow, speech-friendly progression in A minor-ish modal colour.
# Each chord: list of (midi note, relative amplitude). 8 s per chord.
def midi_hz(m):
    return 440.0 * (2.0 ** ((m - 69) / 12.0))

CHORDS = [
    # Am add9        F maj7          C maj7/E       G sus2
    [(45,1.0),(52,0.7),(57,0.6),(60,0.5),(64,0.35)],
    [(41,0.9),(48,0.6),(53,0.55),(57,0.5),(60,0.35)],
    [(40,0.8),(48,0.6),(55,0.55),(59,0.5),(64,0.4)],
    [(43,1.0),(50,0.7),(55,0.6),(57,0.45),(62,0.4)],
]

CHORD_SECONDS = 8.0
FADE_SECONDS = 3.0          # crossfade tail folded back into the head -> seamless loop

def render_chord(notes, seconds, phase_offset):
    n = int(seconds * SR)
    left = [0.0] * n
    right = [0.0] * n
    t = 0
    for (m, amp) in notes:
        f = midi_hz(m)
        # slight detune between channels for a wide, soft pad
        fL = f * (1.0 - 0.0007)
        fR = f * (1.0 + 0.0007)
        # per-note slow tremolo, different phase per note -> gentle motion
        lfo_rate = 0.06 + 0.013 * (m % 7)
        lfo_ph = phase_offset + (m % 11) * 0.7
        for i in range(n):
            tt = i / SR
            env = math.sin(math.pi * min(1.0, tt / seconds))  # soft swell
            trem = 0.82 + 0.18 * math.sin(2 * math.pi * lfo_rate * tt + lfo_ph)
            # fundamental + two soft partials, rolled off -> warm not buzzy
            s = (math.sin(2 * math.pi * fL * tt)
                 + 0.18 * math.sin(4 * math.pi * fL * tt + 0.3)
                 + 0.06 * math.sin(6 * math.pi * fL * tt + 0.9))
            left[i] += amp * env * trem * s
            s2 = (math.sin(2 * math.pi * fR * tt)
                  + 0.18 * math.sin(4 * math.pi * fR * tt + 0.5)
                  + 0.06 * math.sin(6 * math.pi * fR * tt + 1.1))
            right[i] += amp * env * trem * s2
    return left, right

def main():
    segs = []
    for idx, ch in enumerate(CHORDS):
        segs.append(render_chord(ch, CHORD_SECONDS, idx * 1.37))

    # Concatenate; total length = 4*8 = 32 s, then blend last FADE s into head.
    total = int(CHORD_SECONDS * SR * len(CHORDS))
    left = [0.0] * total
    right = [0.0] * total
    off = 0
    for (l, r) in segs:
        for i, v in enumerate(l):
            left[off + i] += v
        for i, v in enumerate(r):
            right[off + i] += v
        off += len(l)

    # Seamless loop: equal-power crossfade of the tail into the beginning.
    fade = int(FADE_SECONDS * SR)
    for i in range(fade):
        w = i / fade                      # 0..1
        a = math.sqrt(w)                  # equal power
        b = math.sqrt(1 - w)
        tail_idx = total - fade + i
        # fold tail (fading out) into head (fading in)
        head_l = left[i]; head_r = right[i]
        tail_l = left[tail_idx]; tail_r = right[tail_idx]
        left[i] = head_l * a + tail_l * b
        right[i] = head_r * a + tail_r * b
    left = left[:total - fade]
    right = right[:total - fade]

    # Normalise to a speech-friendly ceiling, well below clipping.
    peak = max(max(abs(v) for v in left), max(abs(v) for v in right)) or 1.0
    target = 0.25   # ~ -12 dBFS peak -> bed sits under speech
    g = target / peak
    n = len(left)

    frames = bytearray()
    for i in range(n):
        l = int(max(-1.0, min(1.0, left[i] * g)) * 32767)
        r = int(max(-1.0, min(1.0, right[i] * g)) * 32767)
        frames += struct.pack('<hh', l, r)

    import sys; out = sys.argv[1] if len(sys.argv) > 1 else 'narration/pack/bed.wav'
    with wave.open(out, 'wb') as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(bytes(frames))
    print('wrote %s: %d frames, %.2f s, stereo %d Hz, peak %.3f' % (out, n, n / SR, SR, target))

if __name__ == '__main__':
    main()
