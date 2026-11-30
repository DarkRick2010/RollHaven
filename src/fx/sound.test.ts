// Audio engine with a fake AudioContext: what is played, once, in which frame, at what volume.
// Two "frames" = two fresh module instances talking over a real BroadcastChannel (Node has one).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Log = { frame: string; what: string; detail?: unknown };
let log: Log[] = [];
let nextState: AudioContextState = "running";
let frameName = "A";

class Param {
  value = 1;
  setValueAtTime(v: number) { this.value = v; return this; }
  exponentialRampToValueAtTime() { return this; }
}
class Node_ {
  constructor(public ctx: FakeCtx) {}
  connect<T>(n: T) { return n; }
}
class FakeCtx {
  state: AudioContextState = nextState;
  frame = frameName;
  currentTime = 0;
  sampleRate = 44100;
  destination = new Node_(this);
  resume() { this.state = "running"; return Promise.resolve(); }
  createGain() { const n = Object.assign(new Node_(this), { gain: new Param() }); return n; }
  createDynamicsCompressor() {
    return Object.assign(new Node_(this), { threshold: new Param(), knee: new Param(), ratio: new Param(), attack: new Param(), release: new Param() });
  }
  createBiquadFilter() { return Object.assign(new Node_(this), { type: "", frequency: new Param(), Q: new Param() }); }
  createOscillator() {
    const self = this;
    const frequency = new Param();
    return Object.assign(new Node_(this), {
      type: "", frequency, detune: new Param(),
      start() { log.push({ frame: self.frame, what: "osc", detail: frequency.value }); },
      stop() {},
    });
  }
  createBuffer(_c: number, len: number) { return { getChannelData: () => new Float32Array(len) }; }
  createBufferSource() {
    const self = this;
    const node = Object.assign(new Node_(this), {
      buffer: null as null | { name: string }, playbackRate: new Param(),
      start() { if (node.buffer?.name) log.push({ frame: self.frame, what: "sample", detail: { name: node.buffer.name, rate: node.playbackRate.value } }); },
    });
    return node;
  }
  decodeAudioData(buf: ArrayBuffer) { return Promise.resolve({ name: new TextDecoder().decode(buf) }); }
}

const frames: Array<{ __test: { close(): void } }> = [];
async function loadFrame(name: string, state: AudioContextState) {
  frameName = name;
  nextState = state;
  vi.resetModules();
  const m = await import("./sound");
  const s = await import("./settings");
  m.__test.init();
  frames.push(m);
  return { ...m, setFx: s.setFx };
}
const flush = () => new Promise((r) => setTimeout(r, 20));

beforeEach(() => {
  log = [];
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
  vi.stubGlobal("window", { dispatchEvent() {}, addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal("CustomEvent", class { constructor(public type: string) {} });
  vi.stubGlobal("AudioContext", FakeCtx);
  // Same-origin sample files: the body is the file name so the fake decoder can tell them apart.
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const name = /\/sounds\/(.+)\.mp3$/.exec(url)?.[1];
    if (!name) throw new Error(`unexpected request ${url}`);
    return { ok: true, arrayBuffer: async () => new TextEncoder().encode(name).buffer };
  }));
});
afterEach(() => {
  for (const f of frames.splice(0)) f.__test.close(); // each test's "frames" leave the channel
  vi.unstubAllGlobals();
});

describe("sons dos dados", () => {
  it("som desligado: nada toca e nada é carregado", async () => {
    const f = await loadFrame("A", "running");
    f.setFx({ diceSound: false, resultSound: false });
    f.play({ id: "r1", kind: "impact", index: 0 });
    f.play({ id: "r1", kind: "reveal", outcome: "success" });
    await flush();
    expect(log).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("toca a gravação do impacto e do acomodar, cada passo uma vez só; só arquivos locais", async () => {
    const f = await loadFrame("A", "running");
    f.setFx({ diceSound: true, resultSound: true });
    f.unlockAudio();
    await flush(); // samples decoded
    const names = () => log.filter((l) => l.what === "sample").map((l) => (l.detail as { name: string }).name);
    f.play({ id: "r1", kind: "impact", index: 0 });
    const once = names().length; // main contact (+ maybe a weaker edge contact)
    f.play({ id: "r1", kind: "impact", index: 0 }); // duplicate (e.g. re-render)
    expect(names()).toHaveLength(once);
    expect(once === 1 || once === 2).toBe(true);
    f.play({ id: "r1", kind: "impact", index: 1 });
    f.play({ id: "r1", kind: "settle" });
    const samples = names();
    expect(samples.slice(0, -1).every((n) => n.startsWith("hit-"))).toBe(true);
    expect(samples.at(-1)).toMatch(/^settle-\d$/);
    for (const [url] of (fetch as unknown as { mock: { calls: string[][] } }).mock.calls) expect(url).toMatch(/^\/sounds\/[a-z0-9-]+\.mp3$/);
  });

  it("mesma rolagem → mesma gravação e mesma afinação em qualquer computador", async () => {
    const a = await loadFrame("A", "running");
    a.setFx({ diceSound: true, resultSound: true });
    a.unlockAudio();
    await flush();
    a.play({ id: "roll-xyz", kind: "impact", index: 0 });
    const first = log.find((l) => l.what === "sample")!.detail;
    log = [];
    const b = await loadFrame("B", "running"); // another player's browser
    b.unlockAudio();
    await flush();
    b.play({ id: "roll-xyz", kind: "impact", index: 0 });
    expect(log.find((l) => l.what === "sample")!.detail).toEqual(first);
  });

  it("cada resultado tem uma identidade própria; falha é a mais grave", async () => {
    const f = await loadFrame("A", "running");
    f.setFx({ diceSound: true, resultSound: true });
    const notes: Record<string, number[]> = {};
    for (const o of ["fail", "tie", "success", "style"] as const) {
      log = [];
      f.play({ id: `r-${o}`, kind: "reveal", outcome: o });
      notes[o] = log.filter((l) => l.what === "osc").map((l) => l.detail as number);
    }
    const sig = (o: string) => notes[o]!.join(",");
    expect(new Set(["fail", "tie", "success", "style"].map(sig)).size).toBe(4);
    expect(Math.max(...notes.fail!)).toBeLessThan(Math.min(...notes.success!));
    expect(Math.max(...notes.style!)).toBeGreaterThan(Math.max(...notes.success!)); // brighter
    expect(notes.style!.length).toBeGreaterThan(notes.success!.length); // more elaborate
  });

  it("quadro bloqueado pelo autoplay passa o som ao painel aberto; ninguém toca duas vezes", async () => {
    const overlay = await loadFrame("overlay", "suspended");
    overlay.setFx({ diceSound: true, resultSound: true });
    const panel = await loadFrame("panel", "running");
    panel.unlockAudio();
    await flush();
    overlay.play({ id: "remote-1", kind: "impact", index: 0 });
    await flush();
    const frames = log.filter((l) => l.what === "sample").map((l) => l.frame);
    expect(frames.length).toBeGreaterThan(0);
    expect(new Set(frames)).toEqual(new Set(["panel"])); // only the panel played it
    // The panel announced it: the overlay will not relay that step again.
    overlay.play({ id: "remote-1", kind: "impact", index: 0 });
    await flush();
    expect(log.filter((l) => l.what === "sample")).toHaveLength(frames.length);
  });

  it("as quatro combinações: dados e resultados ligam e desligam de forma independente", async () => {
    const f = await loadFrame("A", "running");
    f.unlockAudio();
    await flush();
    const kinds = () => ({
      dice: log.filter((l) => l.what === "sample").length,
      result: log.filter((l) => l.what === "osc").length,
    });
    const combos = [[true, true], [true, false], [false, true], [false, false]] as const;
    for (const [i, [dice, result]] of combos.entries()) {
      log = [];
      f.setFx({ diceSound: dice, resultSound: result });
      f.play({ id: `c${i}`, kind: "impact", index: 0 });
      f.play({ id: `c${i}`, kind: "settle" });
      f.play({ id: `c${i}`, kind: "reveal", outcome: "success" });
      const k = kinds();
      expect(k.dice > 0).toBe(dice);
      expect(k.result > 0).toBe(result);
    }
  });

  it("volumes separados: cada categoria toca no seu nível", async () => {
    const f = await loadFrame("A", "running");
    f.setFx({ diceSound: true, resultSound: true, diceVolume: 0.9, resultVolume: 0.2 });
    f.play({ id: "v1", kind: "impact", index: 0 });
    f.play({ id: "v1", kind: "reveal", outcome: "tie" });
    expect(f.__test.levels()).toEqual({ dice: 0.9, result: 0.2 });
    f.setFx({ diceVolume: 0.3 }); // changing one never touches the other
    f.play({ id: "v2", kind: "impact", index: 0 });
    expect(f.__test.levels()).toEqual({ dice: 0.3, result: 0.2 });
  });

  it("preferências: limites, padrões equilibrados e migração da opção única antiga", async () => {
    const s = await import("./settings");
    expect(s.parseFx('{"diceVolume": 3, "resultVolume": -1}')).toMatchObject({ diceVolume: 1, resultVolume: 0 });
    // New player: both off (autoplay), results quieter than dice.
    expect(s.parseFx("{}")).toMatchObject({ diceSound: false, resultSound: false, diceVolume: 0.8, resultVolume: 0.6 });
    // Old single setting: both categories inherit it (same mix as before the split).
    expect(s.parseFx('{"sound": true, "volume": 0.4}')).toMatchObject({ diceSound: true, resultSound: true, diceVolume: 0.4, resultVolume: 0.4 });
    // New keys win over the old ones once saved.
    expect(s.parseFx('{"sound": true, "volume": 0.4, "resultSound": false, "diceVolume": 0.7}')).toMatchObject({ diceSound: true, resultSound: false, diceVolume: 0.7, resultVolume: 0.4 });
    s.setFx({ diceSound: true, resultVolume: 0.25 });
    expect(s.getFx()).toMatchObject({ diceSound: true, resultVolume: 0.25 }); // persisted locally
  });

  it("painel fechado: o quadro da notificação, bloqueado, avisa (ninguém tocou); um clique libera", async () => {
    const overlay = await loadFrame("overlay", "suspended");
    overlay.setFx({ diceSound: true, resultSound: true });
    const states: boolean[] = [];
    overlay.onAudioBlocked((b) => states.push(b));
    overlay.play({ id: "alone-1", kind: "impact", index: 0 });
    await new Promise((r) => setTimeout(r, 500)); // no frame answered within 400 ms
    expect(overlay.__test.isBlocked()).toBe(true);
    overlay.unlockAudio(); // the click on the card
    await flush();
    expect(overlay.__test.isBlocked()).toBe(false);
    expect(states).toEqual([false, true, false]);
    expect(log.filter((l) => l.what === "sample" || l.what === "osc")).toEqual([]); // nothing played twice later
  });

  it("painel aberto: quem toca é o painel e a notificação não mostra aviso", async () => {
    const overlay = await loadFrame("overlay", "suspended");
    overlay.setFx({ diceSound: true, resultSound: true });
    const panel = await loadFrame("panel", "running");
    panel.unlockAudio();
    await flush();
    overlay.play({ id: "with-panel", kind: "reveal", outcome: "style" });
    await new Promise((r) => setTimeout(r, 500));
    expect(overlay.__test.isBlocked()).toBe(false);
    expect(new Set(log.filter((l) => l.what === "osc").map((l) => l.frame))).toEqual(new Set(["panel"]));
  });
});

