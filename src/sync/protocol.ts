// Formato das rolagens compartilhadas com a sala e validação do que chega de outros participantes.
// Tudo que vem da rede é tratado como não confiável (D22–D25, docs/PLANO.md seção 13).
import { LIMITS, resolveRoll, type FateDie, type Outcome, type TargetKind } from "../dice/fate";

export const ROLL_CHANNEL = "com.fate-roller/roll";
export const SNAPSHOT_KEY = "com.fate-roller/recent-rolls";
export const PROTOCOL_VERSION = 1;
/** Bem abaixo do limite de 16 KB do broadcast; uma rolagem real ocupa ~400 caracteres. */
export const MAX_MESSAGE_CHARS = 2048;
export const SNAPSHOT_SIZE = 10;
export const MAX_TEXT = 80;

/** Only what is needed to show a roll. Never sheet data. */
export interface SharedRoll {
  id: string;
  at: number;
  playerId: string | null;
  playerName: string;
  characterName: string;
  skill: { name: string; rating: number };
  die: FateDie;
  modifier: number;
  total: number;
  target: { kind: TargetKind; value: number } | null;
  shifts: number | null;
  outcome: Outcome | null;
}

export interface RollMessage {
  v: typeof PROTOCOL_VERSION;
  type: "roll";
  roll: SharedRoll;
}

export class InvalidRollError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidRollError";
  }
}

const fail = (msg: string): never => {
  throw new InvalidRollError(msg);
};

/** Minimal shape of a locally rolled result that can be shared. */
export interface LocalRoll {
  id: string;
  at: number;
  characterName: string;
  skill: { name: string; rating: number };
  die: FateDie;
  modifier: number;
  total: number;
  target?: { kind: TargetKind; value: number };
  shifts?: number;
  outcome?: Outcome;
}

const clip = (s: string) => s.slice(0, MAX_TEXT);

/** Builds the shared payload from a local roll, copying field by field so nothing else leaks. */
export function toSharedRoll(r: LocalRoll, player: { id: string | null; name: string }): SharedRoll {
  return {
    id: r.id,
    at: r.at,
    playerId: player.id,
    playerName: clip(player.name),
    characterName: clip(r.characterName),
    skill: { name: clip(r.skill.name), rating: r.skill.rating },
    die: r.die,
    modifier: r.modifier,
    total: r.total,
    target: r.target ? { kind: r.target.kind, value: r.target.value } : null,
    shifts: r.shifts ?? null,
    outcome: r.outcome ?? null,
  };
}

export function encodeRollMessage(roll: SharedRoll): RollMessage {
  return { v: PROTOCOL_VERSION, type: "roll", roll };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function str(v: unknown, field: string, { min = 1, max = MAX_TEXT } = {}): string {
  if (typeof v !== "string") return fail(`${field}: texto esperado`);
  if (v.length < min || v.length > max) return fail(`${field}: tamanho inválido`);
  return v;
}

function int(v: unknown, field: string, [lo, hi]: readonly [number, number]): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < lo || v > hi) return fail(`${field}: inteiro fora da faixa`);
  return v;
}

const EARLIEST = Date.UTC(2024, 0, 1);
const CLOCK_SKEW_MS = 10 * 60_000;

/**
 * Validates one roll object (from a broadcast or a metadata snapshot). The die is NOT rolled again;
 * total, difference and outcome are recomputed from the sender's die and rejected if they disagree.
 */
export function parseSharedRoll(raw: unknown, now = Date.now()): SharedRoll {
  if (!isObj(raw)) return fail("rolagem: objeto esperado");
  const id = str(raw.id, "id", { min: 8, max: 64 });
  if (!/^[A-Za-z0-9-]+$/.test(id)) fail("id: caracteres inválidos");
  const at = raw.at;
  if (typeof at !== "number" || !Number.isFinite(at) || at < EARLIEST || at > now + CLOCK_SKEW_MS) fail("at: data inválida");

  const playerId = raw.playerId === null || raw.playerId === undefined ? null : str(raw.playerId, "playerId", { max: 128 });
  const playerName = str(raw.playerName, "playerName");
  const characterName = str(raw.characterName, "characterName");

  if (!isObj(raw.skill)) fail("skill: objeto esperado");
  const skill = raw.skill as Record<string, unknown>;
  const skillName = str(skill.name, "skill.name");
  const rating = int(skill.rating, "skill.rating", LIMITS.rating);

  const die = raw.die;
  if (die !== -1 && die !== 0 && die !== 1) fail("die: deve ser -1, 0 ou +1");
  const modifier = int(raw.modifier, "modifier", LIMITS.modifier);

  let target: SharedRoll["target"] = null;
  if (raw.target !== null && raw.target !== undefined) {
    if (!isObj(raw.target)) fail("target: objeto esperado");
    const t = raw.target as Record<string, unknown>;
    if (t.kind !== "difficulty" && t.kind !== "opposition") fail("target.kind inválido");
    target = { kind: t.kind as TargetKind, value: int(t.value, "target.value", LIMITS.target) };
  }

  const expected = resolveRoll({ skill: { name: skillName, rating }, modifier, target: target ?? undefined }, die as FateDie);
  if (raw.total !== expected.total) fail("total não confere com dado + perícia + modificador");
  if ((raw.shifts ?? null) !== (expected.shifts ?? null)) fail("diferença não confere");
  if ((raw.outcome ?? null) !== (expected.outcome ?? null)) fail("classificação não confere");

  return {
    id, at: at as number, playerId, playerName, characterName,
    skill: { name: skillName, rating }, die: die as FateDie, modifier,
    total: expected.total, target, shifts: expected.shifts ?? null, outcome: expected.outcome ?? null,
  };
}

/** Validates a broadcast payload: size first (cheap rejection), then envelope, then the roll. */
export function parseRollMessage(raw: unknown, now = Date.now()): SharedRoll {
  let size: number;
  try {
    size = JSON.stringify(raw)?.length ?? 0;
  } catch {
    return fail("mensagem não serializável");
  }
  if (size === 0 || size > MAX_MESSAGE_CHARS) fail("mensagem grande demais ou vazia");
  if (!isObj(raw)) fail("mensagem: objeto esperado");
  const msg = raw as Record<string, unknown>;
  if (msg.v !== PROTOCOL_VERSION) fail("versão de protocolo desconhecida");
  if (msg.type !== "roll") fail("tipo de mensagem desconhecido");
  return parseSharedRoll(msg.roll, now);
}

/** Valid entries of a player's metadata snapshot; invalid entries are skipped individually. */
export function parseSnapshot(raw: unknown, now = Date.now()): SharedRoll[] {
  if (!Array.isArray(raw)) return [];
  const out: SharedRoll[] = [];
  for (const entry of raw.slice(0, SNAPSHOT_SIZE)) {
    try {
      out.push(parseSharedRoll(entry, now));
    } catch {
      // ignore one bad entry, keep the rest
    }
  }
  return out;
}

/** Sliding-window limiter per sender (connection id). */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(private max = 20, private windowMs = 10_000) {}

  allow(key: string, now = Date.now()): boolean {
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (recent.length >= this.max) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(key, recent);
    return true;
  }

  /** Drop state of senders that left the room. */
  forget(keepKeys: Iterable<string>): void {
    const keep = new Set(keepKeys);
    for (const k of this.hits.keys()) if (!keep.has(k)) this.hits.delete(k);
  }
}
