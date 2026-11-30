// Header character selector: "[ Ailin Ravel v ]". Players see their own sheets; the GM also sees the
// room's campaign (players' shared sheets, NPCs, groups and custom categories).
import { useEffect, useRef, useState } from "preact/hooks";
import type { Session } from "../obr";
import type { Sheet } from "../sheet/model";
import { categoryOf, isDefaultCategory, isPlaced, type Category } from "../share/campaign";
import type { SharedCopy } from "../share/copies";
import { sharedHere } from "../share/sheetSync";
import { sheetFitsShare } from "../share/protocol";
import type { CampaignApi } from "./useCampaign";
import { Icon } from "./icons";
import { originTag } from "./CopyNotices";

export interface PickerProps {
  session: Session;
  sheets: Sheet[];
  activeId: string | null;
  campaign: CampaignApi;
  onSelect(id: string): void;
  onOpenCopy(key: string): void;
  onNew(): void;
  onNewNpc(): void;
  onImportPdf(): void;
  onImportJson(): void;
  /** Delete one of my sheets (PC or NPC); the caller confirms. */
  onDelete(sheet: Sheet): void;
  /** GM: remove a player's shared sheet from the organization only; the caller confirms. */
  onHideCopy(copy: SharedCopy): void;
}

type Item = { key: string; name: string; kind: "pc" | "npc"; copy?: SharedCopy; sheet?: Sheet };

const label = (name: string) => name || "(sem nome)";

export function CharacterPicker(p: PickerProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const c = p.campaign;
  const room = p.session.roomId;

  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => !root.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  const choose = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };

  // GM: NPCs of this room live in the campaign. The GM's own character sheets stay in "Minhas fichas"
  // unless the GM explicitly placed them in a category (they never default to "Jogadores", which is for
  // sheets received from players).
  const placeable = (s: Sheet) => c.gm && s.roomId === room;
  const inCampaign = (s: Sheet) => placeable(s) && (s.kind === "npc" || isPlaced(c.campaign, s.id));
  const MINE = ""; // move-menu value: back to "Minhas fichas"
  const mine = p.sheets.filter((s) => !inCampaign(s));
  const items: Item[] = c.gm
    ? [
        ...c.copies.map((x) => ({ key: x.key, name: x.sheet.name, kind: "pc" as const, copy: x })),
        ...p.sheets.filter(inCampaign).map((s) => ({ key: s.id, name: s.name, kind: s.kind, sheet: s })),
      ]
    : [];
  const current = c.openView ?? p.sheets.find((s) => s.id === p.activeId) ?? null;
  const isActive = (it: Item) => (it.copy ? c.open?.key === it.key : !c.open && p.activeId === it.key);

  /** Visible "move" button; the native select over it opens the category list (keyboard and touch work). */
  const mover = (key: string, name: string, value: string, cats: Category[], own: boolean) => (
    <span class="pick-move" title="Mover para outra categoria">
      <Icon name="folder" size={15} />
      <select aria-label={`Mover ${label(name)} para`} value={value}
        onChange={(e) => (e.currentTarget.value === MINE ? c.unplace(key) : c.place(key, e.currentTarget.value))}>
        {own && <option value={MINE}>Minhas fichas</option>}
        {cats.map((x) => <option key={x.id} value={x.id}>{x.parentId ? `— ${x.name}` : x.name}</option>)}
      </select>
    </span>
  );

  const trash = (title: string, onClick: () => void) => (
    <button class="pick-del" title={title} aria-label={title} onClick={choose(onClick)}>
      <Icon name="trash" size={15} />
    </button>
  );

  const row = (it: Item, cats: Category[]) => (
    <li key={it.key} class={`pick-row${isActive(it) ? " on" : ""}`}>
      <button class="pick-item" aria-current={isActive(it) || undefined}
        onClick={choose(() => (it.copy ? p.onOpenCopy(it.key) : p.onSelect(it.key)))}>
        <span class="pick-name">{label(it.name)}</span>
        {it.copy && <span class="pick-tag" title="Dono da ficha">de {it.copy.ownerName}</span>}
        {it.sheet?.kind === "pc" && <span class="pick-tag" title="Ficha sua">sua</span>}
        {it.copy?.conflict && <span class="pick-tag warn" title="Conflito: escolha o que fazer">conflito</span>}
        {it.copy && !it.copy.conflict && (() => {
          const tag = originTag(it.copy, c.origins?.[it.copy.key]);
          return tag && <span class="pick-tag warn" title="Abra a ficha para ver o que aconteceu e o que fazer">{tag}</span>;
        })()}
        {it.copy && !it.copy.conflict && Object.keys(it.copy.fields).length > 0 && <span class="pick-dot" title="Alterações aguardando o jogador" />}
      </button>
      {mover(it.key, it.name, categoryOf(c.campaign, it.key, it.kind), cats, it.sheet?.kind === "pc")}
      {it.copy
        ? trash(`Remover ${label(it.name)} da minha organização`, () => p.onHideCopy(it.copy!))
        : trash(`Excluir ${label(it.name)}`, () => p.onDelete(it.sheet!))}
    </li>
  );

  // Categories in display order, groups right after their parent (also the order of the move menu).
  const top = c.campaign.categories.filter((x) => !x.parentId);
  const ordered = top.flatMap((t) => [t, ...c.campaign.categories.filter((x) => x.parentId === t.id)]);

  const category = (cat: Category) => {
    const list = items.filter((it) => categoryOf(c.campaign, it.key, it.kind) === cat.id);
    const groups = c.campaign.categories.filter((x) => x.parentId === cat.id);
    const collapsed = c.campaign.collapsed.includes(cat.id);
    const count = list.length + groups.reduce((n, g) => n + items.filter((it) => categoryOf(c.campaign, it.key, it.kind) === g.id).length, 0);
    return (
      <li key={cat.id} class={`pick-cat${cat.parentId ? " group" : ""}`}>
        <div class="pick-cat-row">
          <button class="pick-cat-toggle" aria-expanded={!collapsed} onClick={() => c.toggleCategory(cat.id)}>
            <Icon name="chevron" size={12} class="pick-chev" />
            <span>{cat.name}</span>
            <span class="pick-count">{count}</span>
          </button>
          <details class="pick-cat-menu">
            <summary aria-label={`Opções de ${cat.name}`} title="Opções"><Icon name="more" size={14} /></summary>
            <div class="menu-list">
              <button class="menu-item" onClick={() => { const n = prompt("Novo nome da categoria:", cat.name); if (n) c.renameCategory(cat.id, n); }}>Renomear</button>
              <button class="menu-item" onClick={() => c.moveCategory(cat.id, -1)}>Mover para cima</button>
              <button class="menu-item" onClick={() => c.moveCategory(cat.id, 1)}>Mover para baixo</button>
              {!cat.parentId && <button class="menu-item" onClick={() => { const n = prompt(`Nome do grupo dentro de "${cat.name}":`); if (n) c.addCategory(n, cat.id); }}>Novo grupo aqui</button>}
              {!isDefaultCategory(cat.id) && (
                <button class="menu-item danger" onClick={() => confirm(`Excluir a categoria "${cat.name}"? Nenhuma ficha é excluída: elas voltam para a categoria de cima ou a padrão.`) && c.removeCategory(cat.id)}>
                  Excluir categoria
                </button>
              )}
            </div>
          </details>
        </div>
        {!collapsed && (
          <ul class="pick-list">
            {list.map((it) => row(it, ordered))}
            {groups.map(category)}
            {!list.length && !groups.length && <li class="pick-empty muted">Vazia</li>}
          </ul>
        )}
      </li>
    );
  };

  return (
    <div class="picker" ref={root}>
      <button class="char-pick" aria-haspopup="true" aria-expanded={open} onClick={() => setOpen(!open)}
        title={c.open ? `Ficha de ${c.open.ownerName}` : "Trocar de personagem"}>
        <span class={`char-name${current ? "" : " muted"}`}>{current ? label(current.name) : "Nenhuma ficha"}</span>
        {c.open && <span class="pick-tag">de {c.open.ownerName}</span>}
        <Icon name="chevron" class="switch-chevron" size={14} />
      </button>
      {open && (
        <div class="picker-panel" role="dialog" aria-label="Personagens">
          <section>
            <h3 class="menu-heading">Minhas fichas</h3>
            <ul class="pick-list">
              {mine.map((s) => (
                <li key={s.id} class={`pick-row${!c.open && s.id === p.activeId ? " on" : ""}`}>
                  <button class="pick-item" aria-current={(!c.open && s.id === p.activeId) || undefined} onClick={choose(() => p.onSelect(s.id))}>
                    <span class="pick-name">{label(s.name)}</span>
                    {s.kind === "npc" && <span class="pick-tag">NPC</span>}
                    {room && sharedHere(s, room) && (sheetFitsShare(s)
                      ? <span class="pick-tag" title="Compartilhada com o mestre desta sala (cifrada)">compartilhada</span>
                      : <span class="pick-tag warn" title="Grande demais para enviar ao mestre: encurte os textos">não enviada</span>)}
                    {s.lastEditor?.role === "GM" && s.lastEditor.id !== p.session.id && <span class="pick-tag warn" title={`Modificada por ${s.lastEditor.name}`}>mestre editou</span>}
                  </button>
                  {placeable(s) && mover(s.id, s.name, MINE, ordered, true)}
                  {trash(`Excluir ${label(s.name)}`, () => p.onDelete(s))}
                </li>
              ))}
              {!mine.length && <li class="pick-empty muted">Nenhuma ficha</li>}
            </ul>
          </section>
          {c.gm && (
            <section>
              <h3 class="menu-heading">Campanha desta sala</h3>
              <ul class="pick-list">{top.map(category)}</ul>
              {c.hiddenCount > 0 && (
                <button class="pick-restore" onClick={c.restoreHidden}>
                  Mostrar {c.hiddenCount === 1 ? "1 ficha removida" : `${c.hiddenCount} fichas removidas`} da organização
                </button>
              )}
            </section>
          )}
          <div class="picker-actions">
            <button class="btn" onClick={choose(p.onNew)}>Nova ficha</button>
            <button class="btn" onClick={choose(p.onImportPdf)}>Importar PDF</button>
            <button class="btn" onClick={choose(p.onImportJson)}>Importar JSON</button>
            {c.gm && <button class="btn" onClick={choose(p.onNewNpc)}>Novo NPC</button>}
            {c.gm && <button class="btn" onClick={() => { const n = prompt("Nome da nova categoria:"); if (n) c.addCategory(n, null); }}>Nova categoria</button>}
          </div>
        </div>
      )}
    </div>
  );
}
