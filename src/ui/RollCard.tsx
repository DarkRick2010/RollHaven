import { useState } from "preact/hooks";
import { LIMITS, type RollInput, type TargetKind } from "../dice/fate";
import { formatRating, LADDER } from "../sheet/ladder";
import type { Sheet } from "../sheet/model";

interface Props {
  sheet: Sheet | null;
  error: string | null;
  /** Chosen skill by name (survives autosave/edits); null = first skill; UNLISTED_SKILL = "Outra perícia". */
  skillName: string | null;
  onSkillChange(name: string | null): void;
  onRoll(input: RollInput): void;
}

export const UNLISTED_SKILL = "";

type Mode = TargetKind | "none";

/** SRD: "pick Fair (+2)" when the GM can't decide on a difficulty. */
const DEFAULT_DIFFICULTY = 2;

const toInt = (s: string) => (s.trim() === "" || s.trim() === "-" ? 0 : Number(s));

export function RollCard({ sheet, error, skillName, onSkillChange, onRoll }: Props) {
  const skills = (sheet?.skills ?? []).filter((s) => s.name.trim());
  const found = skills.find((s) => s.name === skillName);
  const chosen = skillName === UNLISTED_SKILL ? null : (found ?? skills[0] ?? null);
  const [mode, setMode] = useState<Mode>("difficulty");
  const [difficulty, setDifficulty] = useState(DEFAULT_DIFFICULTY);
  const [opposition, setOpposition] = useState("0");
  const [modifier, setModifier] = useState("0");

  const skill = chosen ?? { name: "Outra perícia", rating: 0 };
  const mod = toInt(modifier);
  const bump = (delta: number) =>
    setModifier(String(Math.max(LIMITS.modifier[0], Math.min(LIMITS.modifier[1], (Number.isInteger(mod) ? mod : 0) + delta))));

  const roll = () => {
    const target = mode === "difficulty" ? { kind: mode, value: difficulty }
      : mode === "opposition" ? { kind: mode, value: toInt(opposition) }
      : undefined;
    onRoll({ skill: { name: skill.name, rating: skill.rating }, modifier: mod, target });
  };

  const targetValue = mode === "difficulty" ? difficulty : mode === "opposition" ? toInt(opposition) : null;

  return (
    <section class="panel roll-panel" id="roll-card" aria-label="Realizar teste">
      <div class="panel-head"><h2>Teste</h2></div>
      <div class="form">
        <label class="field">
          Perícia
          <select class="skill-select" value={chosen?.name ?? UNLISTED_SKILL} onChange={(e) => onSkillChange(e.currentTarget.value)}>
            {skills.map((s) => <option key={s.name} value={s.name}>{formatRating(s.rating)} {s.name}</option>)}
            <option value={UNLISTED_SKILL}>+0 Outra (Medíocre)</option>
          </select>
        </label>

        <div class="field">
          <span class="field-label">Contra</span>
          <div class="segmented" role="radiogroup" aria-label="Tipo de alvo">
            {([["difficulty", "Dificuldade"], ["opposition", "Oposição"], ["none", "Sem alvo"]] as const).map(([m, label]) => (
              <button key={m} role="radio" aria-checked={mode === m} class={mode === m ? "on" : ""} onClick={() => setMode(m)}>{label}</button>
            ))}
          </div>
        </div>

        <div class="grid two">
          {mode === "difficulty" && (
            <label class="field">
              Dificuldade
              <select value={difficulty} onChange={(e) => setDifficulty(Number(e.currentTarget.value))}>
                {LADDER.map((l) => <option key={l.value} value={l.value}>{formatRating(l.value)} {l.label}</option>)}
              </select>
            </label>
          )}
          {mode === "opposition" && (
            <label class="field">
              Oposição (total)
              <input type="number" inputMode="numeric" step={1} min={LIMITS.target[0]} max={LIMITS.target[1]}
                value={opposition} onInput={(e) => setOpposition(e.currentTarget.value)} />
            </label>
          )}
          {mode === "none" && <p class="field hint">Só o total, sem comparação.</p>}
          <div class="field">
            <span class="field-label">Modificador</span>
            <div class="stepper">
              <button class="btn" aria-label="Diminuir modificador" onClick={() => bump(-1)}>−</button>
              <input type="number" inputMode="numeric" step={1} min={LIMITS.modifier[0]} max={LIMITS.modifier[1]}
                aria-label="Modificador" value={modifier} onInput={(e) => setModifier(e.currentTarget.value)} />
              <button class="btn" aria-label="Aumentar modificador" onClick={() => bump(1)}>+</button>
            </div>
          </div>
        </div>

        <p class="formula" aria-label="Fórmula">
          <span>1dF</span> + <span>{skill.name} <b class="num">{formatRating(skill.rating)}</b></span>
          {" "}+ <span>mod <b class="num">{Number.isInteger(mod) ? formatRating(mod) : "?"}</b></span>
          {targetValue !== null && <> <span class="vs">vs</span> <b class="num">{Number.isInteger(targetValue) ? formatRating(targetValue) : "?"}</b></>}
        </p>

        {error && <p class="notice error" role="alert">{error}</p>}
        {!sheet && <p class="notice">Sem ficha ativa: a rolagem usa +0 e o seu nome de jogador.</p>}
        <button class="primary roll-btn" id="roll-button" onClick={roll}>Rolar 1dF {formatRating(skill.rating)}{mod ? ` ${formatRating(mod)}` : ""}</button>
      </div>
    </section>
  );
}
