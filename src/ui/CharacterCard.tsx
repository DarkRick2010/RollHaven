import { useRef } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { OUTCOME_LABEL } from "../dice/fate";
import type { RollRecord } from "../dice/history";
import type { SaveStatus } from "../sheet/autosave";
import { formatRating } from "../sheet/ladder";
import type { Sheet, Skill } from "../sheet/model";
import { Icon } from "./icons";
import { previewDice, previewResult, unlockAudio } from "../fx/sound";
import { ROLL_DURATION_MS } from "../fx/settings";
import { IMPACTS } from "./Die3D";
import type { Speed } from "../fx/settings";
import { useFx } from "./useFx";
import { Die } from "./RollViews";
import { SheetPanel, Stepper } from "./SheetPanel";

export interface SheetProps {
  sheets: Sheet[];
  active: Sheet | null;
  busy: boolean;
  notice: { text: string; error: boolean } | null;
  saveStatus: SaveStatus;
  conflict: Sheet | null;
  lastRoll: RollRecord | null;
  onSelect(id: string): void;
  onImportPdf(file: File): void;
  onImportJson(file: File): void;
  onEdit(): void;
  onNew(): void;
  onExport(): void;
  onCopyJson(): void;
  onDelete(): void;
  onChange(change: (s: Sheet) => Sheet): void;
  onResolveConflict(choice: "mine" | "theirs"): void;
  onRetrySave(): void;
  onRollSkill(skill: Skill): void;
  /** GM viewing a player's sheet: no editor/delete/JSON actions on it (it is the player's). */
  copyMode?: boolean;
  /** Per-sheet sharing with the GM of this room; null when not applicable (NPC, outside a room). */
  share?: { on: boolean; onChange(on: boolean): void } | null;
  onRename?(): void;
  /** Safety net of the per-account separation: sheets kept by another identity of this browser. */
  onOtherIdentities?(): void;
  /** Which devices of each participant this browser trusts in this room. */
  onDevices?(): void;
  /** Banners shown above the sheet (GM edit notices, conflicts). */
  banners?: ComponentChildren;
  /** Small print below the sheet (author, owner, last change). */
  footer?: ComponentChildren;
}

const PREVIEW_LABEL = { fail: "Falha", tie: "Empate", success: "Sucesso", style: "Estilo" } as const;

const STATUS_TEXT: Record<SaveStatus, string> = {
  saved: "Salvo",
  pending: "Alterações pendentes",
  saving: "Salvando…",
  error: "Erro ao salvar",
  conflict: "Conflito de edição",
};

const PDF_INPUT = "pdf-input";
const JSON_INPUT = "json-input";
export const pickPdf = () => document.getElementById(PDF_INPUT)?.click();
export const pickJson = () => document.getElementById(JSON_INPUT)?.click();

/** Compact app header: who is selected, save state, menu; then destiny points and last roll. */
export function SheetHeader(p: SheetProps & { actions?: ComponentChildren; picker: ComponentChildren }) {
  const menu = useRef<HTMLDetailsElement>(null);
  const pick = (handler: (f: File) => void) => (e: Event) => {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = ""; // allow picking the same file again
    if (file) handler(file);
  };
  // Close the menu after choosing an item.
  const item = (label: string, onClick: () => void, opts: { danger?: boolean; disabled?: boolean } = {}) => (
    <button class={`menu-item${opts.danger ? " danger" : ""}`} disabled={opts.disabled}
      onClick={() => { if (menu.current) menu.current.open = false; onClick(); }}>
      {label}
    </button>
  );
  const [fx, setFx] = useFx();

  return (
    <header class="app-header">
      <input id={PDF_INPUT} type="file" accept="application/pdf,.pdf" hidden onChange={pick(p.onImportPdf)} />
      <input id={JSON_INPUT} type="file" accept="application/json,.json" hidden onChange={pick(p.onImportJson)} />

      <div class="hdr-row">
        {p.picker}
        {p.active && !p.copyMode && (
          <span class={`save-status ${p.saveStatus}`} role="status" title={STATUS_TEXT[p.saveStatus]}>
            <span class="status-dot" aria-hidden="true" />
            <span class="status-text">{STATUS_TEXT[p.saveStatus]}</span>
          </span>
        )}
        {p.actions}
        <details class="menu" ref={menu}>
          <summary class="icon-btn" aria-label="Mais opções" title="Mais opções"><Icon name="more" /></summary>
          <div class="menu-list" role="menu">
            {p.share && (
              <label class="menu-toggle" title="A ficha vai cifrada: só o(s) mestre(s) desta sala conseguem ler">
                <input type="checkbox" checked={p.share.on} onChange={(e) => p.share!.onChange(e.currentTarget.checked)} />
                Compartilhar com o mestre
              </label>
            )}
            {p.share && <hr />}
            {item(p.busy ? "Lendo PDF…" : "Importar PDF", pickPdf, { disabled: p.busy })}
            {p.active && !p.copyMode && item("Editor completo", p.onEdit, { disabled: p.busy })}
            {p.active && !p.copyMode && p.onRename && item("Renomear", p.onRename)}
            {item("Nova ficha em branco", p.onNew)}
            <hr />
            {item("Importar JSON", pickJson)}
            {p.onOtherIdentities && item("Fichas de outra identidade neste navegador…", p.onOtherIdentities)}
            {p.onDevices && item("Dispositivos confiáveis desta sala…", p.onDevices)}
            {p.active && !p.copyMode && item("Baixar JSON", p.onExport)}
            {p.active && !p.copyMode && item("Copiar JSON", p.onCopyJson)}
            {p.active && !p.copyMode && <hr />}
            {p.active && !p.copyMode && item("Excluir ficha", p.onDelete, { danger: true })}
            <hr />
            <div class="menu-section" role="group" aria-label="Efeitos">
              <span class="menu-heading">Efeitos</span>
              <label class="menu-toggle">
                <input type="checkbox" checked={fx.animations} onChange={(e) => setFx({ animations: e.currentTarget.checked })} />
                Animação do dado
              </label>
              <div class="sound-group" role="group" aria-label="Som dos dados">
                <label class="menu-toggle">
                  {/* This click is the user gesture that lets the browser play audio. */}
                  <input type="checkbox" checked={fx.diceSound} onChange={(e) => { const on = e.currentTarget.checked; if (on) unlockAudio(); setFx({ diceSound: on }); }} />
                  Som dos dados
                </label>
                <div class="sound-row">
                  <input class="volume" type="range" min={0} max={100} step={5} value={Math.round(fx.diceVolume * 100)} disabled={!fx.diceSound}
                    aria-label="Volume do som dos dados" aria-valuetext={`${Math.round(fx.diceVolume * 100)}%`}
                    onInput={(e) => setFx({ diceVolume: Number(e.currentTarget.value) / 100 })} />
                  <button type="button" class="preview-btn" disabled={!fx.diceSound} title="Ouvir um lançamento"
                    onClick={() => previewDice(ROLL_DURATION_MS[fx.speed], IMPACTS.slice(0, 3))}>
                    Ouvir
                  </button>
                </div>
              </div>
              <div class="sound-group" role="group" aria-label="Sons dos resultados">
                <label class="menu-toggle">
                  <input type="checkbox" checked={fx.resultSound} onChange={(e) => { const on = e.currentTarget.checked; if (on) unlockAudio(); setFx({ resultSound: on }); }} />
                  Sons dos resultados
                </label>
                <div class="sound-row">
                  <input class="volume" type="range" min={0} max={100} step={5} value={Math.round(fx.resultVolume * 100)} disabled={!fx.resultSound}
                    aria-label="Volume dos sons dos resultados" aria-valuetext={`${Math.round(fx.resultVolume * 100)}%`}
                    onInput={(e) => setFx({ resultVolume: Number(e.currentTarget.value) / 100 })} />
                </div>
                <div class="sound-row" aria-label="Ouvir prévia dos resultados">
                  {(["fail", "tie", "success", "style"] as const).map((o) => (
                    <button key={o} type="button" class={`preview-btn ${o}`} disabled={!fx.resultSound} title={`Ouvir: ${OUTCOME_LABEL[o]}`}
                      onClick={() => previewResult(o)}>
                      {PREVIEW_LABEL[o]}
                    </button>
                  ))}
                </div>
              </div>
              <label class="menu-toggle">
                Duração
                <select value={fx.speed} disabled={!fx.animations} onChange={(e) => setFx({ speed: e.currentTarget.value as Speed })}>
                  <option value="fast">Rápida</option>
                  <option value="normal">Normal</option>
                  <option value="slow">Lenta</option>
                </select>
              </label>
            </div>
          </div>
        </details>
      </div>

      {p.active && (
        <div class="hdr-meta">
          <span class="meta-item">
            <span class="meta-label">Pontos de destino</span>
            <Stepper label="Pontos de destino" value={p.active.fatePoints} onChange={(v) => p.onChange((s) => ({ ...s, fatePoints: v }))} />
          </span>
          <span class="meta-item last-roll" title="Última rolagem deste personagem">
            <span class="meta-label">Última</span>
            {p.lastRoll ? (
              <>
                <span class="mini-dice"><Die value={p.lastRoll.die} /></span>
                <strong class="num">{formatRating(p.lastRoll.total)}</strong>
                {p.lastRoll.outcome && <span class={`outcome-text ${p.lastRoll.outcome}`}>{OUTCOME_LABEL[p.lastRoll.outcome]}</span>}
              </>
            ) : <span class="muted">—</span>}
          </span>
        </div>
      )}
    </header>
  );
}

/** The sheet itself: save problems first (they block), then the sections. */
export function SheetPane(p: SheetProps) {
  return (
    <div class="sheet-pane">
      {p.active && p.saveStatus === "error" && (
        <div class="banner error" role="alert">
          <p>Não foi possível salvar. Suas alterações continuam na tela.</p>
          <button class="btn" onClick={p.onRetrySave}>Tentar de novo</button>
        </div>
      )}
      {p.active && p.conflict && (
        <div class="banner conflict-box" role="alert">
          {/* A GM edit applied by the owner's background page sets lastEditId: say who changed it. */}
          {p.conflict.lastEditor?.role === "GM" && p.conflict.lastEditId !== p.active.lastEditId ? (
            <p><strong>O mestre {p.conflict.lastEditor.name} alterou esta ficha enquanto você editava.</strong> Nada foi sobrescrito.
              "Usar a versão salva" fica com a alteração do mestre; "Manter as minhas alterações" descarta a alteração dele.</p>
          ) : (
            <p><strong>Esta ficha foi alterada em outra janela.</strong> Nada foi sobrescrito. Qual versão você quer manter?</p>
          )}
          <div class="banner-actions">
            <button class="btn" onClick={() => p.onResolveConflict("theirs")}>Usar a versão salva</button>
            <button class="btn" onClick={() => p.onResolveConflict("mine")}>Manter as minhas alterações</button>
          </div>
        </div>
      )}
      {p.banners}
      {p.notice && <p class={`notice ${p.notice.error ? "error" : "ok"}`} role={p.notice.error ? "alert" : "status"}>{p.notice.text}</p>}

      {p.active ? (
        <>
          <SheetPanel sheet={p.active} onChange={p.onChange} onRollSkill={p.onRollSkill} />
          {p.footer}
        </>
      ) : (
        <div class="empty">
          <Icon name="user" size={28} />
          <p>Nenhuma ficha ainda.</p>
          <p class="muted">Importe o PDF da sua ficha de FATE Básico. Os campos preenchidos são lidos automaticamente.</p>
          <button class="primary" disabled={p.busy} onClick={pickPdf}>{p.busy ? "Lendo PDF…" : "Importar PDF"}</button>
          <button class="btn ghost" onClick={p.onNew}>Ou criar uma ficha em branco</button>
        </div>
      )}
    </div>
  );
}
