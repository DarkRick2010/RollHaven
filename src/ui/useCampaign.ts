// GM side of the campaign: copies of the sheets players shared (edited through the background
// engine) and the categories. Players get an inactive hook (empty lists, no storage reads).
import { useEffect, useRef, useState } from "preact/hooks";
import type { Session } from "../obr";
import type { Sheet } from "../sheet/model";
import { onBridge, postBridge } from "../share/bridge";
import {
  addCategory, defaultCampaign, getCampaign, moveCategory, placeItem, removeCategory, renameCategory, saveCampaign,
  toggleCollapsed, forgetItem, hideItem, unhideAll, type Campaign,
} from "../share/campaign";
import { copyView, idbCopies, withDraft, type SharedCopy } from "../share/copies";
import { canEditCopy } from "../share/permissions";
import { clearDropped, getDropped, getOrigins, type Dropped } from "../share/notices";
import type { Origins } from "../share/sheetSync";

/** Same pause as the sheet autosave: one edit request per burst of typing. */
const SEND_DELAY_MS = 800;

export function useCampaign(session: Session | null) {
  const roomId = session?.roomId ?? null;
  const gm = !!session && canEditCopy(session.role) && !!roomId;
  const [copies, setCopies] = useState<SharedCopy[]>([]);
  const [campaign, setCampaign] = useState<Campaign>(defaultCampaign);
  const campaignRef = useRef(campaign);
  campaignRef.current = campaign;
  /** Last failure saving the organization (shown to the GM; the screen keeps the change). */
  const [saveError, setSaveError] = useState<string | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);
  /** State of each copy's origin device (engine), and copies withdrawn with my unsent changes. */
  const [origins, setOrigins] = useState<Origins>({});
  const [dropped, setDropped] = useState<Dropped[]>([]);
  const copiesRef = useRef(copies);
  copiesRef.current = copies;
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  const reload = async () => {
    if (!gm || !roomId) return;
    // Only the copies sealed for THIS GM account (storage is shared by everyone using this browser).
    const list = (await idbCopies.listCopies(roomId)).filter((c) => (c.holderId ?? session!.id) === session!.id).sort((a, b) => a.sheet.name.localeCompare(b.sheet.name, "pt-BR"));
    copiesRef.current = list;
    setCopies(list);
  };

  useEffect(() => {
    if (!gm || !roomId) {
      setCopies([]);
      setOpenKey(null);
      return;
    }
    void reload();
    void getCampaign(roomId).then(setCampaign);
    const loadNotices = () => {
      void getOrigins(roomId).then(setOrigins);
      void getDropped(roomId).then(setDropped);
    };
    loadNotices();
    return onBridge((m) => {
      if (m.type !== "updated") return;
      if (m.what === "copies") void reload();
      if (m.what === "origins" || m.what === "notices") loadNotices();
    });
  }, [gm, roomId]);

  // Pending edit requests are sent when the popover closes too (the GM's changes are already stored).
  useEffect(() => () => {
    for (const [key, t] of timers.current) {
      clearTimeout(t);
      postBridge({ type: "copy-changed", key });
    }
    timers.current.clear();
  }, []);

  const send = (key: string, delay = SEND_DELAY_MS) => {
    clearTimeout(timers.current.get(key));
    timers.current.set(key, setTimeout(() => {
      timers.current.delete(key);
      postBridge({ type: "copy-changed", key });
    }, delay));
  };

  const setOne = (c: SharedCopy | undefined) => {
    if (!c) return;
    copiesRef.current = copiesRef.current.map((x) => (x.key === c.key ? c : x));
    setCopies(copiesRef.current);
  };

  // Side effects outside the state updater; a failed save is reported, never swallowed.
  const mutate = (fn: (c: Campaign) => Campaign) => {
    if (!roomId) return;
    const next = fn(campaignRef.current);
    if (next === campaignRef.current) return;
    campaignRef.current = next; // a second change before re-render builds on this one
    setCampaign(next);
    saveCampaign(roomId, next).then(
      () => setSaveError(null),
      (e) => setSaveError(`Não foi possível salvar a organização da campanha: ${String(e)}`),
    );
  };

  const visible = copies.filter((c) => !campaign.hidden.includes(c.key));
  const open = visible.find((c) => c.key === openKey) ?? null;

  return {
    gm, saveError, copies: visible, campaign, origins, dropped,
    hiddenCount: copies.length - visible.length,
    open,
    openView: open ? copyView(open) : null,
    openCopy: setOpenKey,
    closeCopy: () => setOpenKey(null),

    /** GM edits a player's sheet: stored locally now, sent to the owner after a pause. */
    async editOpen(change: (s: Sheet) => Sheet) {
      const key = openKey;
      const current = copiesRef.current.find((c) => c.key === key);
      if (!key || !current) return;
      const local = withDraft(current, change(copyView(current)));
      setOne(local); // screen first
      setOne(await idbCopies.updateCopy(key, (c) => c && withDraft(c, change(copyView(c)))));
      send(key);
    },

    /** Origin silent or edits paused (backoff): try once more now. Nothing is lost either way. */
    async retryNow(key: string) {
      setOne(await idbCopies.updateCopy(key, (c) => c?.inflight ? { ...c, inflight: { ...c.inflight, attempts: 1, at: 0 } } : undefined));
      postBridge({ type: "copy-changed", key });
    },

    /** The GM's explicit decision (the caller confirms): my unsent changes to this copy are dropped. */
    async discardPending(key: string) {
      setOne(await idbCopies.updateCopy(key, (c) => c && { ...c, fields: {}, inflight: null, conflict: false }));
    },

    dismissDropped() {
      if (!roomId) return;
      setDropped([]);
      void clearDropped(roomId);
    },

    /** After a conflict: drop my changes, or send them again on top of the player's current version. */
    async resolve(choice: "discard" | "reapply") {
      if (!openKey) return;
      setOne(await idbCopies.updateCopy(openKey, (c) => c && { ...c, conflict: false, fields: choice === "discard" ? {} : c.fields }));
      if (choice === "reapply") send(openKey, 0);
    },

    /**
     * Removes a player's shared sheet from the GM's organization only: nothing is sent, the player's
     * sheet and ownership are untouched. Stays removed across reloads and new shares (`hidden`).
     */
    hide(key: string) {
      if (openKey === key) setOpenKey(null);
      mutate((c) => hideItem(c, key));
    },
    restoreHidden: () => mutate(unhideAll),

    addCategory: (name: string, parentId: string | null) => mutate((c) => addCategory(c, name, parentId, crypto.randomUUID())),
    renameCategory: (id: string, name: string) => mutate((c) => renameCategory(c, id, name)),
    removeCategory: (id: string) => mutate((c) => removeCategory(c, id)),
    moveCategory: (id: string, dir: -1 | 1) => mutate((c) => moveCategory(c, id, dir)),
    toggleCategory: (id: string) => mutate((c) => toggleCollapsed(c, id)),
    place: (itemKey: string, categoryId: string) => mutate((c) => placeItem(c, itemKey, categoryId)),
    /** Back to the default: own sheets return to "Minhas fichas". */
    unplace: (itemKey: string) => mutate((c) => forgetItem(c, itemKey)),
  };
}

export type CampaignApi = ReturnType<typeof useCampaign>;
