// Turns PDF form fields into a Sheet. Each sheet template is a declarative profile;
// supporting a new template means adding a profile, not changing the parser.
import { LADDER, ladderValue, normalize } from "./ladder";
import { emptySheet, parseStunts, sortSkills, type Sheet } from "./model";

/** Field name → text value, as read from the PDF form. */
export type PdfFields = Map<string, string>;

type TextKey = "name" | "highConcept" | "trouble" | "stunts" | "extras" | "description";

export interface SheetProfile {
  id: string;
  label: string;
  /** Accepted field names for each text attribute (compared without accents/case). */
  text: Record<TextKey, string[]>;
  /** Extra aspect fields; capture group 1 orders them. Tested against the normalized name. */
  aspect: RegExp;
  /** Skill fields; capture group 1 is the ladder adjective that gives the level. */
  skill: RegExp;
}

const POSITIVE_WORDS = LADDER.filter((r) => r.value > 0).map((r) => normalize(r.label)).join("|");

/** Ficha oficial FATE Básico em PT-BR (campos "Ótimo1", "Bom2", "Aspecto 3"...). */
export const FATE_BASICO_PTBR: SheetProfile = {
  id: "fate-basico-ptbr",
  label: "FATE Básico (PT-BR)",
  text: {
    name: ["Nome"],
    highConcept: ["Aspecto Principal", "Conceito"],
    trouble: ["Dificuldades", "Dificuldade"],
    stunts: ["Façanhas"],
    extras: ["Extras"],
    description: ["Descrição"],
  },
  aspect: /^aspecto\s*(\d+)$/,
  skill: new RegExp(`^(${POSITIVE_WORDS})\\s*\\d*$`),
};

export const PROFILES: SheetProfile[] = [FATE_BASICO_PTBR];

export interface ImportResult {
  sheet: Sheet;
  profile: SheetProfile | null;
  /** Non-empty fields the profile did not use, so the player can copy them by hand. */
  unrecognized: [string, string][];
  warnings: string[];
}

function countSkillFields(profile: SheetProfile, fields: PdfFields): number {
  let n = 0;
  for (const name of fields.keys()) if (profile.skill.test(normalize(name))) n++;
  return n;
}

/** Picks the profile that recognizes the most skill fields; null if none recognizes any. */
export function detectProfile(fields: PdfFields, profiles = PROFILES): SheetProfile | null {
  let best: SheetProfile | null = null;
  let bestCount = 0;
  for (const p of profiles) {
    const n = countSkillFields(p, fields);
    if (n > bestCount) [best, bestCount] = [p, n];
  }
  return best;
}

export function importFields(fields: PdfFields, fileName?: string, profiles = PROFILES): ImportResult {
  const profile = detectProfile(fields, profiles);
  const sheet = emptySheet({ kind: "pdf", profile: profile?.id, fileName });
  const unrecognized: [string, string][] = [];
  const warnings: string[] = [];

  if (!profile) {
    for (const [k, v] of fields) if (v.trim()) unrecognized.push([k, v]);
    warnings.push("Modelo de ficha não reconhecido. Preencha os dados manualmente; os campos encontrados estão listados abaixo.");
    return { sheet, profile, unrecognized, warnings };
  }

  const textByName = new Map<string, TextKey>();
  for (const key of Object.keys(profile.text) as TextKey[])
    for (const alias of profile.text[key]) textByName.set(normalize(alias), key);

  const aspects: [number, string][] = [];
  const skillLevel = new Map<string, { name: string; rating: number }>(); // normalized name → best

  for (const [rawName, rawValue] of fields) {
    const name = normalize(rawName);
    const value = rawValue.trim();
    const textKey = textByName.get(name);
    if (textKey) {
      if (value) {
        if (textKey === "stunts") sheet.stunts = parseStunts(value);
        else sheet[textKey] = value;
      }
      continue;
    }
    const aspect = profile.aspect.exec(name);
    if (aspect) {
      if (value) aspects.push([Number(aspect[1]), value]);
      continue;
    }
    const skill = profile.skill.exec(name);
    if (skill) {
      const rating = ladderValue(skill[1]!)!;
      // A box occasionally holds more than one skill ("Lutar, Atirar").
      for (const part of value.split(/[,;\n/]+/)) {
        const skillName = part.trim();
        if (!skillName) continue;
        const key = normalize(skillName);
        const prev = skillLevel.get(key);
        if (prev && prev.rating !== rating) {
          warnings.push(`"${skillName}" aparece em dois níveis (+${prev.rating} e +${rating}); mantido o maior.`);
        }
        if (!prev || rating > prev.rating) skillLevel.set(key, { name: skillName, rating });
      }
      continue;
    }
    if (value) unrecognized.push([rawName, value]);
  }

  sheet.aspects = aspects.sort((a, b) => a[0] - b[0]).map(([, v]) => v);
  sheet.skills = sortSkills([...skillLevel.values()]);
  return { sheet, profile, unrecognized, warnings };
}
