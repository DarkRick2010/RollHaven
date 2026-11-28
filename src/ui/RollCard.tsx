import { useState } from "preact/hooks";
import { LIMITS, type RollInput, type TargetKind } from "../dice/fate";
import { formatRating, LADDER } from "../sheet/ladder";
import type { Sheet } from "../sheet/model";

interface Props {
  sheet: Sheet | null;
  error: string | null;
  onRoll(input: RollInput): void;
}

type Mode = TargetKind | "none";
/** Index into sheet.skills, or -1 for an unlisted skill (Medíocre +0). */
const UNLISTED = -1;

/** SRD: "pick Fair (+2)" when the GM can't decide on a difficulty. */
const DEFAULT_DIFFICULTY = 2;

const toInt = (s: string) => (s.trim() === "" || s.trim() === "-" ? 0 : Number(s));

export function RollCard({ sheet, error, onRoll }: Props) {
  const skills = sheet?.skills ?? [];
  const [skillIndex, setSkillIndex] = useState(skills.length ? 0 : UNLISTED);
  const [mode, setMode] = useState<Mode>("difficulty");
  const [difficulty, setDifficulty] = useState(DEFAULT_DIFFICULTY);
  const [opposition, setOpposition] = useState("0");
  const [modifier, setModifier] = useState("0");

  const skill = skillIndex === UNLISTED ? { name: "Outra perícia", rating: 0 } : skills[skillIndex]!;
  const mod = toInt(modifier);
  const bump = (delta: number) =>
    setModifier(String(Math.max(LIMITS.modifier[0], Math.min(LIMITS.modifier[1], (Number.isInteger(mod) ? mod : 0) + delta))));

  const roll = () => {
    const target = mode === "difficulty" ? { kind: mode, value: difficulty }
      : mode === "opposition" ? { kind: mode, value: toInt(opposition) }
      : undefined;
    onRoll({ skill: { name: skill.name, rating: skill.rating }, modifier: mod, target });
  };

  return (
    <section class="card">
      <h2>Realizar teste</h2>
      <div class="form">
        <label>
          Perícia
          <select value={skillIndex} onChange={(e) => setSkillIndex(Number(e.currentTarget.value))}>
            {skills.map((s, i) => <option key={s.name} value={i}>{formatRating(s.rating)} {s.name}</option>)}
            <option value={UNLISTED}>+0 Outra (Medíocre)</option>
          </select>
        </label>

        <div class="segmented" role="radiogroup" aria-label="Tipo de alvo">
          {([["difficulty", "Dificuldade"], ["opposition", "Oposição"], ["none", "Sem alvo"]] as const).map(([m, label]) => (
            <button key={m} role="radio" aria-checked={mode === m} class={mode === m ? "on" : ""} onClick={() => setMode(m)}>{label}</button>
          ))}
        </div>

        <div class="grid two">
          {mode === "difficulty" && (
            <label>
              Dificuldade
              <select value={difficulty} onChange={(e) => setDifficulty(Number(e.currentTarget.value))}>
                {LADDER.map((l) => <option key={l.value} value={l.value}>{formatRating(l.value)} {l.label}</option>)}
              </select>
            </label>
          )}
          {mode === "opposition" && (
            <label>
              Oposição (total)
              <input type="number" inputMode="numeric" step={1} min={LIMITS.target[0]} max={LIMITS.target[1]}
                value={opposition} onInput={(e) => setOpposition(e.currentTarget.value)} />
            </label>
          )}
          {mode === "none" && <p class="small muted hint">Só o total, sem comparação.</p>}
          <label>
            Modificador
            <div class="stepper">
              <button class="ghost" aria-label="Diminuir modificador" onClick={() => bump(-1)}>−</button>
              <input type="number" inputMode="numeric" step={1} min={LIMITS.modifier[0]} max={LIMITS.modifier[1]}
                aria-label="Modificador" value={modifier} onInput={(e) => setModifier(e.currentTarget.value)} />
              <button class="ghost" aria-label="Aumentar modificador" onClick={() => bump(1)}>+</button>
            </div>
          </label>
        </div>

        {error && <p class="small error" role="alert">{error}</p>}
        {!sheet && <p class="small muted">Sem ficha ativa: a rolagem usa +0 e o seu nome de jogador.</p>}
        <button class="primary" onClick={roll}>Rolar 1dF {formatRating(skill.rating)}{mod ? ` ${formatRating(mod)}` : ""}</button>
      </div>
    </section>
  );
}
