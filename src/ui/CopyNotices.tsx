// Multi-device notices (docs/PLANO.md seção 31). GM: what happened to the device a copy came from and
// what can be done; copies withdrawn with unsent changes. Player: a sheet the GM receives from another
// device. Plain text in the existing notice/banner styles; nothing here promises to recover data.
import { useEffect, useState } from "preact/hooks";
import type { Sheet } from "../sheet/model";
import type { SharedCopy } from "../share/copies";
import { hasPending } from "../share/copies";
import { shortFingerprint } from "../share/crypto";
import { onBridge } from "../share/bridge";
import { EXPIRY_WARN_MS, fieldLabels, getRefused, REFUSED_NOTICE_MS, type Dropped, type Refused } from "../share/notices";
import { COPY_TTL_MS, type Origins } from "../share/sheetSync";
import type { ConfirmRequest } from "./ConfirmDialog";

const DAY = 24 * 3600_000;
type Ask = (r: ConfirmRequest) => Promise<boolean>;

/** GM: state of the open copy's origin, collisions, expiry, and the actions that apply. */
export function CopyStatus({ copy, origin, ask, onRetry, onDiscard, onDevices }: {
  copy: SharedCopy;
  origin: Origins[string] | undefined;
  ask: Ask;
  onRetry(): void;
  onDiscard(): void;
  onDevices(): void;
}) {
  const who = copy.ownerName;
  const pending = hasPending(copy);
  const state = origin?.state ?? "online";
  const discard = async () => {
    const ok = await ask({
      title: "Descartar as suas alterações nesta ficha?",
      // An edit already sent may have been applied by the owner: never promise it was not.
      detail: copy.inflight
        ? `As suas alterações pendentes serão apagadas deste navegador e não serão mais reenviadas. Uma delas já foi enviada a ${who} e pode ter sido aplicada; isso não pode ser desfeito daqui.`
        : `As alterações que você fez e que ainda não chegaram a ${who} serão apagadas deste navegador. A ficha do jogador não muda.`,
      confirmLabel: "Descartar",
    });
    if (ok) onDiscard();
  };
  const discardBtn = pending && <button class="btn" onClick={() => void discard()}>Descartar as minhas alterações</button>;
  const idle = now() - copy.receivedAt;
  const notes = [];

  if (copy.collision && now() - copy.collision.at < REFUSED_NOTICE_MS) {
    notes.push(
      <div key="collision" class="banner conflict-box" role="alert">
        <p>
          <strong>A mesma ficha está chegando de outro dispositivo de {who}</strong> (<code>{shortFingerprint(copy.collision.fp)}</code>).
          Esta cópia continua sendo a do dispositivo de origem (<code>{shortFingerprint(copy.sourceFp ?? "")}</code>) e nada foi substituído.
          Para trocar a origem, revogue o dispositivo antigo em Dispositivos confiáveis; para ter as duas versões, {who} pode usar
          "Compartilhar como ficha separada" no outro dispositivo.
        </p>
        <div class="banner-actions"><button class="btn" onClick={onDevices}>Ver dispositivos</button></div>
      </div>,
    );
  }

  const text: Record<typeof state, string | null> = {
    online: null,
    offline: pending
      ? `O dispositivo de origem desta ficha está fora da sala. Suas alterações ficam guardadas aqui e são entregues quando ele voltar.`
      : null,
    unanswered: `O dispositivo de origem de ${who} está na sala, mas não responde há algum tempo. Isto é só uma suposição: ele pode ter revogado este dispositivo, estar desatualizado ou com problemas de conexão.${pending ? " Suas alterações continuam guardadas aqui." : ""}`,
    revoked: `Você revogou o dispositivo de origem desta ficha. Ela não é mais atualizada${pending ? " e suas alterações não serão entregues" : ""} enquanto você não restaurar esse dispositivo, ou até ${who} compartilhar a ficha de outro dispositivo confiável.`,
    replaced: `O dispositivo de origem desta ficha foi substituído. Quando ${who} compartilhar a ficha do dispositivo novo, ele passa a ser a origem${pending ? " e suas alterações seguem para lá" : ""}.`,
    pending: `O dispositivo de origem desta ficha aguarda a sua decisão em Dispositivos confiáveis.`,
    unknown: `Esta cópia é de antes do suporte a vários dispositivos: a origem é confirmada no próximo envio completo de ${who}.${pending ? " Suas alterações esperam até lá." : ""}`,
  };
  const msg = text[state];
  if (msg) {
    const severe = state === "revoked" || state === "replaced" || state === "unanswered";
    notes.push(
      <div key="origin" class={severe ? "banner conflict-box" : "notice"} role={severe ? "alert" : "status"}>
        <p>{msg}</p>
        {(severe || state === "pending") && (
          <div class="banner-actions">
            {state === "unanswered" && copy.inflight && <button class="btn" onClick={onRetry}>Tentar de novo agora</button>}
            {state !== "unanswered" && <button class="btn" onClick={onDevices}>Ver dispositivos</button>}
            {discardBtn}
          </div>
        )}
      </div>,
    );
  }
  if (origin?.ownerOlder) {
    notes.push(<p key="older" class="notice" role="status">{who} tem uma versão mais antiga desta ficha (talvez restaurada de um backup). Nada foi substituído.</p>);
  }
  if (idle > EXPIRY_WARN_MS) {
    const days = Math.floor(idle / DAY);
    notes.push(
      <div key="expiry" class="notice" role="status">
        <p>
          Sem contato com {who} há {days} dias.{" "}
          {pending
            ? "Como há alterações suas que não foram entregues, esta cópia é mantida até você decidir descartá-las."
            : `Esta cópia será removida deste navegador em ${Math.max(0, Math.ceil((COPY_TTL_MS - idle) / DAY))} dias se não houver novo contato.`}
        </p>
        {pending && state !== "revoked" && state !== "replaced" && state !== "unanswered" && <div class="banner-actions">{discardBtn}</div>}
      </div>,
    );
  }
  if (!notes.length) {
    notes.push(
      <p key="ok" class="notice ok" role="status">
        Ficha de <strong>{who}</strong>. Suas alterações vão cifradas para o jogador
        {Object.keys(copy.fields).length ? " — aguardando confirmação (entregues quando o jogador estiver na sala)." : "."}
      </p>,
    );
  }
  return <>{notes}</>;
}

/** Short tag for the picker: only states that need the GM's attention. */
export function originTag(copy: SharedCopy, origin: Origins[string] | undefined): string | null {
  if (copy.collision && now() - copy.collision.at < REFUSED_NOTICE_MS) return "2 origens";
  switch (origin?.state) {
    case "revoked": return "origem revogada";
    case "replaced": return "origem substituída";
    case "unanswered": return "sem resposta";
    case "pending": return "origem pendente";
    default: return hasPending(copy) && now() - copy.receivedAt > COPY_TTL_MS ? "sem contato" : null;
  }
}

/** GM: copies withdrawn by their owners while the GM still had unsent changes (names of fields only). */
export function DroppedNotices({ dropped, onDismiss }: { dropped: Dropped[]; onDismiss(): void }) {
  if (!dropped.length) return null;
  return (
    <div class="notice" role="status">
      {dropped.map((d, i) => (
        <p key={i}>
          {d.ownerName} parou de compartilhar "{d.sheetName || "(sem nome)"}". Suas alterações que ainda não tinham sido entregues
          ({fieldLabels(d.fields)}) não puderam ser enviadas e saíram junto com a cópia.
        </p>
      ))}
      <div class="banner-actions"><button class="btn" onClick={onDismiss}>Entendi</button></div>
    </div>
  );
}

/** Player: "refused" notices of this room (fresh ones only), kept up to date from the engine. */
export function useRefused(room: string | null): Refused {
  const [refused, setRefused] = useState<Refused>({});
  useEffect(() => {
    if (!room) return;
    const load = () => void getRefused(room).then(setRefused, () => {});
    load();
    return onBridge((m) => m.type === "updated" && m.what === "notices" && load());
  }, [room]);
  return refused;
}

/** Player: the GM receives this sheet from another device of mine; offer the safe way out. */
export function RefusedNotice({ sheet, notice, ask, onSeparate }: { sheet: Sheet; notice: Refused[string] | undefined; ask: Ask; onSeparate(): void }) {
  if (!notice || now() - notice.at > REFUSED_NOTICE_MS) return null;
  const separate = async () => {
    const ok = await ask({
      title: "Compartilhar esta versão como uma ficha separada?",
      detail: `Cria uma cópia desta ficha com outro identificador, compartilhada com o mestre como uma ficha nova. "${sheet.name}" continua igual, neste e no outro dispositivo, e as duas passam a evoluir separadamente.`,
      confirmLabel: "Criar ficha separada",
    });
    if (ok) onSeparate();
  };
  return (
    <div class="banner conflict-box" role="alert">
      <p>
        <strong>O mestre já recebe esta ficha de outro dispositivo seu</strong> (<code>{shortFingerprint(notice.holderFp)}</code>).
        O que você muda aqui não chega a ele. Para que ele receba esta versão, crie uma ficha separada, ou peça ao mestre que revogue
        o dispositivo antigo em Dispositivos confiáveis.
      </p>
      <div class="banner-actions"><button class="btn" onClick={() => void separate()}>Compartilhar como ficha separada</button></div>
    </div>
  );
}

const now = () => Date.now();
