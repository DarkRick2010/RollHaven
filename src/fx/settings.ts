// Per-viewer visual/sound preferences. Shared live between the panel and the notification overlay
// (same origin → the `storage` event reaches the other frame). Never required: defaults always work.

export type Speed = "fast" | "normal" | "slow";

export interface FxSettings {
  animations: boolean;
  /** Physical dice sounds (throw, impacts, settle). Off by default: autoplay rules, player opts in. */
  diceSound: boolean;
  /** 0–1 */
  diceVolume: number;
  /** Result cues (fail, tie, success, style). Off by default too. */
  resultSound: boolean;
  /** 0–1 */
  resultVolume: number;
  speed: Speed;
}

export const DEFAULT_FX: FxSettings = {
  animations: true, diceSound: false, diceVolume: 0.8, resultSound: false, resultVolume: 0.6, speed: "normal",
};

/** Any sound category on (used to unlock audio on a gesture). */
export const anySound = (fx: FxSettings) => fx.diceSound || fx.resultSound;

const bool = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);
const vol = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : fallback);
export const ROLL_DURATION_MS: Record<Speed, number> = { fast: 1100, normal: 1700, slow: 2500 };

const KEY = "fate-roller.fx";
const LOCAL_EVENT = "fate-roller:fx";

export function parseFx(raw: string | null): FxSettings {
  try {
    // `sound`/`volume`: the single setting before the split. Both categories inherit it, so whoever had
    // sound on keeps the same mix (the engine's internal dice/result balance did not change).
    const v = JSON.parse(raw ?? "{}") as Partial<FxSettings> & { sound?: unknown; volume?: unknown };
    return {
      animations: bool(v.animations, DEFAULT_FX.animations),
      diceSound: bool(v.diceSound, bool(v.sound, DEFAULT_FX.diceSound)),
      diceVolume: vol(v.diceVolume, vol(v.volume, DEFAULT_FX.diceVolume)),
      resultSound: bool(v.resultSound, bool(v.sound, DEFAULT_FX.resultSound)),
      resultVolume: vol(v.resultVolume, vol(v.volume, DEFAULT_FX.resultVolume)),
      speed: v.speed === "fast" || v.speed === "slow" || v.speed === "normal" ? v.speed : DEFAULT_FX.speed,
    };
  } catch {
    return { ...DEFAULT_FX };
  }
}

export function getFx(): FxSettings {
  try {
    return parseFx(localStorage.getItem(KEY));
  } catch {
    return { ...DEFAULT_FX };
  }
}

export function setFx(patch: Partial<FxSettings>): FxSettings {
  const next = { ...getFx(), ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* preference only */
  }
  window.dispatchEvent(new CustomEvent(LOCAL_EVENT)); // same frame; other frames get `storage`
  return next;
}

export function onFxChange(cb: (fx: FxSettings) => void): () => void {
  const local = () => cb(getFx());
  const storage = (e: StorageEvent) => e.key === KEY && cb(getFx());
  window.addEventListener(LOCAL_EVENT, local);
  window.addEventListener("storage", storage);
  return () => {
    window.removeEventListener(LOCAL_EVENT, local);
    window.removeEventListener("storage", storage);
  };
}
