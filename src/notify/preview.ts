// DEV ONLY: sample notifications to preview the overlay in a normal browser tab.
// These are fixed sample values for the visuals, not rolls: nothing here is sent or stored.
import { resolveRoll, type FateDie } from "../dice/fate";
import type { RollNotice } from "./notifier";

const sample = (die: FateDie, i: number, who: [string, string, string], skill: [string, number], mod: number): RollNotice => ({
  ...resolveRoll({ skill: { name: skill[0], rating: skill[1] }, modifier: mod, target: { kind: "difficulty", value: 2 } }, die),
  id: `preview-${Date.now()}-${i}`, at: Date.now(), playerId: null,
  characterName: who[0], playerName: who[1], color: who[2],
  target: { kind: "difficulty", value: 2 }, shifts: null, outcome: null,
});

export function previewSource(push: (r: RollNotice) => void): () => void {
  const rolls = [
    sample(1, 1, ["Ailin Duarte", "Jogador", "#8aa4ff"], ["Lutar", 3], 2),
    sample(0, 2, ["Mira", "Ana", "#e3b469"], ["Atletismo", 2], 0),
    sample(-1, 3, ["Velho Tom", "Mestre", "#ef7d7d"], ["Enganar", 1], 0),
  ].map((r) => {
    const full = resolveRoll({ skill: r.skill, modifier: r.modifier, target: r.target ?? undefined }, r.die);
    return { ...r, total: full.total, shifts: full.shifts ?? null, outcome: full.outcome ?? null };
  });
  const timers = rolls.map((r, i) => setTimeout(() => push(r), 400 + i * 350));
  return () => timers.forEach(clearTimeout);
}
