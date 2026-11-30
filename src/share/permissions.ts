// Who may do what (docs/PLANO.md seção 20). The role always comes from Owlbear (OBR.player.getRole for
// myself, party role by connectionId for others), never from a message. The sync engine enforces the
// network side again on every message (sheetSync.ts); these checks gate the UI.
export type Role = "GM" | "PLAYER";

/** Own sheets (PCs and, for the GM, NPCs): always, for everyone. Nothing to check. */

/** View/edit the copies of sheets players shared, create NPCs, manage categories (one rule: GM). */
export const canEditCopy = (role: Role) => role === "GM";
