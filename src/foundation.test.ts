// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { dbGet, dbPut } from "./storage/db";
import { connect, LOCAL_SESSION } from "./obr";

const root = resolve(import.meta.dirname, "..");

describe("manifest", () => {
  const m = JSON.parse(readFileSync(resolve(root, "public/manifest.json"), "utf8"));

  it("has the fields Owlbear requires", () => {
    expect(m.manifest_version).toBe(1);
    expect(typeof m.name).toBe("string");
    expect(m.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(m.action.popover).toBe("/");
  });

  it("points only to files that exist", () => {
    for (const p of [m.icon, m.action.icon]) expect(existsSync(resolve(root, "public", p.slice(1)))).toBe(true);
    expect(existsSync(resolve(root, m.background_url.slice(1)))).toBe(true);
  });

  it("matches package.json version", () => {
    expect(m.version).toBe(JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")).version);
  });
});

describe("storage", () => {
  it("round-trips a value and returns undefined for missing keys", async () => {
    await dbPut("meta", "k", { a: 1 });
    expect(await dbGet("meta", "k")).toEqual({ a: 1 });
    expect(await dbGet("meta", "missing")).toBeUndefined();
  });

  it("overwrites existing keys", async () => {
    await dbPut("meta", "k2", 1);
    await dbPut("meta", "k2", 2);
    expect(await dbGet("meta", "k2")).toBe(2);
  });
});

describe("obr", () => {
  it("falls back to a local session outside Owlbear", async () => {
    expect(await connect()).toEqual(LOCAL_SESSION);
  });
});
