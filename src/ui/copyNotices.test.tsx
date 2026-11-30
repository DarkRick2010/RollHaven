// @vitest-environment jsdom
// Multi-device notices (M3/M4): states, actions behind confirmation, expiry warnings, the player's notice.
import { render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptySheet } from "../sheet/model";
import { newCopy, type SharedCopy } from "../share/copies";
import { COPY_TTL_MS } from "../share/sheetSync";
import { CopyStatus, originTag, RefusedNotice } from "./CopyNotices";

const fp = (n: number) => n.toString(16).padStart(64, "0");
const DAY = 24 * 3600_000;
let root: HTMLDivElement;
beforeEach(() => {
  root = document.createElement("div");
  document.body.appendChild(root);
});
afterEach(() => {
  render(null, root);
  root.remove();
});
const button = (label: string) => [...root.querySelectorAll("button")].find((b) => b.textContent === label);
const copyOf = (extra: Partial<SharedCopy> = {}): SharedCopy => ({ ...newCopy("r1", "p1", "Ana", "s1", Date.now()), sourceFp: fp(1), ...extra });

describe("avisos de cópia do mestre", () => {
  it("revogada com alterações pendentes: explica e só descarta depois de confirmar", async () => {
    const onDiscard = vi.fn();
    const ask = vi.fn(async () => false);
    const c = copyOf({ fields: { trouble: "x" } });
    render(<CopyStatus copy={c} origin={{ state: "revoked" }} ask={ask} onRetry={() => {}} onDiscard={onDiscard} onDevices={() => {}} />, root);
    expect(root.textContent).toMatch(/Você revogou o dispositivo de origem/);
    expect(root.textContent).toMatch(/suas alterações não serão entregues/);
    await act(async () => button("Descartar as minhas alterações")!.click());
    expect(ask).toHaveBeenCalledTimes(1);
    expect(onDiscard).not.toHaveBeenCalled(); // cancelled
    ask.mockResolvedValue(true);
    await act(async () => button("Descartar as minhas alterações")!.click());
    expect(onDiscard).toHaveBeenCalledTimes(1);
  });

  it("descartar com edição já enviada: a confirmação não promete que a ficha do jogador não mudou", async () => {
    const ask = vi.fn(async (_r: { detail?: unknown }) => false);
    const c = copyOf({ fields: { trouble: "x" }, inflight: { editId: "e", base: 1, fields: { trouble: "x" }, at: 0, attempts: 2 } });
    render(<CopyStatus copy={c} origin={{ state: "revoked" }} ask={ask} onRetry={() => {}} onDiscard={() => {}} onDevices={() => {}} />, root);
    await act(async () => button("Descartar as minhas alterações")!.click());
    expect(String(ask.mock.calls[0]![0].detail)).toMatch(/já foi enviada a Ana e pode ter sido aplicada/);
    expect(String(ask.mock.calls[0]![0].detail)).not.toMatch(/A ficha do jogador não muda/);
  });

  it("sem resposta: diz que é suposição, oferece tentar de novo; offline e substituído têm textos próprios", () => {
    const c = copyOf({ fields: { trouble: "x" }, inflight: { editId: "e", base: 1, fields: { trouble: "x" }, at: 0, attempts: 6 } });
    render(<CopyStatus copy={c} origin={{ state: "unanswered" }} ask={async () => true} onRetry={() => {}} onDiscard={() => {}} onDevices={() => {}} />, root);
    expect(root.textContent).toMatch(/Isto é só uma suposição/);
    expect(button("Tentar de novo agora")).toBeDefined();
    render(<CopyStatus copy={c} origin={{ state: "offline" }} ask={async () => true} onRetry={() => {}} onDiscard={() => {}} onDevices={() => {}} />, root);
    expect(root.textContent).toMatch(/fora da sala.*entregues quando ele voltar/);
    render(<CopyStatus copy={c} origin={{ state: "replaced" }} ask={async () => true} onRetry={() => {}} onDiscard={() => {}} onDevices={() => {}} />, root);
    expect(root.textContent).toMatch(/foi substituído/);
  });

  it("expiração: aviso antes dos 60 dias; com alterações pendentes, mantida até o mestre decidir", () => {
    const old = Date.now() - 55 * DAY;
    render(<CopyStatus copy={copyOf({ receivedAt: old })} origin={{ state: "offline" }} ask={async () => true} onRetry={() => {}} onDiscard={() => {}} onDevices={() => {}} />, root);
    expect(root.textContent).toMatch(/Sem contato com Ana há 55 dias.*será removida deste navegador em 5 dias/);
    render(<CopyStatus copy={copyOf({ receivedAt: old, fields: { trouble: "x" } })} origin={{ state: "offline" }} ask={async () => true} onRetry={() => {}} onDiscard={() => {}} onDevices={() => {}} />, root);
    expect(root.textContent).toMatch(/é mantida até você decidir descartá-las/);
    expect(originTag(copyOf({ receivedAt: Date.now() - COPY_TTL_MS - DAY, fields: { trouble: "x" } }), { state: "offline" })).toBe("sem contato");
  });

  it("colisão de origem: avisa que nada foi substituído; etiqueta '2 origens'", () => {
    const c = copyOf({ collision: { fp: fp(2), revision: 3, at: Date.now(), notifiedAt: Date.now() } });
    render(<CopyStatus copy={c} origin={{ state: "online" }} ask={async () => true} onRetry={() => {}} onDiscard={() => {}} onDevices={() => {}} />, root);
    expect(root.textContent).toMatch(/A mesma ficha está chegando de outro dispositivo de Ana/);
    expect(root.textContent).toMatch(/nada foi substituído/);
    expect(originTag(c, { state: "online" })).toBe("2 origens");
  });
});

describe("aviso do jogador (M4)", () => {
  it("mostra só enquanto recente, e cria a ficha separada só depois de confirmar", async () => {
    const sheet = { ...emptySheet(), name: "Ailin" };
    const onSeparate = vi.fn();
    render(<RefusedNotice sheet={sheet} notice={{ holderFp: fp(1), at: Date.now() - 60 * 60_000 }} ask={async () => true} onSeparate={onSeparate} />, root);
    expect(root.textContent).toBe(""); // stale
    const ask = vi.fn(async () => true);
    render(<RefusedNotice sheet={sheet} notice={{ holderFp: fp(1), at: Date.now() }} ask={ask} onSeparate={onSeparate} />, root);
    expect(root.textContent).toMatch(/O mestre já recebe esta ficha de outro dispositivo seu/);
    await act(async () => button("Compartilhar como ficha separada")!.click());
    expect(ask).toHaveBeenCalledTimes(1);
    expect(onSeparate).toHaveBeenCalledTimes(1);
  });
});
