import { useRef, useState } from "preact/hooks";
import { LADDER, formatRating } from "../sheet/ladder";
import { blockingProblem, cleanSheet, parseStunts, sheetWarnings, stuntsToText, type Sheet, type Skill } from "../sheet/model";
import type { OpenedPdf } from "../pdf/readPdf";

export interface ImportReview {
  fileName: string;
  profileLabel: string | null;
  importWarnings: string[];
  unrecognized: [string, string][];
  pdf?: OpenedPdf;
}

interface Props {
  initial: Sheet;
  review?: ImportReview;
  onCancel(): void;
  onConfirm(sheet: Sheet): void;
}

const SKILL_LEVELS = LADDER.filter((r) => r.value >= 1);

export function SheetEditor({ initial, review, onCancel, onConfirm }: Props) {
  const [draft, setDraft] = useState<Sheet>(initial);
  // Edited as text and parsed on blur/confirm, so typing a blank line doesn't split mid-word.
  const [stuntsText, setStuntsText] = useState(() => stuntsToText(initial.stunts));
  const set = <K extends keyof Sheet>(key: K, value: Sheet[K]) => setDraft((d) => ({ ...d, [key]: value }));
  const setSkill = (i: number, patch: Partial<Skill>) =>
    set("skills", draft.skills.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const setAspect = (i: number, value: string) => set("aspects", draft.aspects.map((a, j) => (j === i ? value : a)));

  const blocking = blockingProblem(draft);
  const warnings = sheetWarnings(draft);

  return (
    <main class="editor">
      <header class="topbar">
        <strong>{review ? "Revisar ficha importada" : "Editar ficha"}</strong>
      </header>

      {review && (
        <section class="card">
          <p class="small muted">
            {review.fileName} · {review.profileLabel ? `modelo: ${review.profileLabel}` : "modelo não reconhecido"}
          </p>
          {review.importWarnings.map((w) => <p class="small warn-text" key={w}>{w}</p>)}
          {review.pdf && <PdfPreview pdf={review.pdf} />}
          {review.unrecognized.length > 0 && (
            <details>
              <summary class="small">Campos não reconhecidos ({review.unrecognized.length})</summary>
              <dl class="raw-fields">
                {review.unrecognized.map(([k, v]) => [<dt key={`k${k}`}>{k}</dt>, <dd key={`v${k}`}>{v}</dd>])}
              </dl>
            </details>
          )}
        </section>
      )}

      <section class="card form">
        <label>Nome<input value={draft.name} onInput={(e) => set("name", e.currentTarget.value)} required /></label>
        <label>Conceito<input value={draft.highConcept} onInput={(e) => set("highConcept", e.currentTarget.value)} /></label>
        <label>Dificuldade<input value={draft.trouble} onInput={(e) => set("trouble", e.currentTarget.value)} /></label>
        <div class="group">
          <span class="group-label">Outros aspectos</span>
          {draft.aspects.map((a, i) => (
            <div class="row" key={i}>
              <input class="grow" value={a} aria-label={`Aspecto ${i + 3}`} onInput={(e) => setAspect(i, e.currentTarget.value)} />
              <button class="ghost icon" aria-label="Remover aspecto" onClick={() => set("aspects", draft.aspects.filter((_, j) => j !== i))}>×</button>
            </div>
          ))}
          <button class="ghost small-btn" onClick={() => set("aspects", [...draft.aspects, ""])}>+ Aspecto</button>
        </div>
      </section>

      <section class="card form">
        <h2>Perícias</h2>
        {draft.skills.map((s, i) => (
          <div class="row" key={i}>
            <input class="grow" value={s.name} aria-label="Nome da perícia" onInput={(e) => setSkill(i, { name: e.currentTarget.value })} />
            <select value={s.rating} aria-label={`Nível de ${s.name || "perícia"}`} onChange={(e) => setSkill(i, { rating: Number(e.currentTarget.value) })}>
              {SKILL_LEVELS.map((l) => <option key={l.value} value={l.value}>{formatRating(l.value)} {l.label}</option>)}
            </select>
            <button class="ghost icon" aria-label={`Remover ${s.name || "perícia"}`} onClick={() => set("skills", draft.skills.filter((_, j) => j !== i))}>×</button>
          </div>
        ))}
        <button class="ghost small-btn" onClick={() => set("skills", [...draft.skills, { name: "", rating: 1 }])}>+ Perícia</button>
      </section>

      <section class="card form">
        <label>
          Façanhas
          <textarea rows={4} value={stuntsText} onInput={(e) => setStuntsText(e.currentTarget.value)}
            onBlur={() => set("stunts", parseStunts(stuntsText))} />
          <span class="small muted">Uma por parágrafo, no formato "Nome - descrição".</span>
        </label>
        <label>Extras<textarea rows={2} value={draft.extras} onInput={(e) => set("extras", e.currentTarget.value)} /></label>
        <label>Descrição<textarea rows={2} value={draft.description} onInput={(e) => set("description", e.currentTarget.value)} /></label>
      </section>

      {warnings.length > 0 && (
        <section class="card">
          {warnings.map((w) => <p class="small warn-text" key={w}>{w}</p>)}
        </section>
      )}

      <div class="actions sticky">
        <button class="ghost" onClick={onCancel}>Cancelar</button>
        <button class="primary" disabled={!!blocking} title={blocking ?? ""} onClick={() => onConfirm(cleanSheet({ ...draft, stunts: parseStunts(stuntsText) }))}>
          {blocking ?? "Confirmar ficha"}
        </button>
      </div>
    </main>
  );
}

function PdfPreview({ pdf }: { pdf: OpenedPdf }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<"idle" | "done" | "error">("idle");
  const onToggle = (e: Event) => {
    if (!(e.currentTarget as HTMLDetailsElement).open || state !== "idle" || !canvas.current) return;
    const width = canvas.current.parentElement!.clientWidth;
    pdf.renderFirstPage(canvas.current, width).then(() => setState("done"), () => setState("error"));
  };
  return (
    <details onToggle={onToggle}>
      <summary class="small">Ver PDF</summary>
      {state === "error" && <p class="small error">Não foi possível desenhar a página.</p>}
      <canvas ref={canvas} class="pdf-preview" />
    </details>
  );
}
