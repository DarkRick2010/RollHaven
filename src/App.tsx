import { useEffect, useState } from "preact/hooks";
import { connect, getExpanded, onSessionChange, setExpanded, type Session } from "./obr";
import { dbGet, HEARTBEAT_KEY } from "./storage/db";
import { pickJson, pickPdf, SheetHeader, SheetPane } from "./ui/CharacterCard";
import { CharacterPicker } from "./ui/CharacterPicker";
import { useConfirm } from "./ui/ConfirmDialog";
import { DevicesPanel, MigrationPrompt, OtherIdentities, TrustBanners } from "./ui/AccountPanels";
import { pendingLegacyChoice, type LegacySummary } from "./storage/account";
import type { SharedCopy } from "./share/copies";
import { useCampaign } from "./ui/useCampaign";
import { CopyStatus, DroppedNotices, RefusedNotice, useRefused } from "./ui/CopyNotices";
import { sharedHere } from "./share/sheetSync";
import { fitsMessage, sheetFitsShare } from "./share/protocol";
import type { Sheet } from "./sheet/model";
import { Icon } from "./ui/icons";
import { anySound, getFx } from "./fx/settings";
import { unlockAudio } from "./fx/sound";
import { SheetEditor } from "./ui/SheetEditor";
import { useSheets } from "./ui/useSheets";
import { useRolls } from "./ui/useRolls";
import { RollCard } from "./ui/RollCard";
import type { Skill } from "./sheet/model";
import { ResultCard, RollsCard } from "./ui/RollViews";
import { useRoomRolls } from "./ui/useRoomRolls";

type Status = { kind: "loading" } | { kind: "ready"; session: Session } | { kind: "error"; message: string };

export function App() {
  const [status, setStatus] = useState<Status>({ kind: "loading" });
  const [heartbeat, setHeartbeat] = useState<number | null | undefined>(undefined);
  const ready = status.kind === "ready" ? status.session : null;
  const sheets = useSheets(ready ?? undefined);
  const campaign = useCampaign(ready);
  const refused = useRefused(ready?.inOwlbear ? ready.roomId : null);
  const rolls = useRolls();
  const room = useRoomRolls(ready);
  const { ask, dialog } = useConfirm();
  // Per-account separation: decision about the pre-separation data, and the safety-net panel.
  const [legacy, setLegacy] = useState<LegacySummary | null>(null);
  const [showOthers, setShowOthers] = useState(false);
  const [showDevices, setShowDevices] = useState(false);
  useEffect(() => {
    if (ready?.inOwlbear) void pendingLegacyChoice().then(setLegacy, () => setLegacy(null));
  }, [ready?.inOwlbear]);

  /** My own sheet (PC or NPC): confirmed, deleted from this browser, its campaign placement cleaned. */
  const deleteSheet = async (sheet: Sheet) => {
    const name = sheet.name || "(sem nome)";
    const ok = await ask({
      title: `Excluir a ficha ${name}?`,
      detail: "Ela é apagada deste navegador e não pode ser recuperada (baixe o JSON antes, se quiser um backup). O histórico de rolagens é mantido.",
      confirmLabel: "Excluir",
    });
    if (!ok) return;
    await sheets.remove(sheet);
    campaign.unplace(sheet.id);
  };

  /** GM: a player's sheet only leaves the GM's organization; the player keeps it. */
  const hideCopy = async (copy: SharedCopy) => {
    const ok = await ask({
      title: `Remover a ficha ${copy.sheet.name || "(sem nome)"} da sua organização?`,
      detail: `A ficha continua sendo de ${copy.ownerName} e não é apagada para o jogador. Você pode mostrá-la de novo em "Campanha desta sala".`,
      confirmLabel: "Remover",
    });
    if (ok) campaign.hide(copy.key);
  };
  const [rollSkill, setRollSkill] = useState<string | null>(null);
  const [expanded, setExpandedState] = useState(getExpanded);
  // Narrow panel: one tab at a time. Expanded (≥640px): both columns, tabs hidden by CSS.
  const [tab, setTab] = useState<"sheet" | "roll">("sheet");
  const [revealedId, setRevealedId] = useState<string | null>(null);

  // Clicking a skill in the sheet: preselect it in the existing roll card and bring it into view.
  const rollFromSheet = (skill: Skill) => {
    setRollSkill(skill.name);
    setTab("roll");
    // setTimeout, not rAF: rAF does not run while the iframe is hidden.
    setTimeout(() => {
      document.getElementById("roll-card")?.scrollIntoView({ block: "nearest" });
      document.getElementById("roll-button")?.focus({ preventScroll: true });
    });
  };

  useEffect(() => {
    let unsubscribe = () => {};
    connect()
      .then((session) => {
        setStatus({ kind: "ready", session });
        unsubscribe = onSessionChange((s) => setStatus({ kind: "ready", session: s }));
        if (session.inOwlbear && getExpanded()) void setExpanded(true);
        return session.inOwlbear ? dbGet<number>("meta", HEARTBEAT_KEY) : null;
      })
      .then((t) => setHeartbeat(t ?? null))
      .catch((e: unknown) => setStatus({ kind: "error", message: String(e) }));
    return () => unsubscribe();
  }, []);

  if (status.kind === "loading") return <p class="muted center">Conectando…</p>;
  if (status.kind === "error") return <p class="error center">Falha ao conectar ao Owlbear: {status.message}</p>;
  const { session } = status;
  const { editing } = sheets;
  // What the sheet pane shows: a player's sheet opened by the GM, or one of my own sheets (PC or NPC).
  const copy = campaign.open;
  const active = campaign.openView ?? sheets.active;
  // Until the die lands, the newest roll stays out of the header and lists (no spoilers).
  const hiddenId = rolls.last && rolls.last.id !== revealedId ? rolls.last.id : null;
  const lastRoll = active ? (rolls.rolls.find((r) => r.characterName === active.name && r.id !== hiddenId) ?? null) : null;

  if (legacy) {
    // Reload after the decision: every hook re-reads this account's data from scratch.
    return <MigrationPrompt session={session} legacy={legacy} onDone={() => location.reload()} />;
  }
  if (showDevices) {
    return (
      <>
        <DevicesPanel session={session} ask={ask} onClose={() => setShowDevices(false)} />
        {dialog}
      </>
    );
  }
  if (showOthers) {
    return (
      <>
        <OtherIdentities ask={ask} onClose={() => setShowOthers(false)}
          onImported={() => { setShowOthers(false); void sheets.refresh(); }} />
        {dialog}
      </>
    );
  }
  if (editing) {
    return <SheetEditor key={editing.sheet.id} initial={editing.sheet} review={editing.review} onCancel={sheets.cancelEdit} onConfirm={sheets.confirm} />;
  }

  const own = sheets.active;
  const select = (id: string) => {
    campaign.closeCopy();
    sheets.select(id);
  };
  const sheetProps = {
    sheets: sheets.sheets, active, busy: sheets.busy, notice: sheets.notice,
    saveStatus: sheets.saveStatus, conflict: copy ? null : sheets.conflict, lastRoll,
    onChange: copy ? (change: (s: Sheet) => Sheet) => void campaign.editOpen(change) : sheets.update,
    onResolveConflict: sheets.resolveConflict, onRetrySave: sheets.retrySave,
    onRollSkill: rollFromSheet, onSelect: select, onImportPdf: sheets.importPdf, onImportJson: sheets.importJson,
    onEdit: () => own && sheets.edit(own), onNew: sheets.newBlank,
    onExport: () => own && sheets.download(own), onCopyJson: () => own && sheets.copy(own),
    onDelete: () => own && void deleteSheet(own),
    copyMode: !!copy,
    share: !copy && own?.kind === "pc" && session.inOwlbear && session.roomId
      ? { on: sharedHere(own, session.roomId), onChange: sheets.setShare }
      : null,
    onRename: () => {
      const n = own && prompt("Novo nome do personagem:", own.name);
      if (n) sheets.rename(n);
    },
    onOtherIdentities: session.inOwlbear ? () => setShowOthers(true) : undefined,
    onDevices: session.inOwlbear && session.roomId ? () => setShowDevices(true) : undefined,
    banners: <>
      <TrustBanners session={session} ask={ask} onManage={() => setShowDevices(true)} />
      {campaign.saveError && <p class="notice error" role="alert">{campaign.saveError}</p>}
      <DroppedNotices dropped={campaign.dropped} onDismiss={campaign.dismissDropped} />
      {!copy && own && session.roomId && sharedHere(own, session.roomId) && (
        <RefusedNotice sheet={own} notice={refused[own.id]} ask={ask} onSeparate={() => sheets.shareSeparately(own)} />
      )}
      {copy ? (
      copy.conflict ? (
        <div class="banner conflict-box" role="alert">
          <p><strong>{copy.ownerName} alterou a ficha antes de receber a sua edição.</strong> Nada foi sobrescrito. O que fazer com as suas alterações?</p>
          <div class="banner-actions">
            <button class="btn" onClick={() => void campaign.resolve("discard")}>Descartar as minhas</button>
            <button class="btn" onClick={() => void campaign.resolve("reapply")}>Reenviar sobre a versão atual</button>
          </div>
        </div>
      ) : Object.keys(copy.fields).length && !fitsMessage(copy.fields) ? (
        <p class="notice error" role="alert">
          Suas alterações na ficha de <strong>{copy.ownerName}</strong> são grandes demais para enviar de uma vez
          (limite das mensagens do Owlbear). Encurte os textos alterados (descrição, extras, façanhas) para que sejam enviadas.
        </p>
      ) : (
        <CopyStatus copy={copy} origin={campaign.origins[copy.key]} ask={ask}
          onRetry={() => void campaign.retryNow(copy.key)} onDiscard={() => void campaign.discardPending(copy.key)}
          onDevices={() => setShowDevices(true)} />
      )
    ) : own && session.roomId && sharedHere(own, session.roomId) && !sheetFitsShare(own) ? (
      <p class="notice error" role="alert">
        Esta ficha está grande demais para ser enviada ao mestre (limite das mensagens do Owlbear), então <strong>o mestre não a recebe</strong>.
        Encurte a descrição, os extras ou as façanhas.
      </p>
    ) : own?.lastEditor?.role === "GM" && own.lastEditor.id !== session.id ? (
      <p class="notice gm-edit" role="status">Modificada pelo mestre <strong>{own.lastEditor.name}</strong> em {new Date(own.updatedAt).toLocaleString()}.</p>
    ) : null}
    </>,
    footer: active && (
      <p class="sheet-meta muted">
        {active.author && <>Criada por {active.author.name} · </>}
        {copy ? <>Dono: {copy.ownerName} · </> : active.owner && <>Dono: {active.owner.name} · </>}
        Alterada em {new Date(copy ? copy.receivedAt : active.updatedAt).toLocaleString()}
        {active.lastEditor && <> por {active.lastEditor.name}</>}
      </p>
    ),
  };
  const bg = heartbeat === undefined ? "verificando" : heartbeat === null ? "sem sinal" : `ativa desde ${new Date(heartbeat).toLocaleTimeString()}`;

  return (
    <div class="app" data-tab={tab}>
      <div class="app-top">
      {sheets.loaded ? (
        <SheetHeader
          {...sheetProps}
          picker={
            <CharacterPicker session={session} sheets={sheets.sheets} activeId={own?.id ?? null} campaign={campaign}
              onSelect={select} onOpenCopy={campaign.openCopy} onNew={sheets.newBlank} onNewNpc={sheets.newNpc}
              onImportPdf={pickPdf} onImportJson={pickJson}
              onDelete={(s) => void deleteSheet(s)} onHideCopy={(x) => void hideCopy(x)} />
          }
          actions={session.inOwlbear && (
            <button class="icon-btn" aria-pressed={expanded} aria-label={expanded ? "Compactar painel" : "Expandir painel"} title={expanded ? "Compactar" : "Expandir"}
              onClick={() => void setExpanded(!expanded).then(() => setExpandedState(!expanded))}>
              <Icon name={expanded ? "collapse" : "expand"} />
            </button>
          )}
        />
      ) : (
        <header class="app-header"><div class="hdr-row"><span class="char-name muted">Carregando fichas…</span></div></header>
      )}

      <nav class="tabs" role="tablist" aria-label="Seções">
        <button role="tab" aria-selected={tab === "sheet"} class={tab === "sheet" ? "on" : ""} onClick={() => setTab("sheet")}>Ficha</button>
        <button role="tab" aria-selected={tab === "roll"} class={tab === "roll" ? "on" : ""} onClick={() => setTab("roll")}>Rolagem</button>
      </nav>
      </div>

      <main class="panes">
        <div class="pane pane-sheet">
          {sheets.loaded && <SheetPane {...sheetProps} />}
        </div>
        <div class="pane pane-roll">
          {/* key: reset target/modifier when switching sheets (not on every autosave) */}
          <RollCard
            key={active?.id ?? "none"}
            sheet={active}
            error={rolls.error}
            skillName={rollSkill}
            onSkillChange={setRollSkill}
            onRoll={(input) => {
              if (anySound(getFx())) unlockAudio(); // the click is the gesture the browser needs for audio
              const record = rolls.roll(input, active?.name || session.name);
              if (record) void room.publish(record);
            }}
          />
          <ResultCard roll={rolls.last} onRevealed={setRevealedId} accent={session.color} />
          <RollsCard
            room={room.active ? { rolls: room.rolls, selfId: room.selfId, error: room.error } : null}
            personal={rolls.rolls}
            hiddenId={hiddenId}
            onClearPersonal={rolls.clear}
          />
        </div>
      </main>

      <footer class="app-footer">
        <span class="dot" style={{ background: session.color }} aria-hidden="true" />
        <span>{session.name}</span>
        <span class="muted">· {session.role === "GM" ? "Mestre" : "Jogador"}</span>
        {!session.inOwlbear && <span class="tag warn">fora do Owlbear</span>}
        {session.inOwlbear && (
          <span class={`bg-status ${heartbeat ? "ok" : ""}`} title={`Página de fundo: ${bg}`}>
            <span class="status-dot" aria-hidden="true" /> <span class="sr-only">Página de fundo: </span>{heartbeat ? "sincronizando" : bg}
          </span>
        )}
      </footer>
      {dialog}
    </div>
  );
}
