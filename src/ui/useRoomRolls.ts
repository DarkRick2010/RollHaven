import OBR from "@owlbear-rodeo/sdk";
import { useEffect, useRef, useState } from "preact/hooks";
import type { RollRecord } from "../dice/history";
import type { Session } from "../obr";
import { obrBus } from "../sync/obrBus";
import type { RoomRoll } from "../sync/roomHistory";
import { createRoomSync, type RoomSync } from "../sync/roomSync";

/** Room history for the popover. Inactive outside Owlbear (no room to share with). */
export function useRoomRolls(session: Session | null) {
  const [rolls, setRolls] = useState<RoomRoll[]>([]);
  const [selfId, setSelfId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sync = useRef<RoomSync | null>(null);
  const active = !!session?.inOwlbear;

  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let instance: RoomSync | null = null;
    (async () => {
      setSelfId(OBR.player.id);
      let refreshing = false;
      const refresh = async () => {
        if (refreshing || !instance) return;
        refreshing = true;
        try {
          const list = await instance.list();
          if (!stopped) setRolls(list);
        } finally {
          refreshing = false;
        }
      };
      instance = createRoomSync(obrBus(), {
        onStored: () => void refresh(),
        onReject: (reason) => console.warn("[FATE Roller] rolagem recusada:", reason),
      });
      sync.current = instance;
      await instance.start();
      await refresh();
    })().catch((e) => !stopped && setError(`Sincronização com a sala indisponível: ${String(e)}`));
    return () => {
      stopped = true;
      instance?.stop();
      sync.current = null;
    };
  }, [active]);

  return {
    active, rolls, selfId, error,
    async publish(record: RollRecord) {
      if (!sync.current) return;
      try {
        await sync.current.publish(record);
        setRolls(await sync.current.list());
      } catch (e) {
        setError(`A rolagem foi feita, mas não foi enviada à sala: ${String(e)}`);
      }
    },
  };
}
