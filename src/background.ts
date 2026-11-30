// Always-loaded page declared by `background_url` in the manifest.
// Records room rolls while the popover is closed, shows an unread counter on the action button,
// and opens the corner notification overlay.
import OBR from "@owlbear-rodeo/sdk";
import { bindAccount, dbPut, HEARTBEAT_KEY } from "./storage/db";
import { pendingLegacyChoice } from "./storage/account";
import { idbPins } from "./share/pins";
import { obrBus } from "./sync/obrBus";
import { createRoomSync } from "./sync/roomSync";
import { purgeIdleRooms } from "./sync/roomHistory";
import { NOTIFY_POPOVER } from "./notify/popover";
import { getSheet, listSheets, saveSheet } from "./sheet/store";
import { onBridge, postBridge } from "./share/bridge";
import { idbCopies } from "./share/copies";
import { roomIdentity } from "./share/crypto";
import { obrSheetBus } from "./share/obrSheetBus";
import { createSheetSync } from "./share/sheetSync";
import { idbSeq } from "./share/seq";
import { addDropped, addRefused, putOrigins } from "./share/notices";

/** Errors of the sync engine are already reported (onReject) and retried later: no unhandled rejection. */
const quiet = () => {};

export const peersKey = (roomId: string) => `peers/${roomId}`;

OBR.onReady(async () => {
  // Storage of THIS Owlbear account only (src/storage/db.ts). A different account in this frame
  // (logout/login) means other data: start over bound to it.
  const account = OBR.player.id;
  await bindAccount(account);
  OBR.player.onChange((p) => p.id !== account && location.reload());

  // Corner notifications for every roll of the room, panel open or closed (see src/notify.tsx).
  OBR.popover.open(NOTIFY_POPOVER).catch((e) => console.error("[RollHaven] notificações indisponíveis", e));

  dbPut("meta", HEARTBEAT_KEY, Date.now()).catch((e) => console.error("[RollHaven] background: IndexedDB failed", e));

  let unread = 0;
  let started = false; // rolls recovered at startup are history, not "new"
  const showUnread = () => OBR.action.setBadgeText(unread ? String(Math.min(unread, 99)) : undefined);

  OBR.action.onOpenChange((open) => {
    if (open) {
      unread = 0;
      void showUnread();
    }
  });

  const sync = createRoomSync(obrBus(), {
    async onNew(rolls) {
      if (!started || (await OBR.action.isOpen())) return;
      unread += rolls.length;
      await showUnread();
    },
    onReject: (reason) => console.warn("[RollHaven] rolagem recusada:", reason),
  });
  await sync.start().catch((e) => console.error("[RollHaven] background: sync failed", e));
  started = true;
  // Housekeeping: histories of rooms not used for 90 days (sheet copies expire in the sheet engine).
  purgeIdleRooms(OBR.room.id).catch((e) => console.warn("[RollHaven] limpeza de salas antigas falhou", e));

  // Sheet sharing with the GM(s): runs here only (one engine per browser), the popover talks to it
  // through the same-browser bridge (src/share/bridge.ts).
  // Pre-separation data not decided yet: an (empty) account database must not tell the GMs that this
  // player has no sheets (they would drop the copies and pending edits). Wait for the decision.
  if (await pendingLegacyChoice().catch(() => null)) {
    await new Promise<void>((resolve) => {
      const off = onBridge((m) => m.type === "account-ready" && (off(), resolve()));
      // Listening first, then checking again: a decision made between the first check and the
      // subscription would otherwise be missed (the engine would wait until the next reload).
      void pendingLegacyChoice().then((still) => !still && (off(), resolve()), () => {});
    });
  }

  const room = OBR.room.id;
  const sheets = createSheetSync(obrSheetBus(), {
    sheets: { listSheets, getSheet, saveSheet: (s) => saveSheet(s) },
    copies: idbCopies,
    identity: () => roomIdentity(room),
    pins: idbPins,
    counter: idbSeq,
    onChange: (what) => postBridge({ type: "updated", what }),
    onPeers: (status) => void dbPut("meta", peersKey(room), status).then(() => postBridge({ type: "updated", what: "peers" })),
    onReject: (reason) => console.warn("[RollHaven] ficha recusada:", reason),
    onOrigins: (origins) => void putOrigins(room, origins).then(() => postBridge({ type: "updated", what: "origins" }), quiet),
    onRefused: (n) => void addRefused(room, n).then(() => postBridge({ type: "updated", what: "notices" }), quiet),
    onDropped: (n) => void addDropped(room, n).then(() => postBridge({ type: "updated", what: "notices" }), quiet),
  });
  try {
    await sheets.start();
  } catch (e) {
    console.error("[RollHaven] background: sheet sharing failed", e);
    return;
  }
  // After start: the engine needs its identity and keys before handling anything.
  onBridge((m) => {
    if (m.type === "own-changed") sheets.localChanged().catch(quiet);
    if (m.type === "copy-changed") sheets.copyChanged(m.key).catch(quiet);
    if (m.type === "trust-changed") sheets.trustChanged().catch(quiet);
  });
  sheets.localChanged().catch(quiet); // edits made while this page was not running
  setInterval(() => sheets.tick().catch(quiet), 5000);
});
