// A escada de adjetivos do FATE Básico (edição brasileira).

export const LADDER = [
  { value: 8, label: "Lendário" },
  { value: 7, label: "Épico" },
  { value: 6, label: "Fantástico" },
  { value: 5, label: "Excepcional" },
  { value: 4, label: "Ótimo" },
  { value: 3, label: "Bom" },
  { value: 2, label: "Razoável" },
  { value: 1, label: "Regular" },
  { value: 0, label: "Medíocre" },
  { value: -1, label: "Ruim" },
  { value: -2, label: "Terrível" },
] as const;

export const MIN_RATING = -2;
export const MAX_RATING = 8;

/** Lowercase without accents, so "Ótimo", "otimo" and NFD-encoded text all compare equal. */
export function normalize(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
}

const BY_WORD = new Map<string, number>(LADDER.map((r) => [normalize(r.label), r.value]));

export function ladderValue(word: string): number | undefined {
  return BY_WORD.get(normalize(word));
}

export function ladderLabel(value: number): string {
  return LADDER.find((r) => r.value === value)?.label ?? formatRating(value);
}

export function formatRating(value: number): string {
  return value >= 0 ? `+${value}` : `${value}`;
}
