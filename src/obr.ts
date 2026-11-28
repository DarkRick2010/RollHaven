import OBR from "@owlbear-rodeo/sdk";

export type Role = "GM" | "PLAYER";

export interface Session {
  name: string;
  role: Role;
  color: string;
  /** False when running outside Owlbear (plain browser tab, for development). */
  inOwlbear: boolean;
}

export const LOCAL_SESSION: Session = { name: "Local", role: "GM", color: "#8a8f98", inOwlbear: false };

/** Resolves once the SDK is ready; returns the local session when not embedded in Owlbear. */
export function connect(): Promise<Session> {
  if (!OBR.isAvailable) return Promise.resolve(LOCAL_SESSION);
  return new Promise((resolve, reject) => {
    OBR.onReady(() => {
      Promise.all([OBR.player.getName(), OBR.player.getRole(), OBR.player.getColor()])
        .then(([name, role, color]) => resolve({ name, role, color, inOwlbear: true }))
        .catch(reject);
    });
  });
}

/** Calls back with the updated session when the player's name, role or color changes. */
export function onSessionChange(cb: (s: Session) => void): () => void {
  if (!OBR.isAvailable) return () => {};
  return OBR.player.onChange((p) => cb({ name: p.name, role: p.role, color: p.color, inOwlbear: true }));
}
