// The background page (always loaded): what it starts, in which order, and what it does on failure.
// Owlbear SDK and the engines are mocked; the engines have their own multi-client tests.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

const engine = vi.hoisted(() => ({
  roomStart: vi.fn(async () => {}),
  sheetStart: vi.fn(async () => {}),
  localChanged: vi.fn(async () => {}),
  copyChanged: vi.fn(async () => {}),
  tick: vi.fn(async () => {}),
  bridge: [] as Array<(m: unknown) => void>,
  purge: vi.fn(async () => 0),
  bind: vi.fn(async () => "db"),
}));
vi.mock("./sync/roomSync", () => ({ createRoomSync: () => ({ start: engine.roomStart }) }));
vi.mock("./share/sheetSync", () => ({
  createSheetSync: () => ({ start: engine.sheetStart, localChanged: engine.localChanged, copyChanged: engine.copyChanged, tick: engine.tick }),
}));
vi.mock("./share/bridge", () => ({ onBridge: (cb: (m: unknown) => void) => (engine.bridge.push(cb), () => {}), postBridge: vi.fn() }));
vi.mock("./sync/roomHistory", () => ({ purgeIdleRooms: engine.purge }));
vi.mock("./storage/db", () => ({ dbPut: vi.fn(async () => {}), HEARTBEAT_KEY: "hb", bindAccount: engine.bind }));
vi.mock("./storage/account", () => ({ pendingLegacyChoice: async () => null }));
vi.mock("./share/crypto", () => ({ roomIdentity: vi.fn() }));
vi.mock("./share/pins", () => ({ idbPins: {} }));


beforeEach(() => vi.clearAllMocks());

describe("página de fundo", () => {
  afterEach(() => vi.useRealTimers());

  async function boot() {
    vi.resetModules();
    engine.bridge.length = 0;
    await import("./background");
    await sdk.handlers.ready!();
  }

  it("abre as notificações, limpa salas antigas e só atende a ponte depois de o motor iniciar", async () => {
    let release!: () => void;
    engine.sheetStart.mockImplementationOnce(() => new Promise<void>((r) => (release = r)));
    vi.useFakeTimers({ toFake: ["setInterval"] });
    const booting = boot();
    await vi.waitFor(() => expect(engine.sheetStart).toHaveBeenCalled());
    expect(sdk.OBR.popover.open).toHaveBeenCalled();
    expect(engine.purge).toHaveBeenCalledWith("room-1");
    expect(engine.bridge).toHaveLength(0); // engine not started: nothing listens yet
    release();
    await booting;
    expect(engine.bridge).toHaveLength(1);
    engine.bridge[0]!({ type: "own-changed" });
    engine.bridge[0]!({ type: "copy-changed", key: "room-1/p/s" });
    expect(engine.copyChanged).toHaveBeenCalledWith("room-1/p/s");
    expect(engine.localChanged).toHaveBeenCalledTimes(2); // once at start (edits while closed) + bridge
    vi.advanceTimersByTime(5000);
    expect(engine.tick).toHaveBeenCalledTimes(1);
  });

  it("se o motor de fichas falhar ao iniciar, nada fica pendurado na ponte", async () => {
    engine.sheetStart.mockRejectedValueOnce(new Error("sem chave"));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    await boot();
    expect(engine.bridge).toHaveLength(0);
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });
});
