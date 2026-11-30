// @vitest-environment jsdom
// Trusted-devices UI: what is shown, and that every decision needs a confirmation before it is saved.
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../obr";
import { idbPins, observeKey, OLD_DEVICE_MS } from "../share/pins";
import { bindAccount, unbindAccount } from "../storage/db";
import { DevicesPanel, TrustBanners } from "./AccountPanels";

const fp = (n: number) => n.toString(16).padStart(64, "0");
const session: Session = { id: "gm", roomId: "r1", name: "Mestre", role: "GM", color: "#000", inOwlbear: true };
let root: HTMLDivElement;
const wait = () => act(async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5)); });
const button = (label: string, n = 0) => [...root.querySelectorAll("button")].filter((b) => b.textContent === label)[n]!;

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory();
  unbindAccount();
  await bindAccount("gm");
  root = document.createElement("div");
  document.body.appendChild(root);
  const old = Date.now() - OLD_DEVICE_MS - 1000;
  await observeKey(idbPins, "r1", "p1", "Ana", fp(1), old); // trusted, not seen for 90+ days
  await observeKey(idbPins, "r1", "p1", "Ana", fp(2), Date.now()); // new device: pending
});
afterEach(() => {
  render(null, root);
  root.remove();
});

describe("painel de dispositivos confiáveis", () => {
  it("mostra participante, impressão digital, estado, contatos, aviso de dispositivo antigo e que revogar é local", async () => {
    render(<DevicesPanel session={session} ask={async () => false} onClose={() => {}} />, root);
    await wait();
    const text = root.textContent!;
    expect(text).toContain("Ana");
    expect(text).toContain("confiável");
    expect(text).toContain("pendente");
    expect(text).toContain("antigo");
    expect(text).toContain("Primeiro contato");
    expect(text).toContain("Último contato");
    expect(text).toMatch(/só neste navegador/);
    expect(text).toMatch(/não apaga o que o dispositivo já recebeu/);
    expect(root.querySelectorAll("li.device")).toHaveLength(2);
  });

  it("nenhuma decisão é salva sem confirmação; confirmada, é salva", async () => {
    const ask = vi.fn(async () => false);
    render(<DevicesPanel session={session} ask={ask} onClose={() => {}} />, root);
    await wait();
    await act(async () => button("Revogar").click());
    await wait();
    expect(ask).toHaveBeenCalledTimes(1);
    expect((await idbPins.get("r1/p1"))!.keys[0]!.status).toBe("trusted"); // cancelled: unchanged
    ask.mockResolvedValue(true);
    await act(async () => button("Adicionar").click());
    await wait();
    const p = (await idbPins.get("r1/p1"))!;
    expect(p.keys.map((k) => k.status)).toEqual(["trusted", "trusted"]);
    expect(p.pending).toEqual([]);
  });

  it("aviso acima da ficha: Adicionar, Substituir, Recusar e Ver dispositivos", async () => {
    const onManage = vi.fn();
    render(<TrustBanners session={session} ask={async () => true} onManage={onManage} />, root);
    await wait();
    expect(root.textContent).toContain("Ana apareceu com um dispositivo novo");
    for (const l of ["Adicionar", "Substituir", "Recusar", "Ver dispositivos"]) expect(button(l)).toBeDefined();
    await act(async () => button("Recusar").click());
    await wait();
    expect((await idbPins.get("r1/p1"))!.keys.map((k) => k.status)).toEqual(["trusted", "revoked"]);
    expect(root.textContent).not.toContain("apareceu com um dispositivo novo");
  });
});
