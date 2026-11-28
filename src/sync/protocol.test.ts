import { describe, expect, it } from "vitest";
import { resolveRoll, type FateDie } from "../dice/fate";
import {
  encodeRollMessage, InvalidRollError, MAX_MESSAGE_CHARS, parseRollMessage, parseSharedRoll, parseSnapshot,
  RateLimiter, SNAPSHOT_SIZE, toSharedRoll, type SharedRoll,
} from "./protocol";

const NOW = Date.UTC(2026, 10, 28, 12);

function local(die: FateDie = 1, id = "11111111-2222-3333-4444-555555555555") {
  return {
    ...resolveRoll({ skill: { name: "Lutar", rating: 3 }, modifier: 1, target: { kind: "difficulty", value: 2 } }, die),
    id, at: NOW - 1000, characterName: "Ailin",
  };
}
const shared = (die: FateDie = 1, id?: string) => toSharedRoll(local(die, id), { id: "user-a", name: "Mestre" });
const message = (patch: Partial<SharedRoll> = {}) => encodeRollMessage({ ...shared(), ...patch });

describe("serialização", () => {
  it("ida e volta por JSON preserva a rolagem", () => {
    const msg = message();
    const back = parseRollMessage(JSON.parse(JSON.stringify(msg)), NOW);
    expect(back).toEqual(msg.roll);
    expect(back).toMatchObject({ die: 1, total: 5, shifts: 3, outcome: "style", playerName: "Mestre", characterName: "Ailin" });
  });

  it("só transmite os campos da rolagem, nada da ficha", () => {
    const withSheet = { ...local(), aspects: ["segredo"], description: "privado", stunts: "x", pdf: "bytes" };
    const s = toSharedRoll(withSheet, { id: "u", name: "P" });
    expect(Object.keys(s).sort()).toEqual(
      ["at", "characterName", "die", "id", "modifier", "outcome", "playerId", "playerName", "shifts", "skill", "target", "total"].sort(),
    );
    expect(JSON.stringify(s)).not.toMatch(/segredo|privado|bytes/);
  });

  it("rolagem sem alvo vira target/shifts/outcome nulos", () => {
    const r = resolveRoll({ skill: { name: "Vigor", rating: 1 }, modifier: 0 }, 0);
    const s = toSharedRoll({ ...r, id: "abcdefgh-1", at: NOW, characterName: "A" }, { id: null, name: "P" });
    expect(s).toMatchObject({ target: null, shifts: null, outcome: null, playerId: null });
    expect(parseRollMessage(encodeRollMessage(s), NOW)).toEqual(s);
  });

  it("uma rolagem real fica bem abaixo do limite de tamanho", () => {
    expect(JSON.stringify(message()).length).toBeLessThan(MAX_MESSAGE_CHARS / 2);
  });
});

describe("mensagens inválidas são recusadas", () => {
  const bad: [string, unknown][] = [
    ["nulo", null],
    ["texto", "oi"],
    ["lista", [message()]],
    ["versão desconhecida", { ...message(), v: 2 }],
    ["tipo desconhecido", { ...message(), type: "chat" }],
    ["sem rolagem", { v: 1, type: "roll" }],
    ["dado +2", message({ die: 2 as FateDie })],
    ["dado como texto", message({ die: "1" as unknown as FateDie })],
    ["total adulterado", message({ total: 99 })],
    ["diferença adulterada", message({ shifts: 0 })],
    ["classificação adulterada", message({ outcome: "fail" })],
    ["classificação sem alvo", message({ target: null, shifts: null, outcome: "style" })],
    ["perícia fora da faixa", message({ skill: { name: "Lutar", rating: 999 } })],
    ["modificador fracionado", message({ modifier: 0.5 })],
    ["alvo com tipo estranho", message({ target: { kind: "boss" as "difficulty", value: 2 } })],
    ["id curto", message({ id: "abc" })],
    ["id com caracteres perigosos", message({ id: "<script>alert(1)</script>" })],
    ["data no futuro", message({ at: NOW + 60 * 60_000 })],
    ["data NaN", message({ at: Number.NaN })],
    ["nome vazio", message({ playerName: "" })],
    ["nome gigante", message({ characterName: "x".repeat(81) })],
    ["perícia sem nome", message({ skill: { name: "", rating: 3 } })],
    ["mensagem grande demais", { ...message(), padding: "x".repeat(MAX_MESSAGE_CHARS) }],
  ];
  it.each(bad)("%s", (_, raw) => expect(() => parseRollMessage(raw, NOW)).toThrow(InvalidRollError));

  it("valor que não serializa em JSON", () => {
    expect(() => parseRollMessage({ v: 1, type: "roll", roll: { big: 10n } }, NOW)).toThrow(InvalidRollError);
  });

  it("o receptor não rola de novo: o dado recebido é o que vale", () => {
    for (const die of [-1, 0, 1] as const) expect(parseRollMessage(encodeRollMessage(shared(die)), NOW).die).toBe(die);
  });
});

describe("snapshot nos metadados do jogador", () => {
  it("aproveita as entradas válidas e descarta as inválidas", () => {
    const good = [shared(1, "aaaaaaaa-1"), shared(0, "aaaaaaaa-2")];
    const parsed = parseSnapshot([good[0], { total: "hack" }, null, good[1]], NOW);
    expect(parsed.map((r) => r.id)).toEqual(["aaaaaaaa-1", "aaaaaaaa-2"]);
  });

  it(`lê no máximo ${SNAPSHOT_SIZE} entradas e ignora o que não é lista`, () => {
    const many = Array.from({ length: 50 }, (_, i) => shared(0, `bbbbbbbb-${i}`));
    expect(parseSnapshot(many, NOW)).toHaveLength(SNAPSHOT_SIZE);
    expect(parseSnapshot({ not: "array" }, NOW)).toEqual([]);
    expect(parseSnapshot(undefined, NOW)).toEqual([]);
  });

  it("parseSharedRoll valida uma rolagem solta", () => {
    expect(parseSharedRoll(shared(), NOW).total).toBe(5);
    expect(() => parseSharedRoll({ ...shared(), die: -2 }, NOW)).toThrow(InvalidRollError);
  });
});

describe("limite de frequência", () => {
  it("aceita até o máximo na janela e recusa o excesso", () => {
    const rl = new RateLimiter(3, 1000);
    expect([0, 10, 20, 30].map((t) => rl.allow("c1", t))).toEqual([true, true, true, false]);
  });

  it("libera de novo quando a janela passa", () => {
    const rl = new RateLimiter(2, 1000);
    rl.allow("c1", 0);
    rl.allow("c1", 1);
    expect(rl.allow("c1", 500)).toBe(false);
    expect(rl.allow("c1", 1000)).toBe(true);
  });

  it("conta cada remetente separadamente e esquece quem saiu", () => {
    const rl = new RateLimiter(1, 1000);
    expect(rl.allow("a", 0)).toBe(true);
    expect(rl.allow("b", 0)).toBe(true);
    expect(rl.allow("a", 1)).toBe(false);
    rl.forget(["b"]);
    expect(rl.allow("a", 2)).toBe(true); // "a" saiu e voltou: estado zerado
  });

  it("o padrão aceita 1 rolagem por segundo de quem envia, com folga", () => {
    const rl = new RateLimiter();
    for (let s = 0; s < 30; s++) expect(rl.allow("c", s * 1000)).toBe(true);
  });
});
