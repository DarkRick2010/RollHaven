import { useEffect, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { connect, onSessionChange, type Session } from "./obr";
import { dbGet, HEARTBEAT_KEY } from "./storage/db";
import { CharacterCard } from "./ui/CharacterCard";
import { SheetEditor } from "./ui/SheetEditor";
import { useSheets } from "./ui/useSheets";
import { useRolls } from "./ui/useRolls";
import { RollCard } from "./ui/RollCard";
import { HistoryCard, ResultCard, RoomHistoryCard } from "./ui/RollViews";
import { useRoomRolls } from "./ui/useRoomRolls";

type Status = { kind: "loading" } | { kind: "ready"; session: Session } | { kind: "error"; message: string };

export function App() {
  const [status, setStatus] = useState<Status>({ kind: "loading" });
  const [heartbeat, setHeartbeat] = useState<number | null | undefined>(undefined);
  const sheets = useSheets();
  const rolls = useRolls();
  const room = useRoomRolls(status.kind === "ready" ? status.session : null);

  useEffect(() => {
    let unsubscribe = () => {};
    connect()
      .then((session) => {
        setStatus({ kind: "ready", session });
        unsubscribe = onSessionChange((s) => setStatus({ kind: "ready", session: s }));
        return session.inOwlbear ? dbGet<number>("meta", HEARTBEAT_KEY) : null;
      })
      .then((t) => setHeartbeat(t ?? null))
      .catch((e: unknown) => setStatus({ kind: "error", message: String(e) }));
    return () => unsubscribe();
  }, []);

  if (status.kind === "loading") return <p class="muted center">Conectando…</p>;
  if (status.kind === "error") return <p class="error center">Falha ao conectar ao Owlbear: {status.message}</p>;
  const { session } = status;
  const { active, editing } = sheets;

  if (editing) {
    return <SheetEditor key={editing.sheet.id} initial={editing.sheet} review={editing.review} onCancel={sheets.cancelEdit} onConfirm={sheets.confirm} />;
  }

  return (
    <main>
      <header class="topbar">
        <span class="dot" style={{ background: session.color }} />
        <strong>{session.name}</strong>
        <span class="badge">{session.role === "GM" ? "Mestre" : "Jogador"}</span>
        {!session.inOwlbear && <span class="badge warn">fora do Owlbear</span>}
      </header>

      {sheets.loaded ? (
        <CharacterCard
          sheets={sheets.sheets}
          active={active}
          busy={sheets.busy}
          notice={sheets.notice}
          onSelect={sheets.select}
          onImportPdf={sheets.importPdf}
          onImportJson={sheets.importJson}
          onEdit={() => active && sheets.edit(active)}
          onNew={sheets.newBlank}
          onExport={() => active && sheets.download(active)}
          onCopyJson={() => active && sheets.copy(active)}
          onDelete={() => active && sheets.remove(active)}
        />
      ) : (
        <Card title="Personagem"><p class="muted">Carregando fichas…</p></Card>
      )}

      {/* key: reset the skill choice when the active sheet (or its skills) changes */}
      <RollCard
        key={`${active?.id}:${active?.updatedAt}`}
        sheet={active}
        error={rolls.error}
        onRoll={(input) => {
          const record = rolls.roll(input, active?.name || session.name);
          if (record) void room.publish(record);
        }}
      />
      <ResultCard roll={rolls.last} />
      {room.active ? (
        <>
          <RoomHistoryCard rolls={room.rolls} selfId={room.selfId} error={room.error} />
          <details class="card personal">
            <summary class="small">Minhas rolagens (este navegador)</summary>
            <HistoryCard title="" rolls={rolls.rolls} onClear={rolls.clear} />
          </details>
        </>
      ) : (
        <HistoryCard rolls={rolls.rolls} onClear={rolls.clear} />
      )}

      {session.inOwlbear && (
        <footer class="muted small">
          Página de fundo:{" "}
          {heartbeat === undefined ? "verificando…" : heartbeat === null ? "sem sinal" : `ativa desde ${new Date(heartbeat).toLocaleTimeString()}`}
        </footer>
      )}
    </main>
  );
}

function Card({ title, children }: { title: string; children: ComponentChildren }) {
  return (
    <section class="card">
      <h2>{title}</h2>
      {children}
    </section>
  );
}
