import "fake-indexeddb/auto";
import { describe, expect, it, vi } from "vitest";
import { createAutosaver, type SaveStatus } from "./autosave";
import { emptySheet, type Sheet } from "./model";
import { getSheet, saveSheet } from "./store";

function setup(delay = DELAY) {
  const statuses: SaveStatus[] = [];
  let conflictWith: Sheet | undefined;
  const save = vi.fn((s: Sheet, force: boolean) => saveSheet(s, { force }));
  const saver = createAutosaver({
    save, delay,
    onStatus: (st, d) => {
      statuses.push(st);
      if (d?.current) conflictWith = d.current;
    },
  });
  return { saver, save, statuses, conflict: () => conflictWith };
}

// Real timers: fake timers would also freeze fake-indexeddb's internal scheduling.
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Let the debounce fire and the IndexedDB write finish. */
const settle = (ms = DELAY) => wait(ms + 40);
const DELAY = 40;

describe("salvamento automático", () => {
  it("digitação rápida gera UMA gravação, com o texto final", async () => {
    const base = await saveSheet({ ...emptySheet(), name: "A" });
    const { saver, save, statuses } = setup();
    for (const name of ["Ai", "Ail", "Aili", "Ailin"]) {
      saver.edit({ ...base, name });
      await wait(5); // bem menos que o atraso
    }
    expect(save).not.toHaveBeenCalled();
    expect(statuses.at(-1)).toBe("pending");
    await settle();
    expect(save).toHaveBeenCalledTimes(1);
    expect((await getSheet(base.id))!.name).toBe("Ailin");
    expect(statuses.at(-1)).toBe("saved");
  });

  it("flush grava imediatamente (fechar o popover / trocar de aba)", async () => {
    const base = await saveSheet({ ...emptySheet(), name: "A" });
    const { saver } = setup();
    saver.edit({ ...base, fatePoints: 3 });
    await saver.flush();
    expect((await getSheet(base.id))!.fatePoints).toBe(3);
  });

  it("edições feitas durante uma gravação não viram conflito consigo mesmas", async () => {
    const base = await saveSheet({ ...emptySheet(), name: "A" });
    const { saver, statuses } = setup();
    saver.edit({ ...base, fatePoints: 1 });
    await settle();
    saver.edit({ ...base, fatePoints: 2 }); // ainda com a revisão antiga na cópia da interface
    await settle();
    expect(statuses).not.toContain("conflict");
    expect((await getSheet(base.id))!.fatePoints).toBe(2);
  });

  it("conflito: outra janela gravou antes; nada é sobrescrito em silêncio", async () => {
    const base = await saveSheet({ ...emptySheet(), name: "Original" });
    await saveSheet({ ...base, name: "Outra janela" }); // revisão avançou por fora
    const { saver, statuses, conflict } = setup();
    saver.edit({ ...base, name: "Minha edição" });
    await settle();
    expect(statuses.at(-1)).toBe("conflict");
    expect(conflict()!.name).toBe("Outra janela");
    expect((await getSheet(base.id))!.name).toBe("Outra janela");

    saver.edit({ ...base, name: "Minha edição 2" }); // bloqueado até decidir
    await settle();
    expect((await getSheet(base.id))!.name).toBe("Outra janela");
  });

  it("conflito resolvido com 'manter a minha' grava a versão do jogador", async () => {
    const base = await saveSheet({ ...emptySheet(), name: "Original" });
    await saveSheet({ ...base, name: "Outra janela" });
    const { saver, statuses } = setup();
    saver.edit({ ...base, name: "Minha" });
    await settle();
    await saver.resolve("mine");
    expect((await getSheet(base.id))!.name).toBe("Minha");
    expect(statuses.at(-1)).toBe("saved");
  });

  it("conflito resolvido com 'usar a salva' descarta a edição e volta a salvar normalmente", async () => {
    const base = await saveSheet({ ...emptySheet(), name: "Original" });
    const theirs = await saveSheet({ ...base, name: "Outra janela" });
    const { saver, statuses } = setup();
    saver.edit({ ...base, name: "Minha" });
    await settle();
    await saver.resolve("theirs", theirs);
    saver.edit({ ...theirs, fatePoints: 5 });
    await settle();
    const stored = (await getSheet(base.id))!;
    expect(stored).toMatchObject({ name: "Outra janela", fatePoints: 5 });
    expect(statuses.at(-1)).toBe("saved");
  });

  it("erro de gravação mantém a edição para tentar de novo", async () => {
    const statuses: SaveStatus[] = [];
    let fail = true;
    const base = await saveSheet({ ...emptySheet(), name: "A" });
    const saver = createAutosaver({
      delay: DELAY,
      save: (s, force) => (fail ? Promise.reject(new Error("disco cheio")) : saveSheet(s, { force })),
      onStatus: (st) => statuses.push(st),
    });
    saver.edit({ ...base, name: "Nova" });
    await settle();
    expect(statuses.at(-1)).toBe("error");
    expect(saver.hasPending()).toBe(true);
    fail = false;
    await saver.flush();
    expect((await getSheet(base.id))!.name).toBe("Nova");
  });
});
