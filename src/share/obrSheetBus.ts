// SheetBus backed by the real Owlbear SDK (official APIs only). Call after OBR.onReady.
import OBR, { type Player } from "@owlbear-rodeo/sdk";
import { PUBKEY_KEY, PUBKEY_V2_KEY, SHEET_CHANNEL } from "./protocol";
import type { SheetBus, SyncMember } from "./sheetSync";

const toMember = (p: Player): SyncMember => ({
  id: p.id, connectionId: p.connectionId, name: p.name, color: p.color, metadata: p.metadata, role: p.role,
});

export function obrSheetBus(): SheetBus {
  return {
    roomId: OBR.room.id,
    async getSelf() {
      const [name, color, connectionId, metadata, role] = await Promise.all([
        OBR.player.getName(), OBR.player.getColor(), OBR.player.getConnectionId(), OBR.player.getMetadata(), OBR.player.getRole(),
      ]);
      return { id: OBR.player.id, connectionId, name, color, metadata, role };
    },
    send: (message) => OBR.broadcast.sendMessage(SHEET_CHANNEL, message, { destination: "REMOTE" }),
    onMessage: (cb) => OBR.broadcast.onMessage(SHEET_CHANNEL, (e) => cb(e.data, e.connectionId)),
    getParty: async () => (await OBR.party.getPlayers()).map(toMember),
    onPartyChange: (cb) => OBR.party.onChange((players) => cb(players.map(toMember))),
    onSelfChange: (cb) => OBR.player.onChange((p) => cb(toMember(p))),
    // Only the PUBLIC key of THIS room (everyone can read player metadata). The old v1 global key is
    // removed: left there, it would let anyone link this person across rooms.
    publishKey: (jwk) => OBR.player.setMetadata({ [PUBKEY_V2_KEY]: { v: 2, jwk }, [PUBKEY_KEY]: undefined }),
  };
}
