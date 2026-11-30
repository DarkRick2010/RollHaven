// Dice sounds. Physical part = real recordings of hard dice on a hard table (CC0, public/sounds,
// see CREDITS.txt): single contacts cut from full rolls, scheduled
// on the 3D die's own impact times; result part = short WebAudio cues, played only on reveal.
//
// Rules:
// - Nothing plays when sound is off, and nothing is ever loaded from another host (files are ours).
// - Autoplay: an AudioContext only runs after a gesture in ITS frame. The notification frame is rarely
//   clicked, so a frame that cannot play hands the cue to another frame of this browser that can (the
//   open panel) through a same-origin BroadcastChannel.
// - Each cue ("roll id : step") plays once per browser: a ledger shared over the same channel.
// - Variation (which recording, pitch) comes from the roll id: every player hears the same sequence.
import type { Outcome } from "../dice/fate";
import { hashId } from "../dice/face3d";
import { anySound, getFx } from "./settings";

export type Cue =
  | { id: string; kind: "launch" }
  | { id: string; kind: "impact"; index: number }
  | { id: string; kind: "settle" }
  | { id: string; kind: "reveal"; outcome: Outcome | null; quiet?: boolean };

const SAMPLES = ["hit-1", "hit-2", "hit-3", "hit-4", "hit-5", "settle-1", "settle-2"] as const;
type Sample = (typeof SAMPLES)[number];
const HIT_SAMPLES: Sample[] = ["hit-1", "hit-2", "hit-3", "hit-4", "hit-5"];
const SETTLE_SAMPLES: Sample[] = ["settle-1", "settle-2"];
/** Each bounce is weaker than the previous one. */
const IMPACT_GAIN = [1, 0.62, 0.4, 0.28];
/** Dice vs. result balance (result cues are synthetic and carry further: kept below the dice). */
const DICE_LEVEL = 0.9;
const RESULT_LEVEL = 0.55;

let ctx: AudioContext | null = null;
/** One bus per category: each has its own on/off and volume (local preference, never sent). */
let buses: { dice: GainNode; result: GainNode } | null = null;
const buffers = new Map<Sample, AudioBuffer>();
let loading: Promise<void> | null = null;

const keyOf = (c: Cue) => `${c.id}:${c.kind}${c.kind === "impact" ? `:${c.index}` : ""}`;
const played = new Set<string>();
const remember = (key: string) => {
  played.add(key);
  if (played.size > 400) played.delete(played.values().next().value!);
};

type Wire = { type: "played"; key: string } | { type: "relay"; cue: Cue };

// "Blocked": this frame could not play and no other frame of this browser played the cue for it (the
// panel is closed). The notification then asks for the click that lets the browser play audio here.
const RELAY_ANSWER_MS = 400;
const relayed = new Map<string, ReturnType<typeof setTimeout>>();
let blocked = false;
const blockedListeners = new Set<(b: boolean) => void>();
function setBlocked(b: boolean) {
  if (b === blocked) return;
  blocked = b;
  for (const l of blockedListeners) l(b);
}
/** Subscribe to the blocked state of this frame's audio; returns the unsubscribe function. */
export function onAudioBlocked(cb: (blocked: boolean) => void): () => void {
  blockedListeners.add(cb);
  cb(blocked);
  return () => blockedListeners.delete(cb);
}
const channel = (() => {
  try {
    return typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("fate-roller.sfx");
  } catch {
    return null;
  }
})();
channel?.addEventListener("message", (e: MessageEvent<Wire>) => {
  const m = e.data;
  if (!m || typeof m !== "object") return;
  if (m.type === "played" && typeof m.key === "string") {
    remember(m.key);
    clearTimeout(relayed.get(m.key)); // another frame played it: not blocked
    relayed.delete(m.key);
  }
  if (m.type === "relay" && m.cue && typeof m.cue.id === "string") play(m.cue, false);
});

function graph(a: AudioContext): { dice: GainNode; result: GainNode } {
  if (buses) return buses;
  // Gentle limiter: several players rolling in a row never pile up into something loud. Slow-ish
  // attack on purpose: the first milliseconds of each contact (the "click") pass through untouched.
  const limiter = a.createDynamicsCompressor();
  limiter.threshold.value = -10;
  limiter.knee.value = 6;
  limiter.ratio.value = 4;
  limiter.attack.value = 0.02;
  limiter.release.value = 0.15;
  limiter.connect(a.destination);
  buses = { dice: a.createGain(), result: a.createGain() };
  buses.dice.connect(limiter);
  buses.result.connect(limiter);
  return buses;
}

function load(a: AudioContext): Promise<void> {
  loading ??= Promise.all(
    SAMPLES.map(async (name) => {
      try {
        const res = await fetch(`/sounds/${name}.mp3`); // same origin as the extension
        if (!res.ok) return;
        buffers.set(name, await a.decodeAudioData(await res.arrayBuffer()));
      } catch {
        /* missing/undecodable: the synthesized fallback plays instead */
      }
    }),
  ).then(() => undefined);
  return loading;
}

/** Call from a click/keypress handler (any gesture in this frame). */
export function unlockAudio(): void {
  try {
    ctx ??= new AudioContext();
    graph(ctx);
    if (ctx.state === "suspended") void ctx.resume().then(() => setBlocked(false));
    else setBlocked(false);
    void load(ctx);
  } catch {
    ctx = null;
  }
}

/** Running context of this frame, or null (not unlocked yet / unsupported). Never resumes by itself. */
function running(): AudioContext | null {
  if (!ctx) {
    try {
      ctx = new AudioContext(); // may stay suspended without a gesture: then this frame relays
      graph(ctx);
    } catch {
      return null;
    }
  }
  return ctx.state === "running" ? ctx : null;
}

// Any gesture in this frame unlocks it (panel clicks, a click on a notification).
if (typeof document !== "undefined") {
  const once = () => {
    if (!anySound(getFx())) return;
    unlockAudio();
  };
  document.addEventListener("pointerdown", once, { capture: true, passive: true });
  document.addEventListener("keydown", once, { capture: true });
}

/**
 * Plays one step of a roll's sound sequence, once per browser. `relay` = may hand it to another
 * frame when this one cannot play (false for cues that already came from another frame).
 */
export function play(cue: Cue, relay = true): void {
  const fx = getFx();
  const category = cue.kind === "reveal" ? "result" : "dice";
  if (!(category === "result" ? fx.resultSound : fx.diceSound)) return; // off: this category never plays
  const key = keyOf(cue);
  if (played.has(key)) return;
  const a = running();
  if (!a) {
    if (relay) {
      channel?.postMessage({ type: "relay", cue } satisfies Wire);
      clearTimeout(relayed.get(key));
      relayed.set(key, setTimeout(() => {
        relayed.delete(key);
        if (!played.has(key)) setBlocked(true); // nobody could play it
      }, RELAY_ANSWER_MS));
    }
    return;
  }
  setBlocked(false);
  remember(key);
  channel?.postMessage({ type: "played", key } satisfies Wire);
  void load(a); // first cue of a session: recordings load now; until then the fallback plays
  const out = graph(a)[category];
  out.gain.setValueAtTime(category === "result" ? fx.resultVolume : fx.diceVolume, a.currentTime);
  render(a, out, cue);
}

function render(a: AudioContext, out: AudioNode, c: Cue) {
  const t = a.currentTime + 0.005;
  const h = hashId(`${c.id}:${c.kind}:${c.kind === "impact" ? c.index : 0}`);
  switch (c.kind) {
    case "launch":
      return whoosh(a, out, t);
    case "impact": {
      const gain = (IMPACT_GAIN[c.index] ?? 0.2) * DICE_LEVEL * (0.88 + (h % 13) / 100);
      const rate = 0.96 + ((h >> 4) % 9) / 100; // ±4% around the recording: same material, never identical
      if (!sample(a, out, HIT_SAMPLES[h % HIT_SAMPLES.length]!, t, gain, rate)) return tock(a, out, t, c.index);
      // A real die rarely lands flat: a corner/edge touches a few ms later, much weaker.
      if ((h >> 8) % 3 !== 0) {
        const gap = 0.018 + ((h >> 10) % 30) / 1000; // 18–47 ms
        sample(a, out, HIT_SAMPLES[(h >> 12) % HIT_SAMPLES.length]!, t + gap, gain * (0.22 + ((h >> 14) % 15) / 100), rate * 1.04);
      }
      return;
    }
    case "settle":
      return sample(a, out, SETTLE_SAMPLES[h % SETTLE_SAMPLES.length]!, t, 0.7 * DICE_LEVEL, 0.98 + (h % 5) / 100) || tock(a, out, t, 3);
    case "reveal":
      return reveal(a, out, t + 0.06, c.outcome, c.quiet ? RESULT_LEVEL * 0.7 : RESULT_LEVEL);
  }
}

function sample(a: AudioContext, out: AudioNode, name: Sample, t: number, gain: number, rate: number): boolean {
  const buf = buffers.get(name);
  if (!buf) return false;
  const src = a.createBufferSource();
  src.buffer = buf;
  src.playbackRate.value = rate;
  const g = a.createGain();
  g.gain.value = gain;
  src.connect(g).connect(out);
  src.start(t);
  return true;
}

// ---------- synthesis (results, plus fallbacks while recordings load) ----------

function env(a: AudioContext, out: AudioNode, t: number, peak: number, attack: number, release: number): GainNode {
  const g = a.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(peak, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + release); // smooth tail, no clicks
  g.connect(out);
  return g;
}

function osc(a: AudioContext, dest: AudioNode, type: OscillatorType, f: number, t: number, len: number, detune = 0) {
  const o = a.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(f, t);
  o.detune.value = detune;
  o.connect(dest);
  o.start(t);
  o.stop(t + len + 0.05);
  return o;
}

function noise(a: AudioContext, len: number): AudioBufferSourceNode {
  const buf = a.createBuffer(1, Math.ceil(a.sampleRate * len), a.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  const src = a.createBufferSource();
  src.buffer = buf;
  return src;
}

/** Bell-like note (fundamental + soft overtones), for the positive results. */
function bell(a: AudioContext, out: AudioNode, f: number, t: number, peak: number, release: number) {
  const g = env(a, out, t, peak, 0.006, release);
  osc(a, g, "sine", f, t, release);
  const g2 = a.createGain();
  g2.gain.value = 0.28;
  g2.connect(g);
  osc(a, g2, "sine", f * 2.0, t, release * 0.6);
  const g3 = a.createGain();
  g3.gain.value = 0.08;
  g3.connect(g);
  osc(a, g3, "sine", f * 3.01, t, release * 0.35);
}

/** Low body thump (table resonance), under the strong results and the failure. */
function thump(a: AudioContext, out: AudioNode, t: number, peak: number, from = 95, to = 55) {
  const g = env(a, out, t, peak, 0.004, 0.32);
  const o = osc(a, g, "sine", from, t, 0.36);
  o.frequency.exponentialRampToValueAtTime(to, t + 0.3);
}

function reveal(a: AudioContext, out: AudioNode, t: number, outcome: Outcome | null, level: number) {
  const bus = a.createGain();
  bus.gain.value = level;
  bus.connect(out);
  switch (outcome) {
    case "fail": {
      // Low and short, descending minor third, muffled: unfavourable without being annoying.
      const lp = a.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = 900;
      lp.connect(bus);
      thump(a, bus, t, 0.5, 90, 60);
      osc(a, env(a, lp, t + 0.02, 0.28, 0.01, 0.42), "triangle", 196.0, t + 0.02, 0.45); // G3
      osc(a, env(a, lp, t + 0.16, 0.3, 0.01, 0.55), "triangle", 164.8, t + 0.16, 0.6); // E3
      return;
    }
    case "tie": {
      // One suspended chord (D4 + G4 + A4): neutral, a little tension, clearly not "good" or "bad".
      const lp = a.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = 2200;
      lp.connect(bus);
      for (const [f, p] of [[293.7, 0.2], [392.0, 0.13], [440.0, 0.15]] as const) {
        osc(a, env(a, lp, t, p, 0.012, 0.75), "triangle", f, t, 0.8);
      }
      return;
    }
    case "success": {
      // Quick rising major arpeggio (G4 C5 E5), bell timbre: pleasant, short.
      [392.0, 523.3, 659.3].forEach((f, i) => bell(a, bus, f, t + i * 0.065, 0.3 - i * 0.03, 0.7 + i * 0.1));
      return;
    }
    case "style": {
      // Impact + wider arpeggio up to C6 + a soft high shimmer: special, still short (~1.3 s).
      thump(a, bus, t, 0.55);
      [523.3, 659.3, 784.0, 1046.5].forEach((f, i) => bell(a, bus, f, t + 0.02 + i * 0.06, 0.28 - i * 0.02, 0.8 + i * 0.12));
      const sh = env(a, bus, t + 0.22, 0.05, 0.04, 1.0);
      osc(a, sh, "sine", 2093, t + 0.22, 1.1, -6);
      osc(a, sh, "sine", 2637, t + 0.24, 1.1, 7);
      const sparkle = noise(a, 0.5);
      const hp = a.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 6500;
      sparkle.connect(hp).connect(env(a, bus, t + 0.2, 0.05, 0.02, 0.4));
      sparkle.start(t + 0.2);
      return;
    }
    default: {
      // No target: just a neutral soft note.
      osc(a, env(a, bus, t, 0.16, 0.01, 0.4), "sine", 440, t, 0.45);
    }
  }
}

/** Air of the throw at the start of the animation: very soft filtered noise sweep. */
function whoosh(a: AudioContext, out: AudioNode, t: number) {
  const src = noise(a, 0.35);
  const bp = a.createBiquadFilter();
  bp.type = "bandpass";
  bp.Q.value = 0.8;
  bp.frequency.setValueAtTime(500, t);
  bp.frequency.exponentialRampToValueAtTime(1800, t + 0.3);
  src.connect(bp).connect(env(a, out, t, 0.05 * DICE_LEVEL, 0.12, 0.2));
  src.start(t);
}

/** Fallback while the recordings load (or if they cannot be decoded): short wooden tock. */
function tock(a: AudioContext, out: AudioNode, t: number, index: number) {
  const g = env(a, out, t, (IMPACT_GAIN[index] ?? 0.2) * 0.25, 0.002, 0.08);
  const o = osc(a, g, "triangle", 240 + index * 30, t, 0.1);
  o.frequency.exponentialRampToValueAtTime(90, t + 0.08);
}

/** Settings preview of the dice category: a full throw with the 3D die's timings (no result). */
export function previewDice(durationMs: number, impactFractions: number[]): void {
  unlockAudio(); // the preview button is the gesture
  const id = `preview-dice-${Date.now()}`;
  const last = impactFractions.length - 1;
  play({ id, kind: "launch" });
  impactFractions.forEach((f, i) =>
    setTimeout(() => play(i === last ? { id, kind: "settle" } : { id, kind: "impact", index: i }), f * durationMs));
}

/** Settings preview of the result category: just that result's cue. */
export function previewResult(outcome: Outcome): void {
  unlockAudio();
  play({ id: `preview-${outcome}-${Date.now()}`, kind: "reveal", outcome });
}

/** For tests only. */
export const __test = {
  /** Creates this frame's context now (as a real frame does on its first cue). */
  init: () => void running(),
  close: () => channel?.close(),
  isBlocked: () => blocked,
  levels: () => buses && { dice: buses.dice.gain.value, result: buses.result.gain.value },
  reset() {
    played.clear();
    buffers.clear();
    loading = null;
    buses = null;
    ctx = null;
  },
  played,
};
