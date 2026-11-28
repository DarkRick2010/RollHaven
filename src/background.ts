// Always-loaded page declared by `background_url` in the manifest.
// Records room rolls while the popover is closed, and shows an unread counter on the action button.
import OBR from "@owlbear-rodeo/sdk";
import { dbPut, HEARTBEAT_KEY } from "./storage/db";
import { obrBus } from "./sync/obrBus";
import { createRoomSync } from "./sync/roomSync";

OBR.onReady(async () => {
  dbPut("meta", HEARTBEAT_KEY, Date.now()).catch((e) => console.error("[FATE Roller] background: IndexedDB failed", e));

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
    onReject: (reason) => console.warn("[FATE Roller] rolagem recusada:", reason),
  });
  await sync.start().catch((e) => console.error("[FATE Roller] background: sync failed", e));
  started = true;
});
