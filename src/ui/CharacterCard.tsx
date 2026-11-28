import { useRef } from "preact/hooks";
import { formatRating } from "../sheet/ladder";
import type { Sheet } from "../sheet/model";

interface Props {
  sheets: Sheet[];
  active: Sheet | null;
  busy: boolean;
  notice: { text: string; error: boolean } | null;
  onSelect(id: string): void;
  onImportPdf(file: File): void;
  onImportJson(file: File): void;
  onEdit(): void;
  onNew(): void;
  onExport(): void;
  onCopyJson(): void;
  onDelete(): void;
}

export function CharacterCard(p: Props) {
  const pdfInput = useRef<HTMLInputElement>(null);
  const jsonInput = useRef<HTMLInputElement>(null);
  const pick = (handler: (f: File) => void) => (e: Event) => {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = ""; // allow picking the same file again
    if (file) handler(file);
  };

  // Group skills by level: "+4 Vontade", "+3 Conhecimentos, Lutar"...
  const levels = new Map<number, string[]>();
  for (const s of p.active?.skills ?? []) levels.set(s.rating, [...(levels.get(s.rating) ?? []), s.name]);

  return (
    <section class="card">
      <h2>Personagem</h2>
      <input ref={pdfInput} type="file" accept="application/pdf,.pdf" hidden onChange={pick(p.onImportPdf)} />
      <input ref={jsonInput} type="file" accept="application/json,.json" hidden onChange={pick(p.onImportJson)} />

      {p.sheets.length > 1 && (
        <select class="full" aria-label="Ficha ativa" value={p.active?.id ?? ""} onChange={(e) => p.onSelect(e.currentTarget.value)}>
          {p.sheets.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      )}

      {p.active ? (
        <div class="sheet-summary">
          <strong class="char-name">{p.active.name}</strong>
          {p.active.highConcept && <p class="small muted">{p.active.highConcept}</p>}
          <ul class="skill-levels">
            {[...levels].map(([rating, names]) => (
              <li key={rating}><span class="rating">{formatRating(rating)}</span> {names.join(", ")}</li>
            ))}
          </ul>
        </div>
      ) : (
        <p class="muted">Nenhuma ficha. Importe o PDF da sua ficha de FATE Básico.</p>
      )}

      {p.notice && <p class={`small ${p.notice.error ? "error" : "ok-text"}`} role={p.notice.error ? "alert" : "status"}>{p.notice.text}</p>}

      <div class="row">
        <button class={p.active ? "" : "primary"} disabled={p.busy} onClick={() => pdfInput.current?.click()}>
          {p.busy ? "Lendo PDF…" : "Importar PDF"}
        </button>
        {p.active && <button class="ghost" disabled={p.busy} onClick={p.onEdit}>Editar</button>}
      </div>

      <details class="more">
        <summary class="small">Mais opções</summary>
        <div class="row wrap">
          <button class="ghost" onClick={p.onNew}>Nova ficha em branco</button>
          <button class="ghost" onClick={() => jsonInput.current?.click()}>Importar JSON</button>
          {p.active && <button class="ghost" onClick={p.onExport}>Baixar JSON</button>}
          {p.active && <button class="ghost" onClick={p.onCopyJson}>Copiar JSON</button>}
          {p.active && <button class="ghost danger" onClick={p.onDelete}>Excluir ficha</button>}
        </div>
      </details>
    </section>
  );
}
