// Account separation and device trust, as the user sees them (docs/PLANO.md seções 25 e 28).
import { useEffect, useState } from "preact/hooks";
import type { Session } from "../obr";
import { onBridge, postBridge } from "../share/bridge";
import { roomIdentity, shortFingerprint } from "../share/crypto";
import { decide, idbPins, isOldDevice, TrustLimitError, type Decision, type PinRecord } from "../share/pins";
import type { PeerStatus } from "../share/sheetSync";
import { claimLegacy, declineLegacy, importSheetsFrom, otherIdentities, type LegacySummary, type OtherIdentity } from "../storage/account";
import { dbGet } from "../storage/db";
import type { ConfirmRequest } from "./ConfirmDialog";

/** First open after the separation: whose are the sheets kept in this browser before it? */
export function MigrationPrompt({ session, legacy, onDone }: { session: Session; legacy: LegacySummary; onDone(): void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const names = legacy.sheets.map((s) => s.name || "(sem nome)");
  const act = (fn: () => Promise<unknown>) => async () => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      postBridge({ type: "account-ready" });
      onDone();
    } catch (e) {
      setError(`Nada foi perdido: os dados antigos continuam intactos. Tente de novo. (${String(e)})`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="editor">
      <div class="card">
        <h2>Dados salvos neste navegador</h2>
        <p>
          O RollHaven agora separa os dados por conta do Owlbear. Este navegador tem dados de antes dessa separação
          {legacy.sheets.length ? <> — {legacy.sheets.length} ficha(s): <strong>{names.slice(0, 6).join(", ")}{names.length > 6 ? "…" : ""}</strong></> : null}.
        </p>
        <p>Eles são seus, <strong>{session.name}</strong>?</p>
        <p class="muted small">
          Nada é apagado em nenhum caso. "Sim" copia tudo para esta conta. "Não" começa vazio; os dados antigos ficam
          guardados e outra conta deste navegador poderá usá-los.
        </p>
        {error && <p class="notice error" role="alert">{error}</p>}
        <div class="actions">
          <button class="btn" disabled={busy} onClick={act(declineLegacy)}>Não, começar sem eles</button>
          <button class="primary" disabled={busy} onClick={act(claimLegacy)}>{busy ? "Copiando…" : "Sim, usar com esta conta"}</button>
        </div>
      </div>
    </div>
  );
}

/** Safety net: sheets kept by another identity of this browser (other account, data from before). */
export function OtherIdentities({ ask, onClose, onImported }: {
  ask(req: ConfirmRequest): Promise<boolean>; onClose(): void; onImported(n: number): void;
}) {
  const [list, setList] = useState<OtherIdentity[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => void otherIdentities().then(setList, (e) => setError(String(e))), []);
  const take = async (o: OtherIdentity) => {
    const ok = await ask({
      title: `Copiar ${o.sheets.length} ficha(s) para esta conta?`,
      detail: "São fichas guardadas neste navegador por outra identidade do Owlbear. Copie só se forem suas. Nada é apagado de lá; fichas que já existem aqui não são substituídas.",
      confirmLabel: "Copiar",
    });
    if (!ok) return;
    try {
      onImported(await importSheetsFrom(o.dbName, o.sheets.map((s) => s.id)));
    } catch (e) {
      setError(String(e));
    }
  };
  return (
    <div class="editor">
      <div class="card">
        <div class="topbar"><strong class="grow">Fichas de outra identidade neste navegador</strong><button class="btn" onClick={onClose}>Fechar</button></div>
        <p class="muted small">
          O mesmo navegador guarda separado os dados de cada conta do Owlbear. Se você entrou com outra conta (ou sem conta)
          e suas fichas ficaram lá, copie-as aqui.
        </p>
        {error && <p class="notice error" role="alert">{error}</p>}
        {list === null ? <p class="muted">Procurando…</p> : list.length === 0 ? <p class="muted">Nenhuma outra ficha neste navegador.</p> : (
          <ul class="pick-list">
            {list.map((o) => (
              <li key={o.dbName} class="pick-row">
                <span class="pick-item">
                  <span class="pick-name">{o.legacy ? "Dados de antes da separação" : "Outra conta"}: {o.sheets.map((s) => s.name || "(sem nome)").join(", ")}</span>
                </span>
                <button class="btn" onClick={() => void take(o)}>Copiar</button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

const when = (t: number | null) => (t ? new Date(t).toLocaleString() : "—");

/** What each decision means, shown before the user confirms it. */
function decisionText(d: Decision, p: PinRecord, fp: string): ConfirmRequest {
  const fpText = shortFingerprint(fp);
  const others = p.keys.filter((k) => k.status === "trusted").length;
  switch (d) {
    case "add":
      return {
        title: `Confiar em mais um dispositivo de ${p.name}?`,
        detail: `Confira com ${p.name} por outro meio (voz, mensagem) que a impressão digital desse dispositivo é ${fpText}. Os dispositivos que você já confia continuam valendo. Se ninguém abriu a sala em outro dispositivo, NÃO confirme.`,
        confirmLabel: "Adicionar dispositivo",
      };
    case "replace":
      return {
        title: `Substituir os dispositivos de ${p.name} por este?`,
        detail: `Confira a impressão digital ${fpText} com ${p.name}. ${others} dispositivo(s) confiável(is) de ${p.name} passam a ficar revogados neste navegador.`,
        confirmLabel: "Substituir",
      };
    case "reject":
      return {
        title: `Recusar este dispositivo de ${p.name}?`,
        detail: `A chave ${fpText} fica revogada: nada é enviado a ela nem aceito dela, nem quando reconectar. Você pode restaurá-la depois, se for o caso.`,
        confirmLabel: "Recusar",
      };
    case "revoke":
      return {
        title: `Revogar este dispositivo de ${p.name}?`,
        detail: `A revogação vale só neste navegador: a partir de agora nada é enviado à chave ${fpText} nem aceito dela. Não apaga o que esse dispositivo já recebeu, e cada participante decide por conta própria.`,
        confirmLabel: "Revogar",
      };
    case "restore":
      return {
        title: `Voltar a confiar neste dispositivo de ${p.name}?`,
        detail: `Confira com ${p.name} por outro meio que a impressão digital é ${fpText}. Reconectar nunca restaura um dispositivo sozinho: só esta ação.`,
        confirmLabel: "Restaurar",
      };
  }
}

/** Runs one explicit decision (after confirmation) and wakes the sync engine. */
function useDecide(room: string | null, ask: (r: ConfirmRequest) => Promise<boolean>, done: () => void) {
  const [error, setError] = useState<string | null>(null);
  const run = async (p: PinRecord, fp: string, d: Decision) => {
    if (!room || !(await ask(decisionText(d, p, fp)))) return;
    setError(null);
    try {
      await decide(idbPins, room, p.playerId, fp, d, Date.now());
      postBridge({ type: "trust-changed" });
    } catch (e) {
      setError(e instanceof TrustLimitError ? e.message : `Não foi possível salvar a decisão: ${String(e)}`);
    }
    done();
  };
  return { run, error };
}

function useRoomPins(session: Session) {
  const room = session.roomId;
  const [pins, setPins] = useState<PinRecord[]>([]);
  const [peers, setPeers] = useState<PeerStatus>({ outdated: [], blocked: [] });
  const [mine, setMine] = useState<string | null>(null);
  const load = () => {
    if (!room) return;
    void idbPins.list(room).then((l) => setPins(l.sort((a, b) => a.name.localeCompare(b.name, "pt-BR"))));
    void dbGet<PeerStatus>("meta", `peers/${room}`).then((s) => s && setPeers(s));
  };
  useEffect(() => {
    if (!room || !session.inOwlbear) return;
    load();
    void roomIdentity(room).then((i) => setMine(i.fingerprint));
    return onBridge((m) => m.type === "updated" && m.what === "peers" && load());
  }, [room]);
  return { room, pins, peers, mine, load };
}

/** New devices waiting for a decision, and participants on an old version (above the sheet). */
export function TrustBanners({ session, ask, onManage }: { session: Session; ask(req: ConfirmRequest): Promise<boolean>; onManage(): void }) {
  const { room, pins, peers, load } = useRoomPins(session);
  const { run, error } = useDecide(room, ask, load);
  const waiting = pins.filter((p) => p.pending.length);
  if (!room || (!waiting.length && !peers.outdated.length && !error)) return null;
  return (
    <>
      {error && <p class="notice error" role="alert">{error}</p>}
      {waiting.map((p) => p.pending.map((k) => (
        <div key={`${p.key}/${k.fingerprint}`} class="banner conflict-box" role="alert">
          <p>
            <strong>{p.name} apareceu com um dispositivo novo nesta sala.</strong> Nada é enviado a ele nem aceito dele até você decidir.
            <br />Impressão digital: <code>{shortFingerprint(k.fingerprint)}</code>
            <br /><span class="muted small">Visto pela primeira vez: {when(k.firstSeen)} · {p.keys.filter((x) => x.status === "trusted").length} dispositivo(s) já confiável(is)</span>
          </p>
          <div class="banner-actions">
            <button class="btn" onClick={() => void run(p, k.fingerprint, "add")}>Adicionar</button>
            <button class="btn" onClick={() => void run(p, k.fingerprint, "replace")}>Substituir</button>
            <button class="btn" onClick={() => void run(p, k.fingerprint, "reject")}>Recusar</button>
            <button class="btn ghost" onClick={onManage}>Ver dispositivos</button>
          </div>
        </div>
      )))}
      {peers.outdated.length > 0 && (
        <p class="notice error" role="alert">
          {peers.outdated.map((x) => x.name).join(", ")} {peers.outdated.length > 1 ? "usam" : "usa"} uma versão antiga do RollHaven e não troca(m) fichas
          com você. Peça para atualizar a extensão (recarregar a sala).
        </p>
      )}
    </>
  );
}

/** Full management of the devices this browser trusts in this room. */
export function DevicesPanel({ session, ask, onClose }: { session: Session; ask(req: ConfirmRequest): Promise<boolean>; onClose(): void }) {
  const { room, pins, mine, load } = useRoomPins(session);
  const { run, error } = useDecide(room, ask, load);
  const now = Date.now();
  return (
    <div class="editor">
      <div class="card">
        <div class="topbar"><strong class="grow">Dispositivos confiáveis desta sala</strong><button class="btn" onClick={onClose}>Fechar</button></div>
        <p class="muted small">
          Cada dispositivo de um participante tem a sua chave. Fichas só são trocadas com chaves <strong>confiáveis</strong>.
          A revogação vale <strong>só neste navegador</strong>: não apaga o que o dispositivo já recebeu, e cada participante decide por conta própria.
          {mine && <> Sua impressão digital nesta sala: <code>{shortFingerprint(mine)}</code>.</>}
        </p>
        {error && <p class="notice error" role="alert">{error}</p>}
        {!pins.length && <p class="muted">Nenhum participante com chave vista nesta sala ainda.</p>}
        {pins.map((p) => (
          <section key={p.key} class="device-group">
            <h3 class="device-owner">{p.name}</h3>
            <ul class="device-list">
              {p.keys.map((k) => (
                <li key={k.fingerprint} class={`device ${k.status}`}>
                  <div class="device-main">
                    <code title={k.fingerprint}>{shortFingerprint(k.fingerprint)}</code>
                    <span class={`pick-tag${k.status === "revoked" ? " warn" : ""}`}>{k.status === "trusted" ? "confiável" : "revogado"}</span>
                    {isOldDevice(k, now) && <span class="pick-tag" title="Não aparece há mais de 90 dias">antigo</span>}
                  </div>
                  <div class="device-meta muted small">
                    Primeiro contato: {when(k.firstSeen)} · Último contato: {when(k.lastSeen)}
                    {k.status === "trusted" ? <> · {k.confirmedAt ? `Confirmado: ${when(k.confirmedAt)}` : "Confiável desde o primeiro contato"}</> : <> · Revogado: {when(k.revokedAt)}</>}
                  </div>
                  <div class="device-actions">
                    {k.status === "trusted"
                      ? <button class="btn" onClick={() => void run(p, k.fingerprint, "revoke")}>Revogar</button>
                      : <button class="btn" onClick={() => void run(p, k.fingerprint, "restore")}>Restaurar</button>}
                  </div>
                </li>
              ))}
              {p.pending.map((k) => (
                <li key={k.fingerprint} class="device pending">
                  <div class="device-main">
                    <code title={k.fingerprint}>{shortFingerprint(k.fingerprint)}</code>
                    <span class="pick-tag warn">pendente</span>
                  </div>
                  <div class="device-meta muted small">Primeiro contato: {when(k.firstSeen)} · Último contato: {when(k.lastSeen)}</div>
                  <div class="device-actions">
                    <button class="btn" onClick={() => void run(p, k.fingerprint, "add")}>Adicionar</button>
                    <button class="btn" onClick={() => void run(p, k.fingerprint, "replace")}>Substituir</button>
                    <button class="btn" onClick={() => void run(p, k.fingerprint, "reject")}>Recusar</button>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
