// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { render } from "preact";
import { act } from "preact/test-utils";
import { expect, it } from "vitest";
import type { Session } from "../obr";
import { categoryOf, isPlaced } from "../share/campaign";
import { idbCopies, newCopy } from "../share/copies";
import { useCampaign, type CampaignApi } from "./useCampaign";

let api: CampaignApi;
function Probe({ session }: { session: Session }) {
  api = useCampaign(session);
  return null;
}
const root = document.createElement("div");
const wait = (ms = 20) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const gm: Session = { id: "gm", roomId: "r1", name: "Mestre", role: "GM", color: "#fff", inOwlbear: true };

it("categoria de ficha compartilhada persiste ao recarregar o painel (mesmo mecanismo dos NPCs)", async () => {
  const copy = { ...newCopy("r1", "p1", "Ana", "s1", 0) };
  copy.sheet = { ...copy.sheet, name: "Ailin Ravel" };
  await idbCopies.updateCopy(copy.key, () => copy);

  act(() => render(<Probe session={gm} />, root));
  await wait();
  expect(api.copies.map((c) => c.key)).toEqual([copy.key]);
  act(() => api.addCategory("Antagonistas", null));
  await wait();
  const ant = api.campaign.categories.find((c) => c.name === "Antagonistas")!.id;
  act(() => api.place(copy.key, ant));
  act(() => api.place("npc-1", ant));
  act(() => api.place("own-pc", ant)); // a GM's own sheet placed by hand
  await wait();

  act(() => render(null, root)); // close the panel
  act(() => render(<Probe session={gm} />, root)); // reopen: read from IndexedDB
  await wait();
  expect(categoryOf(api.campaign, copy.key, "pc")).toBe(ant);
  expect(categoryOf(api.campaign, "npc-1", "npc")).toBe(ant);
  expect(isPlaced(api.campaign, "own-pc")).toBe(true);
  act(() => api.unplace("own-pc"));
  await wait();
  expect(isPlaced(api.campaign, "own-pc")).toBe(false); // back to "Minhas fichas"
  expect((await idbCopies.getCopy(copy.key))!.ownerId).toBe("p1"); // moving never touches the sheet
  act(() => render(null, root));
});
