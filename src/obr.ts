import OBR from "@owlbear-rodeo/sdk";

export type Role = "GM" | "PLAYER";

export interface Session {
  /** Owlbear player id (stable for the account/browser); "local" outside Owlbear. */
  id: string;
  /** Owlbear room id; null outside Owlbear. */
  roomId: string | null;
  name: string;
  role: Role;
  color: string;
  /** False when running outside Owlbear (plain browser tab, for development). */
  inOwlbear: boolean;
}

export const LOCAL_SESSION: Session = { id: "local", roomId: null, name: "Local", role: "GM", color: "#8a8f98", inOwlbear: false };

/** Resolves once the SDK is ready; returns the local session when not embedded in Owlbear. */
export function connect(): Promise<Session> {
  if (!OBR.isAvailable) return Promise.resolve(LOCAL_SESSION);
  return new Promise((resolve, reject) => {
    OBR.onReady(() => {
      Promise.all([OBR.player.getName(), OBR.player.getRole(), OBR.player.getColor()])
        .then(([name, role, color]) => resolve({ id: OBR.player.id, roomId: OBR.room.id, name, role, color, inOwlbear: true }))
        .catch(reject);
    });
  });
}

/** Calls back with the updated session when the player's name, role or color changes. */
export function onSessionChange(cb: (s: Session) => void): () => void {
  if (!OBR.isAvailable) return () => {};
  return OBR.player.onChange((p) => cb({ id: p.id, roomId: OBR.room.id, name: p.name, role: p.role, color: p.color, inOwlbear: true }));
}

// Expanded mode: official Action API (setWidth/setHeight); the manifest size is the compact one.
export const PANEL_SIZE = { compact: { width: 380, height: 640 }, expanded: { width: 760, height: 860 } } as const;
const EXPANDED_KEY = "fate-roller.expanded";

export function getExpanded(): boolean {
  try {
    return localStorage.getItem(EXPANDED_KEY) === "1";
  } catch {
    return false;
  }
}

export async function setExpanded(expanded: boolean): Promise<void> {
  try {
    localStorage.setItem(EXPANDED_KEY, expanded ? "1" : "0");
  } catch {
    /* preference only */
  }
  if (!OBR.isAvailable) return;
  const size = expanded ? PANEL_SIZE.expanded : PANEL_SIZE.compact;
  await Promise.all([OBR.action.setWidth(size.width), OBR.action.setHeight(size.height)]);
}
