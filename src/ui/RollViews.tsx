import { OUTCOME_LABEL, type FateDie } from "../dice/fate";
import type { RollRecord } from "../dice/history";
import type { RoomRoll } from "../sync/roomHistory";
import { formatRating, ladderLabel } from "../sheet/ladder";

const FACE: Record<FateDie, string> = { [-1]: "−", 0: " ", 1: "+" };
const FACE_NAME: Record<FateDie, string> = { [-1]: "menos", 0: "branco", 1: "mais" };

export function Die({ value, big }: { value: FateDie; big?: boolean }) {
  return <span class={`die face${value}${big ? " big" : ""}`} aria-label={`dado ${FACE_NAME[value]}`}>{FACE[value]}</span>;
}

const targetText = (r: RollRecord) =>
  r.target && `${r.target.kind === "opposition" ? "oposição" : "dificuldade"} ${formatRating(r.target.value)}${r.target.kind === "difficulty" ? ` ${ladderLabel(r.target.value)}` : ""}`;

export function ResultCard({ roll }: { roll: RollRecord | null }) {
  return (
    <section class="card" aria-live="polite">
      <h2>Resultado</h2>
      {!roll ? (
        <div class="dice"><span class="die big empty">?</span></div>
      ) : (
        // key restarts the entry animation on every new roll
        <div key={roll.id} class="result">
          <div class="dice rolling"><Die value={roll.die} big /></div>
          <div class="total">
            <span class="total-value">{formatRating(roll.total)}</span>
            <span class="total-label">{ladderLabel(roll.total)}</span>
          </div>
          {roll.outcome && <div class={`outcome ${roll.outcome}`}>{OUTCOME_LABEL[roll.outcome]}</div>}
          <dl class="breakdown">
            <dt>Dado</dt><dd>{formatRating(roll.die)}</dd>
            <dt>{roll.skill.name}</dt><dd>{formatRating(roll.skill.rating)}</dd>
            <dt>Modificador</dt><dd>{formatRating(roll.modifier)}</dd>
            <dt class="sum">Total</dt><dd class="sum">{formatRating(roll.total)}</dd>
            {roll.target && (
              <>
                <dt>{roll.target.kind === "opposition" ? "Oposição" : `Dificuldade (${ladderLabel(roll.target.value)})`}</dt>
                <dd>{formatRating(roll.target.value)}</dd>
              </>
            )}
            {roll.shifts !== undefined && <><dt class="sum">Diferença</dt><dd class="sum">{formatRating(roll.shifts)}</dd></>}
          </dl>
        </div>
      )}
    </section>
  );
}

const time = (at: number) => new Date(at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

interface RoomProps {
  rolls: RoomRoll[];
  selfId: string | null;
  error: string | null;
}

export function RoomHistoryCard({ rolls, selfId, error }: RoomProps) {
  return (
    <section class="card">
      <h2>Rolagens da sala</h2>
      {error && <p class="small error" role="alert">{error}</p>}
      {rolls.length === 0 ? (
        <p class="muted">Nenhuma rolagem na sala ainda.</p>
      ) : (
        <ul class="history room" aria-live="polite">
          {rolls.map((r) => {
            const mine = !!selfId && r.playerId === selfId;
            return (
              <li key={r.id} class={mine ? "mine" : ""}>
                <div class="h-main">
                  <span class="dot" style={r.color ? { background: r.color } : undefined} aria-hidden="true" />
                  <strong>{r.playerName}</strong>
                  {mine && <span class="badge">você</span>}
                  <span class="h-total">{formatRating(r.total)}</span>
                </div>
                <div class="h-sub small muted">
                  <span class="mini-dice"><Die value={r.die} /></span>
                  {r.characterName} · {r.skill.name} {formatRating(r.skill.rating)}
                  {r.modifier ? ` ${formatRating(r.modifier)}` : ""}
                  {r.outcome && <> · <span class={`outcome-text ${r.outcome}`}>{OUTCOME_LABEL[r.outcome]}</span></>}
                  <span class="h-time">{time(r.at)}</span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function HistoryCard({ rolls, onClear, title = "Rolagens" }: { rolls: RollRecord[]; onClear(): void; title?: string }) {
  return (
    <section class="card">
      <h2>{title}</h2>
      {rolls.length === 0 ? (
        <p class="muted">Nenhuma rolagem ainda.</p>
      ) : (
        <>
          <ul class="history">
            {rolls.map((r) => (
              <li key={r.id}>
                <div class="h-main">
                  <strong>{r.characterName}</strong> · {r.skill.name} {formatRating(r.skill.rating)}
                  {r.modifier ? ` ${formatRating(r.modifier)}` : ""}
                  <span class="h-total">{formatRating(r.total)}</span>
                </div>
                <div class="h-sub small muted">
                  <span class="mini-dice"><Die value={r.die} /></span>
                  {r.target ? <> {targetText(r)} · <span class={`outcome-text ${r.outcome}`}>{OUTCOME_LABEL[r.outcome!]}</span></> : " sem alvo"}
                  <span class="h-time">{time(r.at)}</span>
                </div>
              </li>
            ))}
          </ul>
          <button class="ghost small-btn" onClick={onClear}>Limpar histórico</button>
        </>
      )}
      <p class="small muted note">Rolagens feitas neste navegador.</p>
    </section>
  );
}
