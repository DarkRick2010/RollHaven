// GM-only organization of the campaign of one room: categories (one level of nesting = NPC groups)
// and where each item (a player's shared sheet or an NPC) is placed. Local to the GM's browser.
import { dbGet, dbPut } from "../storage/db";

export interface Category {
  id: string;
  name: string;
  /** null = top level; a category inside another is a group. Only one level. */
  parentId: string | null;
}

export interface Campaign {
  /** Array order is the display order among siblings. */
  categories: Category[];
  /** item key (copy key or NPC sheet id) → category id. */
  placement: Record<string, string>;
  collapsed: string[];
  /** Players' shared sheets the GM removed from the organization (the player's sheet is untouched). */
  hidden: string[];
}

export const PLAYERS = "players";
export const NPCS = "npcs";
export const GROUPS = "groups";
const DEFAULT_IDS = [PLAYERS, NPCS, GROUPS];
export const isDefaultCategory = (id: string) => DEFAULT_IDS.includes(id);

export function defaultCampaign(): Campaign {
  return {
    categories: [
      { id: PLAYERS, name: "Jogadores", parentId: null },
      { id: NPCS, name: "NPCs", parentId: null },
      { id: GROUPS, name: "Grupos de NPCs", parentId: null },
    ],
    placement: {}, collapsed: [], hidden: [],
  };
}

const MAX_NAME = 40;
const cleanName = (name: string) => name.trim().slice(0, MAX_NAME);

/** Category of an item; unknown or deleted placement falls back to the default of its kind. */
export function categoryOf(c: Campaign, itemKey: string, kind: "pc" | "npc"): string {
  const id = c.placement[itemKey];
  return id && c.categories.some((x) => x.id === id) ? id : kind === "pc" ? PLAYERS : NPCS;
}

/** The GM explicitly put this item in an existing category (own sheets only enter the campaign this way). */
export const isPlaced = (c: Campaign, itemKey: string) => c.categories.some((x) => x.id === c.placement[itemKey]);

export function addCategory(c: Campaign, name: string, parentId: string | null, id: string): Campaign {
  const n = cleanName(name);
  if (!n) return c;
  const parent = parentId ? c.categories.find((x) => x.id === parentId) : null;
  if (parentId && (!parent || parent.parentId)) return c; // one level only
  return { ...c, categories: [...c.categories, { id, name: n, parentId: parent ? parent.id : null }] };
}

export function renameCategory(c: Campaign, id: string, name: string): Campaign {
  const n = cleanName(name);
  return n ? { ...c, categories: c.categories.map((x) => (x.id === id ? { ...x, name: n } : x)) } : c;
}

/**
 * Deletes a custom category without deleting any sheet: its items go to the parent (or to the
 * default of their kind) and its groups move up to the top level.
 */
export function removeCategory(c: Campaign, id: string): Campaign {
  const cat = c.categories.find((x) => x.id === id);
  if (!cat || isDefaultCategory(id)) return c;
  const placement: Record<string, string> = {};
  for (const [item, at] of Object.entries(c.placement)) {
    if (at !== id) placement[item] = at;
    else if (cat.parentId) placement[item] = cat.parentId;
    // else: dropped → categoryOf falls back to the default of the item's kind
  }
  return {
    categories: c.categories.filter((x) => x.id !== id).map((x) => (x.parentId === id ? { ...x, parentId: null } : x)),
    placement,
    collapsed: c.collapsed.filter((x) => x !== id),
    hidden: c.hidden,
  };
}

/** Moves a category one place up/down among its siblings. */
export function moveCategory(c: Campaign, id: string, dir: -1 | 1): Campaign {
  const cat = c.categories.find((x) => x.id === id);
  if (!cat) return c;
  const siblings = c.categories.filter((x) => x.parentId === cat.parentId);
  const other = siblings[siblings.indexOf(cat) + dir];
  if (!other) return c;
  const list = [...c.categories];
  const a = list.indexOf(cat), b = list.indexOf(other);
  [list[a], list[b]] = [list[b]!, list[a]!];
  return { ...c, categories: list };
}

export function placeItem(c: Campaign, itemKey: string, categoryId: string): Campaign {
  return c.categories.some((x) => x.id === categoryId) ? { ...c, placement: { ...c.placement, [itemKey]: categoryId } } : c;
}

export function toggleCollapsed(c: Campaign, id: string): Campaign {
  return { ...c, collapsed: c.collapsed.includes(id) ? c.collapsed.filter((x) => x !== id) : [...c.collapsed, id] };
}

/** Removes placements of items that no longer exist (deleted NPCs, unshared sheets). */
export function forgetItem(c: Campaign, itemKey: string): Campaign {
  if (!(itemKey in c.placement)) return c;
  const { [itemKey]: _gone, ...placement } = c.placement;
  return { ...c, placement };
}

/** GM removes a player's shared sheet from the organization only (never deletes the player's sheet). */
export function hideItem(c: Campaign, itemKey: string): Campaign {
  const f = forgetItem(c, itemKey);
  return c.hidden.includes(itemKey) ? f : { ...f, hidden: [...f.hidden, itemKey] };
}

export const unhideAll = (c: Campaign): Campaign => (c.hidden.length ? { ...c, hidden: [] } : c);

const key = (roomId: string) => `campaign/${roomId}`;

export async function getCampaign(roomId: string): Promise<Campaign> {
  const stored = await dbGet<Campaign>("campaign", key(roomId));
  if (!stored) return defaultCampaign();
  // Default categories always exist (older or damaged data).
  const missing = defaultCampaign().categories.filter((d) => !stored.categories.some((x) => x.id === d.id));
  return { ...stored, categories: [...stored.categories, ...missing], hidden: Array.isArray(stored.hidden) ? stored.hidden : [] };
}

export const saveCampaign = (roomId: string, c: Campaign) => dbPut("campaign", key(roomId), c);
