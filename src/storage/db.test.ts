import "fake-indexeddb/auto";
import { expect, it } from "vitest";

it("atualizar o banco da v1 (Fase 1) para a versão atual preserva os dados existentes", async () => {
  // Simula um navegador que abriu a Fase 1: banco v1 só com "meta".
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.open("fate-roller", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("meta");
    req.onsuccess = () => {
      const tx = req.result.transaction("meta", "readwrite");
      tx.objectStore("meta").put(123, "backgroundHeartbeat");
      tx.oncomplete = () => (req.result.close(), resolve());
    };
    req.onerror = () => reject(req.error);
  });

  const { dbGet, dbAll, HEARTBEAT_KEY } = await import("./db");
  expect(await dbGet("meta", HEARTBEAT_KEY)).toBe(123);
  expect(await dbAll("sheets")).toEqual([]);
});
