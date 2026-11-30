// In-panel confirmation ("Cancelar" / "Excluir") for destructive actions. "Cancelar" has the focus, so
// Enter or Escape right after opening never deletes anything by accident.
import { useEffect, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";

export interface ConfirmRequest {
  title: string;
  detail?: ComponentChildren;
  confirmLabel: string;
}

export function ConfirmDialog({ req, onAnswer }: { req: ConfirmRequest; onAnswer(ok: boolean): void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    cancel.current?.focus();
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onAnswer(false);
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, []);
  return (
    <div class="confirm-backdrop" onClick={(e) => e.target === e.currentTarget && onAnswer(false)}>
      <div class="confirm-box" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title">
        <p id="confirm-title" class="confirm-title">{req.title}</p>
        {req.detail && <p class="confirm-detail muted">{req.detail}</p>}
        <div class="confirm-actions">
          <button ref={cancel} class="btn" onClick={() => onAnswer(false)}>Cancelar</button>
          <button class="btn danger-btn" onClick={() => onAnswer(true)}>{req.confirmLabel}</button>
        </div>
      </div>
    </div>
  );
}

/** `ask(...)` resolves true only when the user clicks the confirm button. Render `dialog` once. */
export function useConfirm() {
  const [pending, setPending] = useState<{ req: ConfirmRequest; resolve(ok: boolean): void } | null>(null);
  const ask = (req: ConfirmRequest) => new Promise<boolean>((resolve) => setPending({ req, resolve }));
  const dialog = pending && (
    <ConfirmDialog req={pending.req} onAnswer={(ok) => { pending.resolve(ok); setPending(null); }} />
  );
  return { ask, dialog };
}
