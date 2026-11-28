// RoomBus backed by the real Owlbear SDK. Only official APIs (docs/PLANO.md seção 13).
import OBR, { type Player } from "@owlbear-rodeo/sdk";
import { ROLL_CHANNEL, SNAPSHOT_KEY } from "./protocol";
import type { Member, RoomBus } from "./roomSync";

const toMember = (p: Player): Member => ({ id: p.id, connectionId: p.connectionId, name: p.name, color: p.color, metadata: p.metadata });

/** Call only after OBR.onReady. */
export function obrBus(): RoomBus {
  return {
    roomId: OBR.room.id,
    async getSelf() {
      const [name, color, connectionId, metadata] = await Promise.all([
        OBR.player.getName(), OBR.player.getColor(), OBR.player.getConnectionId(), OBR.player.getMetadata(),
      ]);
      return { id: OBR.player.id, connectionId, name, color, metadata };
    },
    send: (message) => OBR.broadcast.sendMessage(ROLL_CHANNEL, message, { destination: "REMOTE" }),
    onMessage: (cb) => OBR.broadcast.onMessage(ROLL_CHANNEL, (e) => cb(e.data, e.connectionId)),
    getParty: async () => (await OBR.party.getPlayers()).map(toMember),
    onPartyChange: (cb) => OBR.party.onChange((players) => cb(players.map(toMember))),
    setSnapshot: (rolls) => OBR.player.setMetadata({ [SNAPSHOT_KEY]: rolls }),
  };
}
