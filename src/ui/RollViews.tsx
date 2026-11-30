import { useEffect, useState } from "preact/hooks";
import { ROLL_DURATION_MS } from "../fx/settings";
import { play } from "../fx/sound";
import { Die3D } from "./Die3D";
import { useFx } from "./useFx";
import { accentStyle } from "../notify/color";
import { OUTCOME_LABEL, type FateDie } from "../dice/fate";
import type { RollRecord } from "../dice/history";
import type { RoomRoll } from "../sync/roomHistory";
import { formatRating, ladderLabel } from "../sheet/ladder";

// Blank face shown as a faint 0: an empty square read as "no result" in testing.
const FACE: Record<FateDie, string> = { [-1]: "−", 0: "0", 1: "+" };
const FACE_NAME: Record<FateDie, string> = { [-1]: "menos", 0: "branco", 1: "mais" };

export function Die({ value, big }: { value: FateDie; big?: boolean }) {
  return <span class={`die face${value}${big ? " big" : ""}`} aria-label={`dado ${FACE_NAME[value]}`}>{FACE[value]}</span>;
}

const targetName = (t: NonNullable<RollRecord["target"]>) =>
  t.kind === "opposition" ? "Oposição" : `Dificuldade · ${ladderLabel(t.value)}`;

export function ResultCard({ roll, onRevealed, accent }: { roll: RollRecord | null; onRevealed?(id: string): void; accent?: string | null }) {
  return (
    <section class="panel result-panel" aria-live="polite" aria-label="Resultado" style={accentStyle(accent)}>
      {!roll ? (
        <div class="result-empty">
          <span class="die big empty">?</span>
          <p class="muted">O resultado aparece aqui.</p>
        </div>
      ) : (
        // key: each roll mounts its own animation
        <RollResult key={roll.id} roll={roll} onRevealed={onRevealed} />
      )}
    </section>
  );
}

/** Own roll: the 3D die lands on the face of the result already computed by the 1dF engine. */
function RollResult({ roll, onRevealed }: { roll: RollRecord; onRevealed?(id: string): void }) {
  const [fx] = useFx();
  const [revealed, setRevealed] = useState(false);
  useEffect(() => {
    if (!revealed) return;
    onRevealed?.(roll.id);
    if (!fx.animations) play({ id: roll.id, kind: "settle" }); // the engine checks each category
    play({ id: roll.id, kind: "reveal", outcome: roll.outcome ?? null });
  }, [revealed]);

  return (
    <div class={`result${revealed ? " revealed" : ""}`}>
      <div class="result-main">
        <Die3D value={roll.die} id={roll.id} size={58} duration={ROLL_DURATION_MS[fx.speed]} animate={fx.animations}
          throwHeight={110}
          onStart={() => play({ id: roll.id, kind: "launch" })}
          onImpact={(i, last) => play(last ? { id: roll.id, kind: "settle" } : { id: roll.id, kind: "impact", index: i })}
          onDone={() => setRevealed(true)} />
        <div class="result-total">
          <span class="total-value num">{revealed ? formatRating(roll.total) : "…"}</span>
          <span class="total-label">{revealed ? ladderLabel(roll.total) : "rolando"}</span>
        </div>
        {revealed && roll.outcome && <span class={`outcome ${roll.outcome}`}>{OUTCOME_LABEL[roll.outcome]}</span>}
      </div>
      {revealed && (
        <dl class="breakdown">
          <dt>Dado</dt><dd class="num">{formatRating(roll.die)}</dd>
          <dt>{roll.skill.name}</dt><dd class="num">{formatRating(roll.skill.rating)}</dd>
          <dt>Modificador</dt><dd class="num">{formatRating(roll.modifier)}</dd>
          <dt class="sum">Total</dt><dd class="sum num">{formatRating(roll.total)}</dd>
          {roll.target && <><dt>{targetName(roll.target)}</dt><dd class="num">{formatRating(roll.target.value)}</dd></>}
          {roll.shifts !== undefined && <><dt class="sum">Diferença</dt><dd class="sum num">{formatRating(roll.shifts)}</dd></>}
        </dl>
      )}
    </div>
  );
}

const time = (at: number) => new Date(at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

/** One history line, shared by room and personal lists. */
function RollItem({ r, who, color, mine }: { r: RollRecord | RoomRoll; who?: string; color?: string | null; mine?: boolean }) {
  return (
    <li class={mine ? "mine" : ""}>
      <Die value={r.die} />
      <div class="h-text">
        <div class="h-title">
          {who !== undefined && <span class="dot" style={color ? { background: color } : undefined} aria-hidden="true" />}
          {who !== undefined && <strong>{who}</strong>}
          {mine && <span class="you">você</span>}
          <span class={who !== undefined ? "muted" : ""}>{who !== undefined ? r.characterName : <strong>{r.characterName}</strong>}</span>
        </div>
        <div class="h-sub">
          {r.skill.name} {formatRating(r.skill.rating)}{r.modifier ? ` ${formatRating(r.modifier)}` : ""}
          {r.target ? ` · vs ${formatRating(r.target.value)}` : " · sem alvo"}
          <span class="h-time">{time(r.at)}</span>
        </div>
      </div>
      <div class="h-result">
        <span class="num">{formatRating(r.total)}</span>
        {r.outcome && <span class={`outcome-text ${r.outcome}`}>{OUTCOME_LABEL[r.outcome]}</span>}
      </div>
    </li>
  );
}

interface RollsProps {
  /** A roll still animating: kept out of the lists so they don't spoil the result. */
  hiddenId?: string | null;
  /** null outside Owlbear: there is no room, only this browser's history. */
  room: { rolls: RoomRoll[]; selfId: string | null; error: string | null } | null;
  personal: RollRecord[];
  onClearPersonal(): void;
}

export function RollsCard({ room, personal, onClearPersonal, hiddenId }: RollsProps) {
  const [view, setView] = useState<"room" | "personal">(room ? "room" : "personal");
  const showing = room ? view : "personal";
  return (
    <section class="panel rolls-panel">
      <div class="panel-head">
        <h2>Rolagens</h2>
        {room && (
          <div class="segmented small" role="tablist" aria-label="Histórico">
            <button role="tab" aria-selected={showing === "room"} class={showing === "room" ? "on" : ""} onClick={() => setView("room")}>Sala</button>
            <button role="tab" aria-selected={showing === "personal"} class={showing === "personal" ? "on" : ""} onClick={() => setView("personal")}>Minhas</button>
          </div>
        )}
      </div>

      {showing === "room" && room ? (
        <>
          {room.error && <p class="notice error" role="alert">{room.error}</p>}
          {room.rolls.length === 0 ? (
            <p class="empty-text">Nenhuma rolagem na sala ainda.</p>
          ) : (
            <ul class="history room" aria-live="polite">
              {room.rolls.filter((r) => r.id !== hiddenId).map((r) => (
                <RollItem key={r.id} r={r} who={r.playerName} color={r.color} mine={!!room.selfId && r.playerId === room.selfId} />
              ))}
            </ul>
          )}
        </>
      ) : personal.length === 0 ? (
        <p class="empty-text">Nenhuma rolagem neste navegador ainda.</p>
      ) : (
        <>
          <ul class="history">
            {personal.filter((r) => r.id !== hiddenId).map((r) => <RollItem key={r.id} r={r} />)}
          </ul>
          <div class="panel-foot">
            <span class="muted">Guardadas só neste navegador.</span>
            <button class="link-btn" onClick={onClearPersonal}>Limpar histórico</button>
          </div>
        </>
      )}
    </section>
  );
}
