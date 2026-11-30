// Same-browser link between the popover (UI) and the background page (sync engine). Both pages share
// IndexedDB; this only says "go re-read". Same-origin BroadcastChannel: never leaves this browser.
import { currentDbName } from "../storage/db";

const NAME = "fate-roller.sheets";

export type BridgeMessage =
  /** UI → engine: one of my sheets was saved/created/deleted/had sharing toggled. */
  | { type: "own-changed" }
  /** UI → engine: the GM changed a copy or resolved its conflict. */
  | { type: "copy-changed"; key: string }
  /** UI → engine: the user decided about the pre-separation data (the engine may start). */
  | { type: "account-ready" }
  /** UI → engine: the user confirmed a participant's changed key. */
  | { type: "trust-changed" }
  /** Engine → UI: data changed from the network (or who can receive sheets changed). */
  | { type: "updated"; what: "own" | "copies" | "peers" | "origins" | "notices" };

// One channel PER ACCOUNT (named after its database): two accounts open in the same browser never hear
// each other's "go re-read" / "ready" (src/storage/db.ts).
const channels = new Map<string, BroadcastChannel | null>();
function channel(): BroadcastChannel | null {
  const name = `${NAME}:${currentDbName()}`;
  if (!channels.has(name)) {
    try {
      channels.set(name, typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(name));
    } catch {
      channels.set(name, null);
    }
  }
  return channels.get(name)!;
}

export const postBridge = (m: BridgeMessage) => channel()?.postMessage(m);

export function onBridge(cb: (m: BridgeMessage) => void): () => void {
  const ch = channel();
  if (!ch) return () => {};
  const listener = (e: MessageEvent) => {
    const m = e.data as BridgeMessage;
    if (m && typeof m === "object" && typeof m.type === "string") cb(m);
  };
  ch.addEventListener("message", listener);
  return () => ch.removeEventListener("message", listener);
}
