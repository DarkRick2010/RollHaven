// Corner overlay page. Opened by the background page as a 0×0 popover at the bottom-right of the
// Owlbear UI (official Popover API, same pattern as the official Dice extension). It grows only while
// a notification is on screen, so it never covers the table when idle.
import OBR from "@owlbear-rodeo/sdk";
import { render } from "preact";
import { createRollNotifier } from "./notify/notifier";
import { Overlay, type Source } from "./notify/Overlay";
import { NOTIFY_POPOVER_ID, type Size } from "./notify/popover";
import { obrBus } from "./sync/obrBus";
import "./styles.css";

/** Popover = the card's measured size while showing; 0×0 otherwise (the table stays clickable). */
function resizePopover(size: Size) {
  void OBR.popover.setWidth(NOTIFY_POPOVER_ID, size.width);
  void OBR.popover.setHeight(NOTIFY_POPOVER_ID, size.height);
}

/**
 * Opt-in latency diagnostic (off by default). Enable in this frame's console with
 * localStorage.setItem("fate-roller.debug", "1"). Two sessions on the same computer share the clock,
 * so "now − roll time" is the real end-to-end delay.
 */
const debug = (() => {
  try {
    return localStorage.getItem("fate-roller.debug") === "1";
  } catch {
    return false;
  }
})();

/** Real source: the room broadcast, validated (src/notify/notifier.ts). */
const roomSource: Source = (push) => {
  const notifier = createRollNotifier(obrBus(), (r) => {
    if (debug) console.info(`[RollHaven] rolagem ${r.id} recebida ${Date.now() - r.at} ms após ser feita; animação iniciando agora`);
    push(r);
  }, {
    onReject: (reason) => console.warn("[RollHaven] notificação recusada:", reason),
  });
  notifier.start().catch((e) => console.error("[RollHaven] notificações indisponíveis", e));
  return () => notifier.stop();
};

document.documentElement.classList.add("overlay-doc");
const root = document.getElementById("app")!;
if (OBR.isAvailable) {
  OBR.onReady(() => render(<Overlay source={roomSource} resize={resizePopover} />, root));
} else if (import.meta.env.DEV) {
  // Dev-only visual preview outside Owlbear (stripped from production builds): three sample rolls.
  // The requested size goes to the host page, so a test page can emulate Owlbear's popover resize.
  const previewResize = (size: Size) => window.parent !== window && window.parent.postMessage({ fateRollerPreviewSize: size }, "*");
  void import("./notify/preview").then(({ previewSource }) => render(<Overlay source={previewSource} resize={previewResize} />, root));
}
