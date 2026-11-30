import { useEffect, useState } from "preact/hooks";
import { OUTCOME_LABEL } from "../dice/fate";
import { ROLL_DURATION_MS, type FxSettings } from "../fx/settings";
import { onAudioBlocked, play } from "../fx/sound";
import { formatRating } from "../sheet/ladder";
import { Die3D } from "../ui/Die3D";
import { accentStyle } from "./color";
import type { RollNotice } from "./notifier";

/** Time the revealed result stays on screen; shorter when more rolls are waiting. */
export const HOLD_MS = { alone: 4000, queued: 1600 };
const LEAVE_MS = 220;

interface Props {
  notice: RollNotice;
  pending: number;
  fx: FxSettings;
  onFinished(): void;
}

/** One roll notification: die animation first, result revealed only when the die stops. */
export function NotifyCard({ notice, pending, fx, onFinished }: Props) {
  const [revealed, setRevealed] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [muted, setMuted] = useState(false);
  useEffect(() => onAudioBlocked(setMuted), []);

  useEffect(() => {
    if (!revealed) return;
    // The engine plays each category only if the player turned it on (dice / results).
    if (!fx.animations) play({ id: notice.id, kind: "settle" }); // no animation: one touch, then the result
    // Softer result while more rolls are waiting: a busy table never gets loud.
    play({ id: notice.id, kind: "reveal", outcome: notice.outcome, quiet: pending > 0 });
    const hold = setTimeout(() => setLeaving(true), pending > 0 ? HOLD_MS.queued : HOLD_MS.alone);
    return () => clearTimeout(hold);
  }, [revealed]);

  useEffect(() => {
    if (!leaving) return;
    const t = setTimeout(onFinished, LEAVE_MS);
    return () => clearTimeout(t);
  }, [leaving]);

  const r = notice;
  return (
    <div class={`toast${leaving ? " leaving" : ""}${revealed ? ` revealed ${r.outcome ?? "none"}` : ""}`}
      style={accentStyle(r.color)} role="status" aria-live="polite"
      onClick={() => revealed && setLeaving(true)} title={revealed ? "Clique para dispensar" : undefined}>
      <div class="toast-die">
        <Die3D value={r.die} id={r.id} size={64} duration={ROLL_DURATION_MS[fx.speed]} animate={fx.animations} throw="toward"
          onStart={() => play({ id: r.id, kind: "launch" })}
          onImpact={(i, last) => play(last ? { id: r.id, kind: "settle" } : { id: r.id, kind: "impact", index: i })}
          onDone={() => setRevealed(true)} />
      </div>
      <div class="toast-body">
        <div class="toast-who">
          <strong>{r.characterName}</strong>
          {r.playerName && r.playerName !== r.characterName && <span class="toast-player">{r.playerName}</span>}
        </div>
        <div class="toast-test">
          {r.skill.name} <b>{formatRating(r.skill.rating)}</b>
          {r.modifier ? <> · mod <b>{formatRating(r.modifier)}</b></> : null}
          {r.target ? <> · vs <b>{formatRating(r.target.value)}</b></> : null}
        </div>
        {/* Own line, so a long label ("Sucesso com Estilo") never squeezes names and the test. */}
        <div class="toast-outcome">
          {revealed ? (r.outcome ? <span class={`outcome-text ${r.outcome}`}>{OUTCOME_LABEL[r.outcome]}</span> : <span class="muted">sem alvo</span>) : <span class="muted">rolando…</span>}
        </div>
      </div>
      <div class="toast-result" aria-hidden={!revealed}>
        {revealed ? <span class="toast-total">{formatRating(r.total)}</span> : <span class="toast-wait" aria-label="Rolando">…</span>}
      </div>
      {muted && (fx.diceSound || fx.resultSound) && (
        <span class="toast-muted">clique para ativar o som</span>
      )}
      {pending > 0 && <span class="toast-more" aria-label={`${pending} rolagens na fila`}>+{pending}</span>}
    </div>
  );
}
