import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { openPdf, PdfImportError } from "../pdf/readPdf";
import { exportSheetJson, MAX_JSON_FILE_BYTES, parseSheetJson, SheetJsonError } from "../sheet/json";
import { createAutosaver, type SaveStatus } from "../sheet/autosave";
import { emptySheet, normalizeSheet, type Editor, type Sheet } from "../sheet/model";
import { importFields } from "../sheet/profiles";
import { deleteSheet, getActiveSheetId, getSheet, listSheets, saveSheet, setActiveSheetId, SheetConflictError } from "../sheet/store";
import type { ImportReview } from "./SheetEditor";
import { LOCAL_SESSION, type Session } from "../obr";
import { currentDbName } from "../storage/db";
import { onBridge, postBridge } from "../share/bridge";

export type Editing = { sheet: Sheet; review?: ImportReview } | null;
type Notice = { text: string; error: boolean } | null;

const message = (e: unknown) =>
  e instanceof PdfImportError || e instanceof SheetJsonError || e instanceof SheetConflictError ? e.message : `Erro inesperado: ${String(e)}`;

/** Saves through the full editor/import, asking before overwriting a newer stored version. */
async function saveConfirmingConflict(sheet: Sheet, force = false): Promise<Sheet> {
  try {
    return await saveSheet(sheet, { force });
  } catch (e) {
    if (!(e instanceof SheetConflictError)) throw e;
    if (!confirm(`A ficha "${e.current.name}" foi alterada em outra janela depois que você abriu o editor. Substituir pela versão deste editor?`)) throw e;
    return saveSheet(sheet, { force: true });
  }
}

// Emergency copy of the edit not saved yet, written SYNCHRONOUSLY when the panel is hidden/closed:
// an IndexedDB write started while the page unloads may never finish; localStorage always does.
// Per account: the draft holds sheet content (src/storage/db.ts).
const draftKey = () => `fate-roller.draft:${currentDbName()}`;
function keepDraft(sheet: Sheet | null) {
  if (!sheet) return;
  try {
    localStorage.setItem(draftKey(), JSON.stringify(sheet));
  } catch {
    /* storage full or blocked: the normal save still runs */
  }
}
function readDraft(): Sheet | null {
  try {
    const raw = localStorage.getItem(draftKey());
    const v = raw ? JSON.parse(raw) : null;
    return v && typeof v === "object" && typeof v.id === "string" ? normalizeSheet(v) : null;
  } catch {
    return null;
  }
}
function dropDraft(id?: string) {
  try {
    if (!id || readDraft()?.id === id) localStorage.removeItem(draftKey());
  } catch {
    /* ignore */
  }
}
/**
 * After a close that may have cut the last save: apply the emergency copy only if the stored sheet is
 * still the revision it was edited from (otherwise something newer was saved: never overwrite it).
 */
export async function recoverDraft(): Promise<Sheet | null> {
  const draft = readDraft();
  if (!draft) return null;
  dropDraft();
  const stored = await getSheet(draft.id);
  if (!stored || stored.revision !== draft.revision || stored.updatedAt >= draft.updatedAt) return null;
  try {
    return await saveSheet(draft);
  } catch {
    return null; // conflict: a newer version won
  }
}

/** Tell the background engine (sharing with the GM) to look at my sheets again. */
const ownChanged = () => postBridge({ type: "own-changed" });

/**
 * Fills who owns/created the sheet and its room, without overwriting what is already known.
 * Room: player sheets are shared only in the room they belong to; NPCs belong to the GM's room.
 */
export function stamp(sheet: Sheet, me: Session): Sheet {
  const person = { id: me.inOwlbear ? me.id : null, name: me.name };
  return {
    ...sheet,
    owner: sheet.owner?.id === person.id ? sheet.owner : person, // whoever has it in this browser owns it
    author: sheet.author ?? person,
    roomId: sheet.roomId ?? me.roomId,
  };
}

export function useSheets(session: Session = LOCAL_SESSION) {
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const me = (): Editor => ({ id: sessionRef.current.inOwlbear ? sessionRef.current.id : null, name: sessionRef.current.name, role: sessionRef.current.role });
  const [sheets, setSheets] = useState<Sheet[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const [loaded, setLoaded] = useState(false);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("saved");
  const [conflict, setConflict] = useState<Sheet | null>(null);
  const sheetsRef = useRef(sheets);
  sheetsRef.current = sheets;

  const reload = async (preferId?: string | null) => {
    const all = await listSheets();
    const stored = preferId !== undefined ? preferId : await getActiveSheetId();
    const id = all.some((s) => s.id === stored) ? stored! : (all[0]?.id ?? null);
    setSheets(all);
    setActiveId(id);
    if (id !== stored) await setActiveSheetId(id);
  };

  // One autosaver per active sheet; switching sheets flushes the previous one (cleanup below).
  const saver = useMemo(
    () =>
      createAutosaver({
        save: (sheet, force) => saveSheet(sheet, { force }),
        onStatus: (status, detail) => {
          setSaveStatus(status);
          setConflict(status === "conflict" ? (detail?.current ?? null) : null);
        },
        onSaved: (stored) => {
          const bump = (list: Sheet[]) =>
            list.map((s) => (s.id === stored.id ? { ...s, revision: stored.revision, updatedAt: stored.updatedAt } : s));
          sheetsRef.current = bump(sheetsRef.current); // visible before the next render (editor opens right after a flush)
          setSheets(bump);
          dropDraft(stored.id); // written for real: the emergency copy is no longer needed
          ownChanged();
        },
      }),
    [activeId],
  );

  useEffect(() => {
    // Write pending edits when the popover is hidden/closed, so nothing typed is lost.
    const flush = () => {
      keepDraft(saver.pendingSheet()); // synchronous: survives the page being closed mid-save
      void saver.flush();
    };
    const onVisibility = () => document.visibilityState === "hidden" && flush();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", flush);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [saver]);

  useEffect(() => {
    recoverDraft()
      .then((recovered) => {
        if (recovered) {
          ownChanged();
          setNotice({ text: `Alterações de "${recovered.name || "ficha"}" que não tinham sido salvas foram recuperadas.`, error: false });
        }
      })
      .then(() => reload())
      .catch((e) => setNotice({ text: `Não foi possível abrir o armazenamento local: ${String(e)}`, error: true }))
      .finally(() => setLoaded(true));
  }, []);

  // The GM changed one of my sheets (applied by the background engine): show it. A sheet with unsaved
  // typing keeps the screen version; its save then reports the conflict instead of overwriting.
  useEffect(() => onBridge((m) => {
    if (m.type !== "updated" || m.what !== "own") return;
    void listSheets().then((all) => {
      const keep = saver.hasPending() ? sheetsRef.current.find((s) => s.id === activeId) : undefined;
      const next = keep ? all.map((s) => (s.id === keep.id ? keep : s)) : all;
      sheetsRef.current = next;
      setSheets(next);
    });
  }), [saver, activeId]);

  const closeEditor = () => {
    void editing?.review?.pdf?.close();
    setEditing(null);
  };

  const run = async (fn: () => Promise<void>) => {
    setNotice(null);
    try {
      await fn();
    } catch (e) {
      setNotice({ text: message(e), error: true });
    }
  };

  /** Inline edit of the active sheet: updates the screen now, saves after a pause. */
  function update(change: (sheet: Sheet) => Sheet) {
    const current = sheetsRef.current.find((s) => s.id === activeId);
    if (!current) return;
    // The player's own edit: they are now the last editor ("modificada pelo mestre" goes away).
    const next = { ...change(current), lastEditor: me(), updatedAt: Date.now() };
    // Update the ref now, not on the next render: a second edit before re-render must build on this one.
    sheetsRef.current = sheetsRef.current.map((s) => (s.id === next.id ? next : s));
    setSheets((prev) => prev.map((s) => (s.id === next.id ? next : s)));
    saver.edit(next);
  }

  return {
    sheets, loaded, busy, notice, editing, saveStatus, conflict,
    active: sheets.find((s) => s.id === activeId) ?? null,
    update,

    resolveConflict: (choice: "mine" | "theirs") => run(async () => {
      if (choice === "theirs" && conflict) setSheets((prev) => prev.map((s) => (s.id === conflict.id ? conflict : s)));
      await saver.resolve(choice, conflict ?? undefined);
    }),

    retrySave: () => void saver.flush(),
    /** Re-read the sheets (after importing from another identity of this browser). */
    refresh: () => run(() => reload()),

    /** Per-sheet sharing with the GM(s) of the current room (encrypted). */
    setShare(on: boolean) {
      update((s) => ({ ...s, shareWithGm: on, roomId: on ? (sessionRef.current.roomId ?? s.roomId) : s.roomId }));
    },

    /**
     * M4: this device's version of a sheet the GM receives from ANOTHER device of mine becomes a
     * separate sheet (new id), shared on its own. The original is not touched; both evolve apart.
     */
    shareSeparately: (sheet: Sheet) => run(async () => {
      await saver.flush();
      const current = sheetsRef.current.find((s) => s.id === sheet.id) ?? sheet;
      let id = crypto.randomUUID();
      while (sheetsRef.current.some((s) => s.id === id)) id = crypto.randomUUID();
      const now = Date.now();
      const copy: Sheet = {
        ...structuredClone(current), id, revision: 0, name: `${current.name || "Ficha"} (cópia)`.slice(0, 80),
        createdAt: now, updatedAt: now, lastEditId: null, lastEditor: me(), shareWithGm: true,
        roomId: sessionRef.current.roomId ?? current.roomId,
      };
      await saveSheet(copy);
      await setActiveSheetId(id);
      await reload(id);
      ownChanged();
      setNotice({ text: `"${copy.name}" criada e compartilhada como uma ficha separada. A original continua igual.`, error: false });
    }),

    rename(name: string) {
      const n = name.trim().slice(0, 80);
      if (n) update((s) => ({ ...s, name: n }));
    },

    select: (id: string) => run(async () => { await setActiveSheetId(id); setActiveId(id); }),

    importPdf: (file: File) => run(async () => {
      setBusy(true);
      try {
        const pdf = await openPdf(new Uint8Array(await file.arrayBuffer()));
        const result = importFields(pdf.fields, file.name);
        const warnings = pdf.fields.size === 0
          ? ["Este PDF não tem campos preenchíveis. Preencha a ficha manualmente."]
          : result.warnings;
        setEditing({
          sheet: result.sheet,
          review: { fileName: file.name, profileLabel: result.profile?.label ?? null, importWarnings: warnings, unrecognized: result.unrecognized, pdf },
        });
      } finally {
        setBusy(false);
      }
    }),

    importJson: (file: File) => run(async () => {
      if (file.size > MAX_JSON_FILE_BYTES) throw new SheetJsonError("Arquivo grande demais para uma ficha."); // before reading it
      const sheet = stamp(parseSheetJson(await file.text()), sessionRef.current);
      const existing = sheets.find((s) => s.id === sheet.id);
      if (existing && !confirm(`Substituir a ficha "${existing.name}" pelos dados do arquivo?`)) return;
      await saver.flush();
      await saveSheet(sheet, { force: !!existing }); // the player confirmed the replacement
      await setActiveSheetId(sheet.id);
      await reload(sheet.id);
      ownChanged();
      setNotice({ text: `Ficha "${sheet.name}" importada do JSON.`, error: false });
    }),

    newBlank: () => setEditing({ sheet: emptySheet() }),
    /** GM: a non-player character of this room's campaign (same sheet model, never shared). */
    newNpc: () => setEditing({ sheet: { ...emptySheet({ kind: "manual" }, "npc"), roomId: sessionRef.current.roomId } }),
    edit: (sheet: Sheet) => void saver.flush().then(() => setEditing({ sheet: sheetsRef.current.find((s) => s.id === sheet.id) ?? sheet })),
    cancelEdit: closeEditor,

    confirm: (sheet: Sheet) => run(async () => {
      const isNew = !sheetsRef.current.some((s) => s.id === sheet.id);
      await saveConfirmingConflict(isNew ? stamp(sheet, sessionRef.current) : { ...sheet, lastEditor: me() });
      await setActiveSheetId(sheet.id);
      await reload(sheet.id);
      ownChanged();
      closeEditor();
      setNotice({ text: `Ficha "${sheet.name}" salva neste navegador.`, error: false });
    }),

    /** Deletes one of my sheets (the caller has already confirmed). Roll history is kept. */
    remove: (sheet: Sheet) => run(async () => {
      await saver.flush();
      await deleteSheet(sheet.id);
      await reload(sheet.id === activeId ? null : activeId); // deleting another sheet keeps the active one
      ownChanged(); // only withdraws a shared sheet from the GM (an id, no content); nothing else is sent
    }),

    download: (sheet: Sheet) => {
      const url = URL.createObjectURL(new Blob([exportSheetJson(sheet)], { type: "application/json" }));
      const a = Object.assign(document.createElement("a"), { href: url, download: `${sheet.name.replace(/[^\p{L}\p{N}]+/gu, "-") || "ficha"}.fate.json` });
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    },

    copy: (sheet: Sheet) => run(async () => {
      await navigator.clipboard.writeText(exportSheetJson(sheet)).catch(() => {
        throw new SheetJsonError("O navegador bloqueou a área de transferência. Use \"Baixar JSON\".");
      });
      setNotice({ text: "JSON copiado para a área de transferência.", error: false });
    }),
  };
}
