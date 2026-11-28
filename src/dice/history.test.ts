import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { dbAll, dbPut } from "../storage/db";
import { resolveRoll } from "./fate";
import { addRoll, clearRolls, HISTORY_LIMIT, listRolls, type RollRecord } from "./history";

const record = (at: number): RollRecord => ({
  ...resolveRoll({ skill: { name: "Lutar", rating: 3 }, modifier: 0, target: { kind: "difficulty", value: 2 } }, 1),
  id: `r${at}`,
  at,
  characterName: "Ailin",
});

describe("histórico local de rolagens", () => {
  it("salva e lista da mais recente para a mais antiga", async () => {
    await clearRolls();
    await addRoll(record(1));
    await addRoll(record(3));
    await addRoll(record(2));
    expect((await listRolls()).map((r) => r.at)).toEqual([3, 2, 1]);
  });

  it("registra um único dado e nada da ficha além do nome", async () => {
    await clearRolls();
    await addRoll(record(10));
    const [r] = await listRolls();
    expect(r).toMatchObject({ characterName: "Ailin", die: 1, total: 4, shifts: 2, outcome: "success" });
    expect(Object.keys(r!).sort()).toEqual(
      ["at", "characterName", "die", "id", "modifier", "outcome", "shifts", "skill", "target", "total"].sort(),
    );
  });

  it(`mantém só as ${HISTORY_LIMIT} mais recentes`, async () => {
    await clearRolls();
    for (let i = 1; i <= HISTORY_LIMIT + 5; i++) await addRoll(record(i));
    const all = await listRolls();
    expect(all).toHaveLength(HISTORY_LIMIT);
    expect(all.at(-1)!.at).toBe(6);
  });

  it("esconde registros antigos de 4 dados sem apagá-los; limpar remove tudo", async () => {
    await clearRolls();
    const legacy = { id: "old", at: 5, characterName: "Ailin", dice: [1, 0, 0, -1], diceSum: 0, total: 3, modifier: 0, skill: { name: "Lutar", rating: 3 } };
    await dbPut("rolls", legacy.id, legacy);
    await addRoll(record(7));
    expect((await listRolls()).map((r) => r.id)).toEqual(["r7"]);
    expect(await dbAll("rolls")).toHaveLength(2);

    await clearRolls();
    expect(await dbAll("rolls")).toEqual([]);
  });
});
