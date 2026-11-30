// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, expect, it } from "vitest";
import { emptySheet } from "../sheet/model";
import { getSheet, saveSheet, setActiveSheetId } from "../sheet/store";
import { useSheets } from "./useSheets";

let api: ReturnType<typeof useSheets>;
function Probe() {
  api = useSheets();
  return null;
}

const root = document.createElement("div");
afterEach(() => act(() => render(null, root)));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

it("duas edições seguidas, antes de renderizar, são aplicadas e gravadas (regressão)", async () => {
  const s = await saveSheet({ ...emptySheet(), name: "Ana" });
  await setActiveSheetId(s.id);
  act(() => render(<Probe />, root));
  for (let i = 0; i < 50 && !api.active; i++) await act(async () => { await wait(10); });
  expect(api.active?.id).toBe(s.id);

  act(() => {
    api.update((x) => ({ ...x, fatePoints: x.fatePoints + 1 }));
    api.update((x) => ({ ...x, fatePoints: x.fatePoints + 1 })); // must see the first edit
  });
  expect(api.active!.fatePoints).toBe(2);

  await act(async () => { await wait(1000); }); // autosave delay + write
  expect((await getSheet(s.id))!.fatePoints).toBe(2);
  expect(api.saveStatus).toBe("saved");
});

it("compartilhar como ficha separada: ID novo, original intacta, as duas evoluem separadas (M4)", async () => {
  const s = await saveSheet({ ...emptySheet(), name: "Ailin", fatePoints: 3, roomId: "r1", shareWithGm: true });
  await setActiveSheetId(s.id);
  act(() => render(<Probe />, root));
  for (let i = 0; i < 50 && api.active?.id !== s.id; i++) await act(async () => { await wait(10); });
  const before = await getSheet(s.id);
  await act(async () => { await api.shareSeparately(api.active!); });
  for (let i = 0; i < 50 && api.active?.id === s.id; i++) await act(async () => { await wait(10); });
  const dup = api.active!;
  expect(dup.id).not.toBe(s.id);
  expect(dup.name).toBe("Ailin (cópia)");
  expect(dup.shareWithGm).toBe(true);
  expect(dup.fatePoints).toBe(3);
  expect(await getSheet(s.id)).toEqual(before); // original untouched
  act(() => api.update((x) => ({ ...x, fatePoints: 9 })));
  await act(async () => { await wait(1000); });
  expect((await getSheet(dup.id))!.fatePoints).toBe(9);
  expect((await getSheet(s.id))!.fatePoints).toBe(3);
});
