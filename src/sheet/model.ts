import { MAX_RATING, MIN_RATING, normalize } from "./ladder";

export interface Skill {
  name: string;
  rating: number;
}

export interface Sheet {
  id: string;
  name: string;
  highConcept: string;
  trouble: string;
  /** Aspectos além do conceito e da dificuldade. */
  aspects: string[];
  skills: Skill[];
  stunts: string;
  extras: string;
  description: string;
  source: { kind: "pdf" | "json" | "manual"; profile?: string; fileName?: string };
  createdAt: number;
  updatedAt: number;
}

export function newId(): string {
  return crypto.randomUUID();
}

export function emptySheet(source: Sheet["source"] = { kind: "manual" }): Sheet {
  const now = Date.now();
  return {
    id: newId(), name: "", highConcept: "", trouble: "", aspects: [], skills: [],
    stunts: "", extras: "", description: "", source, createdAt: now, updatedAt: now,
  };
}

/** Highest rating first, then alphabetical. */
export function sortSkills(skills: Skill[]): Skill[] {
  return [...skills].sort((a, b) => b.rating - a.rating || a.name.localeCompare(b.name, "pt-BR"));
}

/**
 * Non-blocking problems worth showing the player (tables often bend the skill pyramid on purpose).
 * A missing name is blocking and reported by `blockingProblem` instead.
 */
export function sheetWarnings(sheet: Sheet): string[] {
  const w: string[] = [];
  const named = sheet.skills.filter((s) => s.name.trim());
  if (named.length < sheet.skills.length) w.push("Há perícia sem nome; ela será ignorada.");
  if (named.length === 0) w.push("Nenhuma perícia definida.");

  const seen = new Map<string, number>();
  for (const s of named) {
    const k = normalize(s.name);
    seen.set(k, (seen.get(k) ?? 0) + 1);
    if (!Number.isInteger(s.rating) || s.rating < MIN_RATING || s.rating > MAX_RATING)
      w.push(`Nível inválido em "${s.name}": ${s.rating}.`);
  }
  for (const [k, n] of seen) if (n > 1) w.push(`Perícia repetida: "${named.find((s) => normalize(s.name) === k)!.name}".`);

  // Pirâmide: cada nível não pode ter mais perícias que o nível logo abaixo (FATE Básico).
  const count = (r: number) => named.filter((s) => s.rating === r).length;
  for (let r = MAX_RATING; r >= 2; r--) {
    if (count(r) > count(r - 1)) w.push(`Pirâmide de perícias irregular: ${count(r)} no nível +${r} e ${count(r - 1)} no +${r - 1}.`);
  }
  return w;
}

export function blockingProblem(sheet: Sheet): string | null {
  return sheet.name.trim() ? null : "Informe o nome do personagem.";
}

/** Trims text, drops empty aspects and unnamed skills. Run before saving. */
export function cleanSheet(sheet: Sheet): Sheet {
  return {
    ...sheet,
    name: sheet.name.trim(),
    highConcept: sheet.highConcept.trim(),
    trouble: sheet.trouble.trim(),
    aspects: sheet.aspects.map((a) => a.trim()).filter(Boolean),
    skills: sortSkills(sheet.skills.map((s) => ({ name: s.name.trim(), rating: s.rating })).filter((s) => s.name)),
    stunts: sheet.stunts.trim(),
    extras: sheet.extras.trim(),
    description: sheet.description.trim(),
    updatedAt: Date.now(),
  };
}
