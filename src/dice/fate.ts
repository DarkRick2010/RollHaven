// Motor de rolagem da mesa: UM dado Fate (1dF). Puro e sem dependências de UI ou Owlbear.
// Regra da mesa: resultado = dado (−1, 0 ou +1) + perícia + modificador.
// A comparação e os Quatro Resultados seguem o FATE Básico (Fate Core SRD, "Four Outcomes").

export type FateDie = -1 | 0 | 1;

/** Returns one uniformly random byte (0–255). Injectable so tests can force the die. */
export type ByteSource = () => number;

/** Browser CSPRNG. */
export const cryptoBytes: ByteSource = () => crypto.getRandomValues(new Uint8Array(1))[0]!;

/**
 * One Fate die. 255 is rejected because 256 is not divisible by 3:
 * accepting 0–254 gives exactly 85 bytes per face, so −1, 0 and +1 each have probability 1/3.
 */
export function rollFateDie(next: ByteSource = cryptoBytes): FateDie {
  for (let tries = 0; tries < 1000; tries++) {
    const b = next();
    if (!Number.isInteger(b) || b < 0 || b > 255) throw new RangeError(`Byte aleatório inválido: ${b}`);
    if (b < 255) return ((b % 3) - 1) as FateDie;
  }
  // Only reachable with a broken source that keeps returning 255.
  throw new Error("Fonte aleatória com defeito: rejeitou 1000 bytes seguidos.");
}

export type Outcome = "fail" | "tie" | "success" | "style";

export const OUTCOME_LABEL: Record<Outcome, string> = {
  fail: "Falha",
  tie: "Empate",
  success: "Sucesso",
  style: "Sucesso com Estilo",
};

/** Four Outcomes: below = fail, equal = tie, +1/+2 = success, +3 or more = success with style. */
export function classify(shifts: number): Outcome {
  if (!Number.isInteger(shifts)) throw new RangeError(`Diferença deve ser inteira: ${shifts}`);
  if (shifts < 0) return "fail";
  if (shifts === 0) return "tie";
  return shifts >= 3 ? "style" : "success";
}

export type TargetKind = "difficulty" | "opposition";

export interface RollInput {
  skill: { name: string; rating: number };
  /** Soma de bônus/penalidades (ex.: +2 por invocar um aspecto). */
  modifier: number;
  /** Ausente = rolagem sem alvo (ex.: o outro lado ainda vai rolar). */
  target?: { kind: TargetKind; value: number };
}

export interface RollResult {
  die: FateDie;
  skill: { name: string; rating: number };
  modifier: number;
  total: number;
  target?: { kind: TargetKind; value: number };
  /** total − alvo; só existe quando há alvo. */
  shifts?: number;
  outcome?: Outcome;
}

/** Limits keep typos ("200") from producing absurd results; they are far beyond normal play. */
export const LIMITS = { rating: [-10, 20], modifier: [-20, 20], target: [-10, 30] } as const;

function checkInt(value: number, name: string, [min, max]: readonly [number, number]) {
  if (!Number.isInteger(value)) throw new RangeError(`${name} deve ser um número inteiro.`);
  if (value < min || value > max) throw new RangeError(`${name} deve estar entre ${min} e ${max}.`);
}

/** Pure: same input + same die → same result. */
export function resolveRoll(input: RollInput, die: FateDie): RollResult {
  if (die !== -1 && die !== 0 && die !== 1) throw new RangeError("O dado Fate deve ser -1, 0 ou +1.");
  checkInt(input.skill.rating, "O nível da perícia", LIMITS.rating);
  checkInt(input.modifier, "O modificador", LIMITS.modifier);
  if (input.target) checkInt(input.target.value, "A dificuldade", LIMITS.target);

  const total = die + input.skill.rating + input.modifier;
  const result: RollResult = { die, skill: { ...input.skill }, modifier: input.modifier, total };
  if (input.target) {
    result.target = { ...input.target };
    result.shifts = total - input.target.value;
    result.outcome = classify(result.shifts);
  }
  return result;
}

/** Roll one die and resolve. */
export function rollTest(input: RollInput, next: ByteSource = cryptoBytes): RollResult {
  return resolveRoll(input, rollFateDie(next));
}
