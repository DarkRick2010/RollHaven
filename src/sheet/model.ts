import { MAX_RATING, MIN_RATING, normalize } from "./ladder";

export interface Skill {
  name: string;
  rating: number;
}

export interface Stunt {
  name: string;
  text: string;
}

export interface StressBox {
  value: number;
  checked: boolean;
}

export interface StressTrack {
  label: string;
  boxes: StressBox[];
}

export interface Consequence {
  label: string;
  value: number;
  text: string;
}

export interface Sheet {
  id: string;
  name: string;
  highConcept: string;
  trouble: string;
  /** Aspectos além do conceito e da dificuldade. */
  aspects: string[];
  skills: Skill[];
  /** v2: lista. Fichas v1 guardavam um texto único; `normalizeSheet` converte ao ler. */
  stunts: Stunt[];
  extras: string;
  description: string;
  /** Recursos (v2). Só acompanhamento: nenhuma regra automática. */
  fatePoints: number;
  refresh: number | null;
  stress: StressTrack[];
  consequences: Consequence[];
  /** Incrementado a cada gravação; detecta edição concorrente (v2). */
  revision: number;
  source: { kind: "pdf" | "json" | "manual"; profile?: string; fileName?: string };
  createdAt: number;
  updatedAt: number;
  // --- Fase 7: campanha (todos opcionais na leitura; fichas antigas recebem padrões seguros) ---
  /** Personagem de jogador ou NPC da campanha do mestre. */
  kind: "pc" | "npc";
  /** Compartilhar (cifrada) com o(s) mestre(s) da sala. Fichas antigas: desligado. */
  shareWithGm: boolean;
  /** Jogador do Owlbear dono da ficha (Player.id estável); null até a identidade ser conhecida. */
  owner: Person | null;
  /** Quem criou a ficha. */
  author: Person | null;
  /** Último editor (o mestre, quando ele altera a ficha de um jogador). */
  lastEditor: Editor | null;
  /** NPCs pertencem à campanha de uma sala; fichas pessoais têm null. */
  roomId: string | null;
  /** Id da última edição do mestre aplicada (idempotência). */
  lastEditId: string | null;
}

export interface Person {
  id: string | null;
  name: string;
}

export interface Editor extends Person {
  role: "GM" | "PLAYER";
}

export const MAX_RESOURCE = 99;

/**
 * Estrutura impressa na ficha oficial de FATE Básico (modelo preenchível): estresse físico e mental
 * com caixas 1–4; consequências Suave 2, Suave 2, Moderada 4, Severa 6. Só o ponto de partida:
 * tudo é editável, nada é aplicado automaticamente.
 */
export function defaultResources(): Pick<Sheet, "fatePoints" | "refresh" | "stress" | "consequences"> {
  const boxes = () => [1, 2, 3, 4].map((value) => ({ value, checked: false }));
  return {
    fatePoints: 0,
    refresh: null,
    stress: [{ label: "Físico", boxes: boxes() }, { label: "Mental", boxes: boxes() }],
    consequences: [
      { label: "Suave", value: 2, text: "" },
      { label: "Suave", value: 2, text: "" },
      { label: "Moderada", value: 4, text: "" },
      { label: "Severa", value: 6, text: "" },
    ],
  };
}

/**
 * Texto livre de façanhas (PDF ou ficha v1) → lista. Parágrafos separados por linha em branco;
 * "Nome - descrição" vira nome + descrição, senão tudo fica na descrição.
 */
export function parseStunts(text: string): Stunt[] {
  return text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const m = /^([^\n]{1,60}?)\s+[-–—:]\s+([\s\S]+)$/.exec(p);
      return m ? { name: m[1]!.trim(), text: m[2]!.trim() } : { name: "", text: p };
    });
}

/** Inverse of parseStunts, for the plain-text field of the import review editor. */
export function stuntsToText(stunts: Stunt[]): string {
  return stunts.map((s) => (s.name ? `${s.name} - ${s.text}` : s.text)).join("\n\n");
}

/** Campaign fields for sheets stored before Phase 7: personal, private, owner unknown. */
export function campaignDefaults(): Pick<Sheet, "kind" | "shareWithGm" | "owner" | "author" | "lastEditor" | "roomId" | "lastEditId"> {
  return { kind: "pc", shareWithGm: false, owner: null, author: null, lastEditor: null, roomId: null, lastEditId: null };
}

const person = (v: unknown): Person | null => {
  const o = v as Record<string, unknown> | null;
  if (!o || typeof o !== "object" || typeof o.name !== "string") return null;
  return { id: typeof o.id === "string" ? o.id : null, name: o.name };
};

const num = (v: unknown, fallback: number, min = 0, max = MAX_RESOURCE) =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : fallback;
const txt = (v: unknown) => (typeof v === "string" ? v : "");

/**
 * Brings any stored sheet (v1 or v2) to the current shape without losing data.
 * Read-only conversion: nothing is written back until the player edits the sheet.
 */
export function normalizeSheet(raw: Sheet | (Omit<Sheet, "stunts"> & { stunts: unknown })): Sheet {
  const r = raw as unknown as Record<string, unknown>;
  const defaults = defaultResources();
  const stunts = Array.isArray(r.stunts)
    ? (r.stunts as unknown[]).map((x) => ({ name: txt((x as Stunt)?.name), text: txt((x as Stunt)?.text) }))
    : parseStunts(txt(r.stunts));
  const stress = Array.isArray(r.stress)
    ? (r.stress as unknown[]).map((t) => ({
        label: txt((t as StressTrack)?.label),
        boxes: Array.isArray((t as StressTrack)?.boxes)
          ? (t as StressTrack).boxes.map((b) => ({ value: num(b?.value, 1), checked: b?.checked === true }))
          : [],
      }))
    : defaults.stress;
  const consequences = Array.isArray(r.consequences)
    ? (r.consequences as unknown[]).map((c) => ({
        label: txt((c as Consequence)?.label), value: num((c as Consequence)?.value, 0), text: txt((c as Consequence)?.text),
      }))
    : defaults.consequences;
  return {
    ...(raw as Sheet),
    stunts,
    fatePoints: num(r.fatePoints, defaults.fatePoints),
    refresh: r.refresh === null || r.refresh === undefined ? null : num(r.refresh, 0),
    stress,
    consequences,
    revision: num(r.revision, 0, 0, Number.MAX_SAFE_INTEGER),
    kind: r.kind === "npc" ? "npc" : "pc",
    shareWithGm: r.shareWithGm === true,
    owner: person(r.owner),
    author: person(r.author),
    lastEditor: person(r.lastEditor) && (r.lastEditor as Editor).role
      ? { ...person(r.lastEditor)!, role: (r.lastEditor as Editor).role === "GM" ? "GM" : "PLAYER" }
      : null,
    roomId: typeof r.roomId === "string" ? r.roomId : null,
    lastEditId: typeof r.lastEditId === "string" ? r.lastEditId : null,
  };
}

export function newId(): string {
  return crypto.randomUUID();
}

export function emptySheet(source: Sheet["source"] = { kind: "manual" }, kind: Sheet["kind"] = "pc"): Sheet {
  const now = Date.now();
  return {
    id: newId(), name: "", highConcept: "", trouble: "", aspects: [], skills: [],
    stunts: [], extras: "", description: "", ...defaultResources(), revision: 0, source, createdAt: now, updatedAt: now,
    ...campaignDefaults(), kind, shareWithGm: kind === "pc", // new sheets: shared with the GM by default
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
    stunts: sheet.stunts.map((s) => ({ name: s.name.trim(), text: s.text.trim() })).filter((s) => s.name || s.text),
    extras: sheet.extras.trim(),
    description: sheet.description.trim(),
    updatedAt: Date.now(),
  };
}
