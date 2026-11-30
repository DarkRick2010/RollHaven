// Debounced autosave for one sheet. Pure (no UI), so it is tested with fake timers.
import type { Sheet } from "./model";
import { SheetConflictError } from "./store";

export type SaveStatus = "saved" | "pending" | "saving" | "error" | "conflict";

export interface AutosaveOptions {
  /** Persists the sheet; must reject with SheetConflictError when the stored revision moved on. */
  save(sheet: Sheet, force: boolean): Promise<Sheet>;
  /** Wait after the last edit before writing (avoids one write per keystroke). */
  delay?: number;
  onStatus(status: SaveStatus, detail?: { current?: Sheet; error?: unknown }): void;
  /** Revision bookkeeping only: the UI keeps its own (possibly newer) content. */
  onSaved?(stored: Sheet): void;
}

export const AUTOSAVE_DELAY_MS = 800;

export function createAutosaver(opts: AutosaveOptions) {
  const delay = opts.delay ?? AUTOSAVE_DELAY_MS;
  let pending: Sheet | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let chain: Promise<void> = Promise.resolve();
  let revision: number | null = null; // last revision known to be stored
  let blocked = false; // after a conflict, nothing is written until the player decides

  async function write(sheet: Sheet, force: boolean) {
    opts.onStatus("saving");
    try {
      // Rebase on the last stored revision: edits made while a save was in flight are not conflicts.
      const stored = await opts.save({ ...sheet, revision: revision ?? sheet.revision }, force);
      revision = stored.revision;
      opts.onSaved?.(stored);
      if (!pending) opts.onStatus("saved");
    } catch (e) {
      if (e instanceof SheetConflictError && !force) {
        blocked = true;
        pending = sheet; // keep the player's version until they choose
        opts.onStatus("conflict", { current: e.current });
      } else {
        pending ??= sheet; // keep it for retry; never drop an edit
        opts.onStatus("error", { error: e });
      }
    }
  }

  function flush(): Promise<void> {
    clearTimeout(timer);
    timer = undefined;
    if (!pending || blocked) return chain;
    const sheet = pending;
    pending = null;
    chain = chain.then(() => write(sheet, false));
    return chain;
  }

  return {
    /** Register an edit; it is written `delay` ms after the last one. */
    edit(sheet: Sheet) {
      pending = sheet;
      opts.onStatus(blocked ? "conflict" : "pending");
      if (blocked) return;
      clearTimeout(timer);
      timer = setTimeout(() => void flush(), delay);
    },
    /** Write now (tab hidden, sheet switch, before full editor). */
    flush,
    /** Resolve a conflict: keep mine (overwrite) or take the stored one. */
    resolve(choice: "mine" | "theirs", theirs?: Sheet): Promise<void> {
      blocked = false;
      clearTimeout(timer);
      if (choice === "theirs") {
        pending = null;
        revision = theirs?.revision ?? null;
        opts.onStatus("saved");
        return chain;
      }
      const sheet = pending;
      pending = null;
      if (!sheet) return chain;
      revision = null;
      chain = chain.then(() => write(sheet, true));
      return chain;
    },
    hasPending: () => pending !== null,
    /** The edit not written yet (to keep a synchronous emergency copy when the page is closing). */
    pendingSheet: (): Sheet | null => pending,
  };
}

export type Autosaver = ReturnType<typeof createAutosaver>;
