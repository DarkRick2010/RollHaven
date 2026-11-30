// Wiring to Owlbear (mocked SDK) and between the pages of one browser. Behaviour, not structure:
// what goes to the room, where identity/role come from, and what the background page does when.
import { beforeEach, describe, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => {
  const handlers: Record<string, (...a: unknown[]) => void> = {};
  const player = {
    id: "user-me", getName: vi.fn(async () => "Eu"), getColor: vi.fn(async () => "#112233"),
    getConnectionId: vi.fn(async () => "conn-me"), getMetadata: vi.fn(async () => ({})), getRole: vi.fn(async () => "PLAYER"),
    setMetadata: vi.fn(async () => {}), onChange: vi.fn((cb) => ((handlers.player = cb), () => {})),
  };
  const OBR = {
    isAvailable: true,
    room: { id: "room-1" },
    player,
    broadcast: {
      sendMessage: vi.fn(async () => {}),
      onMessage: vi.fn((channel: string, cb) => ((handlers[`msg:${channel}`] = cb), () => {})),
    },
    party: {
      getPlayers: vi.fn(async () => [
        { id: "user-gm", connectionId: "conn-gm", name: "Mestre", color: "#ff0000", role: "GM", metadata: { k: 1 } },
      ]),
      onChange: vi.fn((cb) => ((handlers.party = cb), () => {})),
    },
    popover: { open: vi.fn(async () => {}) },
    action: { setBadgeText: vi.fn(async () => {}), onOpenChange: vi.fn(), isOpen: vi.fn(async () => false) },
    onReady: vi.fn((cb) => (handlers.ready = cb)),
  };
  return { OBR, handlers };
});
vi.mock("@owlbear-rodeo/sdk", () => ({ default: sdk.OBR }));

beforeEach(() => vi.clearAllMocks());

describe("obrSheetBus (fichas) e obrBus (rolagens)", () => {
  it("fichas: envia só aos OUTROS no canal próprio; papel e identidade vêm do SDK", async () => {
    const { obrSheetBus } = await import("./share/obrSheetBus");
    const { SHEET_CHANNEL, PUBKEY_KEY, PUBKEY_V2_KEY } = await import("./share/protocol");
    const bus = obrSheetBus();
    expect(bus.roomId).toBe("room-1");
    const msg = { v: 2, type: "sealed", kind: "unshare", toId: "user-gm", toFp: "a".repeat(64), fromFp: "b".repeat(64), iv: "x".repeat(16), ct: "QUJD" } as const;
    await bus.send(msg);
    expect(sdk.OBR.broadcast.sendMessage).toHaveBeenCalledWith(SHEET_CHANNEL, msg, { destination: "REMOTE" });
    expect(await bus.getSelf()).toEqual({ id: "user-me", connectionId: "conn-me", name: "Eu", color: "#112233", metadata: {}, role: "PLAYER" });
    expect((await bus.getParty())[0]).toMatchObject({ id: "user-gm", role: "GM", connectionId: "conn-gm" });
    // Received messages: sender = Owlbear's connectionId, never something from the payload.
    const got: Array<[unknown, string]> = [];
    bus.onMessage((d, c) => got.push([d, c]));
    sdk.handlers[`msg:${SHEET_CHANNEL}`]!({ data: { v: 1, connectionId: "forjado" }, connectionId: "conn-real" });
    expect(got).toEqual([[{ v: 1, connectionId: "forjado" }, "conn-real"]]);
    // Own role change reaches the engine (promotion/demotion).
    const roles: string[] = [];
    bus.onSelfChange((m) => roles.push(m.role));
    sdk.handlers.player!({ id: "user-me", connectionId: "conn-me", name: "Eu", color: "#112233", role: "GM", metadata: {} });
    expect(roles).toEqual(["GM"]);
    // Only the PUBLIC key goes into the (world-readable) player metadata.
    await bus.publishKey({ kty: "EC", crv: "P-256", x: "x".repeat(43), y: "y".repeat(43) });
    // v2 key of this room published; the old global v1 key removed (it would link rooms).
    expect(sdk.OBR.player.setMetadata).toHaveBeenCalledWith({
      [PUBKEY_V2_KEY]: { v: 2, jwk: { kty: "EC", crv: "P-256", x: "x".repeat(43), y: "y".repeat(43) } }, [PUBKEY_KEY]: undefined,
    });
    expect(JSON.stringify(sdk.OBR.player.setMetadata.mock.calls)).not.toMatch(/"d"|private/i);
  });

  it("rolagens: canal próprio, só aos outros", async () => {
    const { obrBus } = await import("./sync/obrBus");
    const { ROLL_CHANNEL } = await import("./sync/protocol");
    const bus = obrBus();
    const m = { v: 1 as const, type: "roll" as const, roll: {} as never };
    await bus.send(m);
    expect(sdk.OBR.broadcast.sendMessage).toHaveBeenCalledWith(ROLL_CHANNEL, m, { destination: "REMOTE" });
  });
});

describe("ponte entre páginas do mesmo navegador", () => {
  it("entrega mensagens a outra página e ignora lixo", async () => {
    vi.resetModules();
    const a = await import("./share/bridge");
    vi.resetModules();
    const b = await import("./share/bridge"); // another page = another module instance
    const got: unknown[] = [];
    const off = b.onBridge((m) => got.push(m));
    a.postBridge({ type: "copy-changed", key: "r/o/s" });
    new BroadcastChannel("fate-roller.sheets").postMessage("lixo"); // not an object: ignored
    await new Promise((r) => setTimeout(r, 30));
    expect(got).toEqual([{ type: "copy-changed", key: "r/o/s" }]);
    off();
  });
});
