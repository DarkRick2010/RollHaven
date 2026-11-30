import { describe, expect, it } from "vitest";
import { FACE_ROTATION, FACE_VALUE, faceTowardViewer, hashId, planDie, type FaceName } from "./face3d";
import type { FateDie } from "./fate";

describe("faces do dado Fate 3D", () => {
  it("6 faces: duas +, duas −, duas neutras", () => {
    const counts = Object.values(FACE_VALUE).reduce<Record<string, number>>((c, v) => ((c[v] = (c[v] ?? 0) + 1), c), {});
    expect(counts).toEqual({ "1": 2, "-1": 2, "0": 2 });
  });

  it("a rotação de cada face realmente a deixa voltada para quem olha", () => {
    for (const face of Object.keys(FACE_ROTATION) as FaceName[]) {
      expect(faceTowardViewer({ ...FACE_ROTATION[face], z: 0 })).toBe(face);
    }
  });

  it.each<[FateDie, number]>([[-1, -1], [0, 0], [1, 1]])("resultado %i termina numa face de valor %i (1.000 ids diferentes)", (value) => {
    for (let i = 0; i < 1000; i++) {
      const plan = planDie(value, `roll-${i}-${value}`);
      expect(FACE_VALUE[plan.face]).toBe(value);
      // A orientação final, com as voltas extras, mostra exatamente essa face.
      expect(faceTowardViewer(plan.end)).toBe(plan.face);
    }
  });

  it("as duas faces de mesmo valor são usadas (variação visual)", () => {
    const faces = new Set(Array.from({ length: 50 }, (_, i) => planDie(1, `id-${i}`).face));
    expect(faces).toEqual(new Set(["front", "back"]));
  });

  it("recusa valores que não são do 1dF", () => {
    for (const bad of [2, -2, 0.5, Number.NaN] as unknown as FateDie[]) expect(() => planDie(bad, "x")).toThrow(RangeError);
  });
});

describe("consistência entre clientes", () => {
  it("mesmo id e mesmo resultado → mesmo plano de animação (determinístico)", () => {
    const id = "6f1c2a9e-1111-4222-8333-944455556666";
    expect(planDie(1, id)).toEqual(planDie(1, id));
    expect(hashId(id)).toBe(hashId(id));
  });

  it("o plano não usa nenhuma fonte aleatória", () => {
    const real = Math.random;
    const realCrypto = globalThis.crypto.getRandomValues;
    Math.random = () => {
      throw new Error("Math.random usado");
    };
    globalThis.crypto.getRandomValues = (() => {
      throw new Error("crypto usado");
    }) as typeof crypto.getRandomValues;
    try {
      expect(() => planDie(0, "abc")).not.toThrow();
    } finally {
      Math.random = real;
      globalThis.crypto.getRandomValues = realCrypto;
    }
  });

  it("ids diferentes variam o lançamento (giro, deriva, quiques)", () => {
    const plans = Array.from({ length: 30 }, (_, i) => planDie(1, `r${i}`));
    expect(new Set(plans.map((p) => `${p.end.x}/${p.end.y}/${p.driftX}/${p.bounces}`)).size).toBeGreaterThan(5);
  });
});
