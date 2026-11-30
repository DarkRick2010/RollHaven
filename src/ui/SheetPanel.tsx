import { useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { formatRating, LADDER, ladderLabel } from "../sheet/ladder";
import { MAX_RESOURCE, type Sheet, type Skill, type StressBox } from "../sheet/model";
import { Icon, type IconName } from "./icons";
import { Markdown, plainMarkdown } from "./Markdown";

interface Props {
  sheet: Sheet;
  onChange(change: (s: Sheet) => Sheet): void;
  onRollSkill(skill: Skill): void;
}

const SECTIONS_KEY = "fate-roller.openSections";
const SKILL_LEVELS = LADDER.filter((r) => r.value >= 1);

// Per-viewer convenience only; storage may be unavailable (private mode), so never rely on it.
function readOpen(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(SECTIONS_KEY) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
function writeOpen(ids: string[]) {
  try {
    localStorage.setItem(SECTIONS_KEY, JSON.stringify(ids));
  } catch {
    /* ignore */
  }
}

const clamp = (n: number) => Math.max(0, Math.min(MAX_RESOURCE, Number.isFinite(n) ? Math.trunc(n) : 0));
/** Updates item i of a list. Edits are functions of the CURRENT list, so two edits before a re-render both apply. */
const at = <T,>(i: number, fn: (item: T) => T) => (list: T[]) => list.map((x, j) => (j === i ? fn(x) : x));
const removeAt = (i: number) => <T,>(list: T[]) => list.filter((_, j) => j !== i);
/** One-line summary of a free-text field (Markdown syntax removed). */
const firstLine = (s: string) => plainMarkdown(s.trim().split("\n")[0] ?? "").trim();

export function SheetPanel({ sheet, onChange, onRollSkill }: Props) {
  const [open, setOpen] = useState<string[]>(readOpen);
  const toggle = (id: string, isOpen: boolean) => {
    const next = isOpen ? [...new Set([...open, id])] : open.filter((x) => x !== id);
    setOpen(next);
    writeOpen(next);
  };
  const set = <K extends keyof Sheet>(key: K, value: Sheet[K]) => onChange((s) => ({ ...s, [key]: value }));
  const edit = <K extends keyof Sheet>(key: K, fn: (current: Sheet[K]) => Sheet[K]) => onChange((s) => ({ ...s, [key]: fn(s[key]) }));
  const section = (cfg: Omit<SectionProps, "open" | "onToggle">) => <Section {...cfg} key={cfg.id} open={open.includes(cfg.id)} onToggle={toggle} />;

  const aspects = [sheet.highConcept, sheet.trouble, ...sheet.aspects].filter((a) => a.trim());
  const named = sheet.skills.filter((s) => s.name.trim());
  const levels = new Map<number, Skill[]>();
  for (const s of named) levels.set(s.rating, [...(levels.get(s.rating) ?? []), s]);
  const marked = sheet.stress.reduce((n, t) => n + t.boxes.filter((b) => b.checked).length, 0);
  const takenCons = sheet.consequences.filter((c) => c.text.trim()).length;

  return (
    <div class="sheet-panel">
      {section({
        id: "aspects", icon: "aspects", title: "Aspectos", count: String(aspects.length),
        hint: firstLine(sheet.highConcept) || "Conceito, dificuldade e outros aspectos",
        body: (editing) =>
          editing ? (
            <div class="form">
              <label class="field">Conceito<input value={sheet.highConcept} onInput={(e) => set("highConcept", e.currentTarget.value)} /></label>
              <label class="field">Dificuldade<input value={sheet.trouble} onInput={(e) => set("trouble", e.currentTarget.value)} /></label>
              <span class="field-label">Outros aspectos</span>
              {sheet.aspects.map((a, i) => (
                <div class="row" key={i}>
                  <input class="grow" aria-label={`Aspecto ${i + 3}`} value={a} onInput={(e) => { const v = e.currentTarget.value; edit("aspects", at(i, () => v)); }} />
                  <button class="icon-btn remove" aria-label="Remover aspecto" onClick={() => edit("aspects", removeAt(i))}>×</button>
                </div>
              ))}
              <button class="add-btn" onClick={() => edit("aspects", (l) => [...l, ""])}>+ Aspecto</button>
            </div>
          ) : aspects.length === 0 ? (
            <p class="empty-text">Nenhum aspecto. Use Editar para adicionar.</p>
          ) : (
            <dl class="aspect-list">
              {sheet.highConcept && <div class="aspect key"><dt>Conceito</dt><dd class="md"><Markdown text={sheet.highConcept} inline /></dd></div>}
              {sheet.trouble && <div class="aspect key"><dt>Dificuldade</dt><dd class="md"><Markdown text={sheet.trouble} inline /></dd></div>}
              {sheet.aspects.filter((a) => a.trim()).map((a, i) => <div class="aspect" key={i}><dd class="md"><Markdown text={a} inline /></dd></div>)}
            </dl>
          ),
      })}

      {section({
        id: "skills", icon: "skills", title: "Perícias", count: String(sheet.skills.length),
        hint: named.length
          ? [...named].sort((a, b) => b.rating - a.rating).slice(0, 3).map((s) => `${s.name} ${formatRating(s.rating)}`).join(" · ")
          : "Nenhuma perícia",
        body: (editing) =>
          editing ? (
            <div class="form">
              {sheet.skills.map((s, i) => (
                <div class="row" key={i}>
                  <input class="grow" aria-label="Nome da perícia" value={s.name} onInput={(e) => { const v = e.currentTarget.value; edit("skills", at(i, (x) => ({ ...x, name: v }))); }} />
                  <select class="level-select" aria-label={`Nível de ${s.name || "perícia"}`} value={s.rating} onChange={(e) => { const v = Number(e.currentTarget.value); edit("skills", at(i, (x) => ({ ...x, rating: v }))); }}>
                    {SKILL_LEVELS.map((l) => <option key={l.value} value={l.value}>{formatRating(l.value)} {l.label}</option>)}
                  </select>
                  <button class="icon-btn remove" aria-label={`Remover ${s.name || "perícia"}`} onClick={() => edit("skills", removeAt(i))}>×</button>
                </div>
              ))}
              <button class="add-btn" onClick={() => edit("skills", (l) => [...l, { name: "", rating: 1 }])}>+ Perícia</button>
            </div>
          ) : levels.size === 0 ? (
            <p class="empty-text">Nenhuma perícia. Use Editar para adicionar.</p>
          ) : (
            <div class="skill-table">
              {[...levels].sort((a, b) => b[0] - a[0]).map(([rating, skills]) => (
                <div class="skill-group" key={rating}>
                  <div class="level" aria-hidden="true">
                    <span class="level-num">{formatRating(rating)}</span>
                    <span class="level-name">{ladderLabel(rating)}</span>
                  </div>
                  <div class="skill-grid">
                    {skills.map((s) => (
                      <button key={s.name} class="skill-chip" aria-label={`Rolar ${s.name} ${formatRating(s.rating)}`} onClick={() => onRollSkill(s)}>
                        <span class="skill-name">{s.name}</span>
                        <Icon name="dice" size={14} class="skill-dice" />
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ),
      })}

      {section({
        id: "stunts", icon: "stunts", title: "Proezas", count: String(sheet.stunts.length),
        hint: sheet.stunts.map((s) => firstLine(s.name)).filter(Boolean).join(", ") || "Nenhuma proeza",
        body: (editing) =>
          editing ? (
            <div class="form">
              {sheet.stunts.map((s, i) => (
                <div class="edit-item" key={i}>
                  <div class="row">
                    <input class="grow strong" aria-label="Nome da proeza" placeholder="Nome da proeza" value={s.name} onInput={(e) => { const v = e.currentTarget.value; edit("stunts", at(i, (x) => ({ ...x, name: v }))); }} />
                    <button class="icon-btn remove" aria-label={`Remover ${s.name || "proeza"}`} onClick={() => edit("stunts", removeAt(i))}>×</button>
                  </div>
                  <textarea rows={3} aria-label="Descrição da proeza" placeholder="O que ela faz" value={s.text} onInput={(e) => { const v = e.currentTarget.value; edit("stunts", at(i, (x) => ({ ...x, text: v }))); }} />
                </div>
              ))}
              <button class="add-btn" onClick={() => edit("stunts", (l) => [...l, { name: "", text: "" }])}>+ Proeza</button>
            </div>
          ) : sheet.stunts.length === 0 ? (
            <p class="empty-text">Nenhuma proeza. Use Editar para adicionar.</p>
          ) : (
            <dl class="stunt-list">
              {sheet.stunts.map((s, i) => [
                <dt key={`n${i}`} class="md">{s.name ? <Markdown text={s.name} inline /> : "Proeza"}</dt>,
                <dd key={`t${i}`} class="md"><Markdown text={s.text} inline /></dd>,
              ])}
            </dl>
          ),
      })}

      {section({
        id: "resources", icon: "resources", title: "Recursos", count: null, editLabel: "Configurar",
        hint: `PD ${sheet.fatePoints} · ${marked ? `${marked} estresse` : "sem estresse"} · ${takenCons ? `${takenCons} consequência${takenCons > 1 ? "s" : ""}` : "sem consequências"}`,
        body: (editing) => <Resources sheet={sheet} set={set} edit={edit} editing={editing} />,
      })}

      {section({
        id: "extras", icon: "extras", title: "Extras", count: null,
        hint: firstLine(sheet.extras) || "Nada anotado",
        body: (editing) =>
          editing
            ? <textarea rows={5} aria-label="Extras" value={sheet.extras} onInput={(e) => set("extras", e.currentTarget.value)} />
            : <div class="prose md">{sheet.extras.trim() ? <Markdown text={sheet.extras} /> : <span class="empty-text">Nada anotado.</span>}</div>,
      })}

      {section({
        id: "description", icon: "description", title: "Descrição", count: null,
        hint: firstLine(sheet.description) || "Sem descrição",
        body: (editing) =>
          editing
            ? <textarea rows={5} aria-label="Descrição" value={sheet.description} onInput={(e) => set("description", e.currentTarget.value)} />
            : <div class="prose md">{sheet.description.trim() ? <Markdown text={sheet.description} /> : <span class="empty-text">Sem descrição.</span>}</div>,
      })}
    </div>
  );
}

interface SectionProps {
  id: string;
  icon: IconName;
  title: string;
  count: string | null;
  /** One-line summary shown in the header, so the section is identifiable while collapsed. */
  hint: string;
  open: boolean;
  editLabel?: string;
  onToggle(id: string, open: boolean): void;
  body: (editing: boolean) => ComponentChildren;
}

function Section({ id, icon, title, count, hint, open, editLabel = "Editar", onToggle, body }: SectionProps) {
  const [editing, setEditing] = useState(false);
  return (
    <details class={`section${editing ? " editing" : ""}`} open={open} data-section={id}
      onToggle={(e) => onToggle(id, (e.currentTarget as HTMLDetailsElement).open)}>
      <summary>
        <Icon name={icon} class="section-icon" />
        <span class="section-title">{title}</span>
        {count !== null && <span class="count">{count}</span>}
        <span class="section-hint">{hint}</span>
        <Icon name="chevron" size={14} class="chevron" />
      </summary>
      <div class="section-body">
        <div class="section-tools">
          {editing && <span class="editing-label">Editando · salva sozinho</span>}
          <button class={`edit-toggle${editing ? " on" : ""}`} aria-pressed={editing} onClick={() => setEditing(!editing)}>
            <Icon name={editing ? "check" : "edit"} size={14} />
            {editing ? "Concluir" : editLabel}
          </button>
        </div>
        {body(editing)}
      </div>
    </details>
  );
}

type Edit = <K extends keyof Sheet>(key: K, fn: (current: Sheet[K]) => Sheet[K]) => void;

function Resources({ sheet, set, edit, editing }: { sheet: Sheet; set: <K extends keyof Sheet>(k: K, v: Sheet[K]) => void; edit: Edit; editing: boolean }) {
  return (
    <div class="resources">
      <div class="res-stats">
        <div class="stat">
          <span class="stat-label">Pontos de destino</span>
          <Stepper label="Pontos de destino" value={sheet.fatePoints} onChange={(v) => set("fatePoints", v)} />
        </div>
        <div class="stat">
          <label class="stat-label" for="refresh">Recarga</label>
          <input id="refresh" class="num-input" type="number" min={0} max={MAX_RESOURCE} placeholder="—" value={sheet.refresh ?? ""}
            onInput={(e) => set("refresh", e.currentTarget.value === "" ? null : clamp(Number(e.currentTarget.value)))} />
        </div>
      </div>

      <div class="res-block">
        <h3>Estresse</h3>
        {sheet.stress.map((track, t) => (
          <div class="stress-track" key={t}>
            {editing ? (
              <div class="row">
                <input class="grow" aria-label="Nome da trilha" value={track.label} onInput={(e) => { const v = e.currentTarget.value; edit("stress", at(t, (x) => ({ ...x, label: v }))); }} />
                <button class="icon-btn remove" aria-label={`Remover trilha ${track.label}`} onClick={() => edit("stress", removeAt(t))}>×</button>
              </div>
            ) : (
              <span class="track-label">{track.label || "Estresse"}</span>
            )}
            <div class="boxes">
              {track.boxes.map((box, b) => (
                <span class="box-wrap" key={b}>
                  {editing ? (
                    // Configure mode: the box becomes its value field (marking happens outside edit mode).
                    <input class="box-edit" type="number" min={0} max={MAX_RESOURCE} aria-label={`Valor da caixa ${b + 1}`} value={box.value}
                      onInput={(e) => { const v = clamp(Number(e.currentTarget.value)); edit("stress", at(t, (x) => ({ ...x, boxes: at(b, (bx: StressBox) => ({ ...bx, value: v }))(x.boxes) }))); }} />
                  ) : (
                    <label class={`stress-box${box.checked ? " on" : ""}`} title={box.checked ? "Marcada" : "Livre"}>
                      <input type="checkbox" checked={box.checked} aria-label={`${track.label} caixa ${box.value}`}
                        onChange={(e) => { const v = e.currentTarget.checked; edit("stress", at(t, (x) => ({ ...x, boxes: at(b, (bx: StressBox) => ({ ...bx, checked: v }))(x.boxes) }))); }} />
                      {box.value}
                    </label>
                  )}
                </span>
              ))}
              {editing && (
                <span class="box-tools">
                  <button class="icon-btn" aria-label={`Adicionar caixa em ${track.label}`}
                    onClick={() => edit("stress", at(t, (x) => ({ ...x, boxes: [...x.boxes, { value: (x.boxes.at(-1)?.value ?? 0) + 1, checked: false }] })))}>+</button>
                  {track.boxes.length > 0 && (
                    <button class="icon-btn" aria-label={`Remover caixa de ${track.label}`}
                      onClick={() => edit("stress", at(t, (x) => ({ ...x, boxes: x.boxes.slice(0, -1) })))}>−</button>
                  )}
                </span>
              )}
            </div>
          </div>
        ))}
        {editing && <button class="add-btn" onClick={() => edit("stress", (l) => [...l, { label: "", boxes: [{ value: 1, checked: false }] }])}>+ Trilha</button>}
      </div>

      <div class="res-block">
        <h3>Consequências</h3>
        <ul class="cons-list">
          {sheet.consequences.map((c, i) => (
            <li class={`consequence${c.text.trim() ? " taken" : ""}`} key={i}>
              {editing ? (
                <div class="row cons-config">
                  <input class="grow" aria-label="Tipo da consequência" value={c.label} onInput={(e) => { const v = e.currentTarget.value; edit("consequences", at(i, (x) => ({ ...x, label: v }))); }} />
                  <input class="tiny-num" type="number" min={0} max={MAX_RESOURCE} aria-label={`Valor de ${c.label}`} value={c.value}
                    onInput={(e) => { const v = clamp(Number(e.currentTarget.value)); edit("consequences", at(i, (x) => ({ ...x, value: v }))); }} />
                  <button class="icon-btn remove" aria-label={`Remover ${c.label}`} onClick={() => edit("consequences", removeAt(i))}>×</button>
                </div>
              ) : null}
              <label class="cons-row">
                <span class="cons-value" aria-hidden="true">{c.value}</span>
                <span class="cons-label">{c.label || "Consequência"}</span>
                <input class="line-input" aria-label={`Consequência ${c.label} ${c.value}`} placeholder="livre" value={c.text}
                  onInput={(e) => { const v = e.currentTarget.value; edit("consequences", at(i, (x) => ({ ...x, text: v }))); }} />
              </label>
            </li>
          ))}
        </ul>
        {editing && <button class="add-btn" onClick={() => edit("consequences", (l) => [...l, { label: "", value: 0, text: "" }])}>+ Consequência</button>}
      </div>
    </div>
  );
}

export function Stepper({ label, value, onChange }: { label: string; value: number; onChange(v: number): void }) {
  return (
    <span class="stepper-pill">
      <button class="step" aria-label={`Diminuir ${label}`} disabled={value <= 0} onClick={() => onChange(clamp(value - 1))}>−</button>
      <span class="step-value num" aria-live="polite" aria-label={label}>{value}</span>
      <button class="step" aria-label={`Aumentar ${label}`} disabled={value >= MAX_RESOURCE} onClick={() => onChange(clamp(value + 1))}>+</button>
    </span>
  );
}
