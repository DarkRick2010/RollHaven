// @vitest-environment jsdom
// Deleting sheets: confirmation dialog, IndexedDB, other sheets intact, persistence after reopening,
// and the GM's "remove from organization" that never touches the player's sheet.
import "fake-indexeddb/auto";
import { render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import type { Session } from "../obr";
import { emptySheet, type Sheet } from "../sheet/model";
import { deleteSheet, getSheet, listSheets, saveSheet, setActiveSheetId } from "../sheet/store";
import { addRoll, listRolls, type RollRecord } from "../dice/history";
import { defaultCampaign, getCampaign, NPCS, placeItem, saveCampaign } from "../share/campaign";
import { idbCopies, newCopy } from "../share/copies";
import { useConfirm } from "./ConfirmDialog";
import { useCampaign, type CampaignApi } from "./useCampaign";
import { useSheets } from "./useSheets";

const root = document.createElement("div");
document.body.append(root);
afterEach(() => act(() => render(null, root)));
const wait = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

const gm: Session = { id: "gm", roomId: "r1", name: "Mestre", role: "GM", color: "#fff", inOwlbear: true };
const player: Session = { ...gm, id: "p1", name: "Ana", role: "PLAYER" };

let sheets: ReturnType<typeof useSheets>;
let campaign: CampaignApi;
let confirm: ReturnType<typeof useConfirm>;
/** Same flow as App.deleteSheet: confirm with the name, delete, clean the campaign placement. */
async function deleteFlow(s: Sheet) {
  if (!(await confirm.ask({ title: `Excluir a ficha ${s.name}?`, confirmLabel: "Excluir" }))) return;
  await sheets.remove(s);
  campaign.unplace(s.id);
}
function Probe({ session }: { session: Session }) {
  sheets = useSheets(session);
  campaign = useCampaign(session);
  confirm = useConfirm();
  return <div>{confirm.dialog}</div>;
}
async function mount(session: Session) {
  act(() => render(<Probe session={session} />, root));
  await wait();
}
const button = (label: string) => [...root.querySelectorAll<HTMLButtonElement>(".confirm-box button")].find((b) => b.textContent === label)!;

/** Starts the flow, answers the dialog, waits for the deletion. */
async function answer(s: Sheet, label: "Cancelar" | "Excluir") {
  let done!: Promise<void>;
  act(() => { done = deleteFlow(sheets.sheets.find((x) => x.id === s.id)!); });
  await wait();
  act(() => button(label).click());
  await act(() => done);
  await wait();
}

async function seed(...items: Array<[string, Partial<Sheet>?]>) {
  for (const s of await listSheets()) await deleteSheet(s.id);
  const out: Sheet[] = [];
  for (const [name, extra] of items) out.push(await saveSheet({ ...emptySheet(), name, roomId: "r1", ...extra }));
  return out;
}

describe("exclusão de fichas", () => {
  it("cancelar não exclui nada; o diálogo mostra o nome e começa em 'Cancelar'", async () => {
    const [a] = await seed(["Ailin Ravel"]);
    await mount(player);
    let done!: Promise<void>;
    act(() => { done = deleteFlow(sheets.sheets.find((s) => s.id === a!.id)!); });
    await wait();
    expect(root.querySelector(".confirm-title")?.textContent).toBe("Excluir a ficha Ailin Ravel?");
    expect(document.activeElement?.textContent).toBe("Cancelar"); // Enter right away does not delete
    act(() => button("Cancelar").click());
    await act(() => done);
    expect(root.querySelector(".confirm-box")).toBeNull();
    expect(await getSheet(a!.id)).toBeDefined();
    expect(sheets.sheets).toHaveLength(1);
  });

  it("Esc também cancela", async () => {
    const [a] = await seed(["Ailin Ravel"]);
    await mount(player);
    let done!: Promise<void>;
    act(() => { done = deleteFlow(sheets.sheets.find((s) => s.id === a!.id)!); });
    await wait();
    act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    await act(() => done);
    expect(await getSheet(a!.id)).toBeDefined();
  });

  it("jogador exclui a própria ficha: some do seletor e do IndexedDB, a outra fica, histórico mantido", async () => {
    const [a, b] = await seed(["Ailin Ravel"], ["Bruna"]);
    await setActiveSheetId(b!.id);
    const roll = { id: "roll-1", at: 1, characterName: "Ailin Ravel" } as unknown as RollRecord;
    await addRoll(roll);
    const rollsBefore = (await listRolls()).length;
    await mount(player);
    await answer(a!, "Excluir");
    expect(sheets.sheets.map((s) => s.name)).toEqual(["Bruna"]); // picker list updated at once
    expect(sheets.active?.id).toBe(b!.id); // deleting another sheet keeps the active one
    expect(await getSheet(a!.id)).toBeUndefined();
    expect(await getSheet(b!.id)).toEqual(expect.objectContaining({ name: "Bruna", revision: b!.revision }));
    expect((await listRolls()).length).toBe(rollsBefore);
    // Reopen the panel: still gone.
    act(() => render(null, root));
    await mount(player);
    expect(sheets.sheets.map((s) => s.name)).toEqual(["Bruna"]);
  });

  it("mestre exclui ficha própria e NPC: dados locais e categoria limpos, outras fichas intactas", async () => {
    const [mine, npc, keep] = await seed(["PC do Mestre"], ["Guarda", { kind: "npc" }], ["Comerciante", { kind: "npc" }]);
    await saveCampaign("r1", placeItem(placeItem(defaultCampaign(), npc!.id, NPCS), keep!.id, NPCS));
    await mount(gm);
    await answer(mine!, "Excluir");
    await answer(npc!, "Excluir");
    expect(sheets.sheets.map((s) => s.name)).toEqual(["Comerciante"]);
    expect(await getSheet(mine!.id)).toBeUndefined();
    expect(await getSheet(npc!.id)).toBeUndefined();
    const camp = await getCampaign("r1");
    expect(camp.placement[npc!.id]).toBeUndefined();
    expect(camp.placement[keep!.id]).toBe(NPCS); // other placements untouched
    act(() => render(null, root));
    await mount(gm);
    expect(sheets.sheets.map((s) => s.name)).toEqual(["Comerciante"]);
  });

  it("mestre remove ficha de jogador da organização: continua do jogador, não volta ao reabrir", async () => {
    await seed();
    const copy = newCopy("r1", "p1", "Ana", "s1", 0);
    copy.sheet = { ...copy.sheet, name: "Ailin Ravel" };
    await idbCopies.updateCopy(copy.key, () => copy);
    await mount(gm);
    expect(campaign.copies.map((c) => c.key)).toEqual([copy.key]);
    act(() => campaign.hide(copy.key));
    await wait();
    expect(campaign.copies).toEqual([]);
    expect(campaign.hiddenCount).toBe(1);
    expect((await idbCopies.getCopy(copy.key))!.ownerId).toBe("p1"); // never deleted nor reassigned
    act(() => render(null, root));
    await mount(gm);
    expect(campaign.copies).toEqual([]);
    act(() => campaign.restoreHidden());
    await wait();
    expect(campaign.copies.map((c) => c.key)).toEqual([copy.key]);
  });
});
