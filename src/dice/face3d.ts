// Visual mapping of a 1dF result onto a 3D cube. Purely presentational: the result always comes
// from the 1dF engine (src/dice/fate.ts) or from the validated room message — never from here.
import type { FateDie } from "./fate";

/** Cube faces (CSS 3D): two "+", two "−", two blank, like a physical Fate die. */
export type FaceName = "front" | "back" | "right" | "left" | "top" | "bottom";

export const FACE_VALUE: Record<FaceName, FateDie> = {
  front: 1, back: 1,
  right: -1, left: -1,
  top: 0, bottom: 0,
};

/** Rotation (degrees, applied as rotateX then rotateY) that brings each face to the viewer. */
export const FACE_ROTATION: Record<FaceName, { x: number; y: number }> = {
  front: { x: 0, y: 0 },
  back: { x: 0, y: 180 },
  right: { x: 0, y: -90 },
  left: { x: 0, y: 90 },
  top: { x: -90, y: 0 },
  bottom: { x: 90, y: 0 },
};

const FACES_BY_VALUE: Record<string, FaceName[]> = {
  "1": ["front", "back"],
  "-1": ["right", "left"],
  "0": ["top", "bottom"],
};

/** FNV-1a: stable 32-bit hash of the roll id, so every client derives the same visual variation. */
export function hashId(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export interface DiePlan {
  face: FaceName;
  /** Final rotation, including the extra full spins (multiples of 360° keep the face). */
  end: { x: number; y: number; z: number };
  /** Horizontal drift of the throw, in px, and how high it starts. */
  driftX: number;
  /** Number of bounces after the first impact (2 or 3). */
  bounces: number;
}

/**
 * Deterministic animation plan for a roll: same id + same result → same plan on every client.
 * Throws on anything that is not -1, 0 or +1 (the animation must never invent a value).
 */
export function planDie(value: FateDie, id: string): DiePlan {
  const faces = FACES_BY_VALUE[String(value)];
  if (!faces || (value !== -1 && value !== 0 && value !== 1)) throw new RangeError(`Valor de dado inválido: ${value}`);
  const h = hashId(id);
  const face = faces[h & 1]!;
  const base = FACE_ROTATION[face];
  const spinsX = 2 + ((h >>> 1) % 2); // 2–3 full turns
  const spinsY = 1 + ((h >>> 2) % 3); // 1–3 full turns
  const zTurns = (h >>> 4) % 2 === 0 ? 1 : -1;
  return {
    face,
    end: { x: base.x + 360 * spinsX, y: base.y + 360 * spinsY, z: 360 * zTurns },
    driftX: ((h >>> 6) % 41) - 20, // −20…+20 px
    bounces: 2 + ((h >>> 12) % 2),
  };
}

/**
 * Which face points at the viewer after rotateX(x) rotateY(y) rotateZ(z)?
 * Used by the tests to prove the final orientation shows the right face.
 */
export function faceTowardViewer(rot: { x: number; y: number; z: number }): FaceName {
  const r = (d: number) => (d * Math.PI) / 180;
  const [cx, sx, cy, sy, cz, sz] = [Math.cos(r(rot.x)), Math.sin(r(rot.x)), Math.cos(r(rot.y)), Math.sin(r(rot.y)), Math.cos(r(rot.z)), Math.sin(r(rot.z))];
  // CSS composes left-to-right as matrix products: M = Rx · Ry · Rz; a local normal n becomes M·n.
  const mul = (a: number[][], b: number[][]) => a.map((row) => b[0]!.map((_, j) => row.reduce((s, v, k) => s + v * b[k]![j]!, 0)));
  const Rx = [[1, 0, 0], [0, cx, -sx], [0, sx, cx]];
  const Ry = [[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]];
  const Rz = [[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]];
  const M = mul(mul(Rx, Ry), Rz);
  // Local outward normals in CSS space (x right, y DOWN, z toward the viewer).
  const normals: Record<FaceName, [number, number, number]> = {
    front: [0, 0, 1], back: [0, 0, -1], right: [1, 0, 0], left: [-1, 0, 0], top: [0, -1, 0], bottom: [0, 1, 0],
  };
  let best: FaceName = "front";
  let bestZ = -Infinity;
  for (const [name, n] of Object.entries(normals) as [FaceName, [number, number, number]][]) {
    const z = M[2]![0]! * n[0] + M[2]![1]! * n[1] + M[2]![2]! * n[2];
    if (z > bestZ) [best, bestZ] = [name, z];
  }
  return best;
}
