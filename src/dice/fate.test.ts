import { describe, expect, it } from "vitest";
import {
  classify, cryptoBytes, resolveRoll, rollFateDie, rollTest,
  type ByteSource, type FateDie, type RollInput,
} from "./fate";

/** Deterministic byte source that replays a fixed sequence. */
const bytes = (...seq: number[]): ByteSource => {
  let i = 0;
  return () => {
    if (i >= seq.length) throw new Error("sequência de teste esgotada");
    return seq[i++]!;
  };
};
// Byte → face mapping: b % 3 - 1, so 0 → -1, 1 → 0, 2 → +1.
const FACE_BYTE: Record<FateDie, number> = { [-1]: 0, 0: 1, 1: 2 };
const forced = (d: FateDie) => bytes(FACE_BYTE[d]);

const input = (rating: number, modifier = 0, target?: number): RollInput => ({
  skill: { name: "Lutar", rating },
  modifier,
  target: target === undefined ? undefined : { kind: "difficulty", value: target },
});

describe("dado Fate (1dF)", () => {
  it("todos os 256 bytes: 255 é rejeitado e 0–254 dão exatamente 85 de cada face (1/3 cada)", () => {
    const counts = { [-1]: 0, 0: 0, 1: 0 } as Record<FateDie, number>;
    for (let b = 0; b < 255; b++) counts[rollFateDie(bytes(b))]++;
    expect(counts).toEqual({ [-1]: 85, 0: 85, 1: 85 });
    // 255 is skipped; the die uses the next byte.
    expect(rollFateDie(bytes(255, 2))).toBe(1);
    expect(rollFateDie(bytes(255, 255, 0))).toBe(-1);
  });

  it("só produz -1, 0 ou +1", () => {
    for (let i = 0; i < 10_000; i++) expect([-1, 0, 1]).toContain(rollFateDie());
  });

  it("CSPRNG real: as três faces aparecem com frequência 1/3 (qui-quadrado, 300 mil dados)", () => {
    const n = 300_000;
    const counts = [0, 0, 0];
    for (let i = 0; i < n; i++) counts[rollFateDie(cryptoBytes) + 1]!++;
    const expected = n / 3;
    const chi2 = counts.reduce((s, c) => s + (c - expected) ** 2 / expected, 0);
    // gl = 2; o valor crítico para p = 1e-6 é ~27,6. Um gerador correto falha 1 vez em 1 milhão.
    expect(chi2).toBeLessThan(27.6);
    for (const c of counts) expect(Math.abs(c / n - 1 / 3)).toBeLessThan(0.005);
  });

  it("recusa fonte aleatória quebrada em vez de travar", () => {
    expect(() => rollFateDie(() => 255)).toThrow(/defeito/);
    expect(() => rollFateDie(() => 256)).toThrow(RangeError);
    expect(() => rollFateDie(() => -1)).toThrow(RangeError);
    expect(() => rollFateDie(() => 1.5)).toThrow(RangeError);
  });

  it("consome exatamente um byte por rolagem (um único dado)", () => {
    let calls = 0;
    rollTest(input(3), () => (calls++, 1));
    expect(calls).toBe(1);
  });
});

describe("resultado = dado + perícia + modificador", () => {
  it.each<[FateDie, number]>([[-1, 2], [0, 3], [1, 4]])("exemplo da mesa: Lutar +3, dado %i → %i", (die, total) => {
    const r = resolveRoll(input(3), die);
    expect(r.total).toBe(total);
    expect(r.die).toBe(die);
  });

  it.each<[FateDie, number, number, number]>([
    [1, 3, 2, 6],
    [0, 2, -1, 1],
    [-1, 0, 0, -1],
    [-1, -2, 0, -3],
    [-1, -10, -20, -31], // limites mínimos
    [1, 20, 20, 41], // limites máximos
  ])("dado %i, perícia %i, mod %i → %i", (die, rating, mod, total) => {
    expect(resolveRoll(input(rating, mod), die).total).toBe(total);
  });

  it("com um único dado o total só varia de −1 a +1 em torno de perícia + modificador", () => {
    const totals = ([-1, 0, 1] as FateDie[]).map((d) => resolveRoll(input(3, 1), d).total);
    expect(totals).toEqual([3, 4, 5]);
  });

  it("sem alvo não há diferença nem classificação", () => {
    const r = resolveRoll(input(3), 0);
    expect(r.target).toBeUndefined();
    expect(r.shifts).toBeUndefined();
    expect(r.outcome).toBeUndefined();
  });

  it("não altera a entrada nem compartilha objetos", () => {
    const inp = { ...input(2, 1), target: { kind: "difficulty" as const, value: 2 } };
    const r = resolveRoll(inp, 1);
    r.skill.rating = 9;
    r.target!.value = 9;
    expect(inp.skill.rating).toBe(2);
    expect(inp.target.value).toBe(2);
  });
});

describe("classificação (Quatro Resultados do FATE Básico, inalterada)", () => {
  it.each([
    [-10, "fail"], [-1, "fail"], [0, "tie"], [1, "success"], [2, "success"], [3, "style"], [4, "style"], [12, "style"],
  ] as const)("diferença %i → %s", (shifts, outcome) => expect(classify(shifts)).toBe(outcome));

  it("recusa diferença fracionada", () => expect(() => classify(0.5)).toThrow(RangeError));

  it("Lutar +3 contra Razoável (+2): os três resultados do dado", () => {
    expect(resolveRoll(input(3, 0, 2), -1)).toMatchObject({ total: 2, shifts: 0, outcome: "tie" });
    expect(resolveRoll(input(3, 0, 2), 0)).toMatchObject({ total: 3, shifts: 1, outcome: "success" });
    expect(resolveRoll(input(3, 0, 2), 1)).toMatchObject({ total: 4, shifts: 2, outcome: "success" });
  });

  it("fronteiras exatas de cada faixa", () => {
    expect(resolveRoll(input(2, 0, 3), 0).outcome).toBe("fail"); // 2 vs 3
    expect(resolveRoll(input(2, 0, 2), 0).outcome).toBe("tie"); // 2 vs 2
    expect(resolveRoll(input(2, 0, 0), 0).outcome).toBe("success"); // +2
    expect(resolveRoll(input(2, 0, -1), 0).outcome).toBe("style"); // +3
  });

  it("o modificador entra na comparação", () => {
    // Lutar +3, dado +1, mod +2 = +6 contra Ótimo (+4) → diferença +2, sucesso
    expect(resolveRoll(input(3, 2, 4), 1)).toMatchObject({ total: 6, shifts: 2, outcome: "success", target: { kind: "difficulty", value: 4 } });
  });

  it("oposição ativa usa a mesma comparação", () => {
    const r = resolveRoll({ ...input(4), target: { kind: "opposition", value: 5 } }, 1);
    expect(r).toMatchObject({ total: 5, shifts: 0, outcome: "tie", target: { kind: "opposition" } });
  });

  it("casos extremos: melhor e pior dado contra os extremos da escada", () => {
    expect(resolveRoll(input(0, 0, 8), 1).outcome).toBe("fail"); // +1 vs Lendário
    expect(resolveRoll(input(8, 0, -2), -1).outcome).toBe("style"); // +7 vs Terrível: +9
  });
});

describe("validação de entrada", () => {
  it.each([
    ["dado +2", () => resolveRoll(input(0), 2 as FateDie)],
    ["dado fracionado", () => resolveRoll(input(0), 0.5 as FateDie)],
    ["dado ausente", () => resolveRoll(input(0), undefined as unknown as FateDie)],
    ["perícia fracionada", () => resolveRoll(input(1.5), 0)],
    ["modificador NaN", () => resolveRoll(input(0, Number.NaN), 0)],
    ["modificador absurdo", () => resolveRoll(input(0, 200), 0)],
    ["dificuldade infinita", () => resolveRoll(input(0, 0, Infinity), 0)],
  ])("recusa %s", (_, fn) => expect(fn).toThrow(RangeError));
});

describe("rollTest", () => {
  it.each<[FateDie, number]>([[-1, 3], [0, 4], [1, 5]])("dado forçado %i com Ótimo +4 → total %i", (die, total) => {
    expect(rollTest(input(4), forced(die))).toMatchObject({ die, total });
  });

  it("usa o CSPRNG quando nenhuma fonte é passada", () => {
    const r = rollTest(input(2));
    expect([-1, 0, 1]).toContain(r.die);
    expect(r.total).toBe(2 + r.die);
  });
});
