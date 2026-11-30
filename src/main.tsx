import OBR from "@owlbear-rodeo/sdk";
import { render } from "preact";
import { App } from "./App";
import { bindAccount } from "./storage/db";
import "./styles.css";

const root = document.getElementById("app")!;
if (OBR.isAvailable) {
  // Bind to THIS Owlbear account's storage before anything reads it (src/storage/db.ts).
  OBR.onReady(() => {
    const account = OBR.player.id;
    bindAccount(account).then(
      () => render(<App />, root),
      (e) => render(<p class="error center">Não foi possível abrir os dados desta conta: {String(e)}</p>, root),
    );
    OBR.player.onChange((p) => p.id !== account && location.reload()); // logout/login: other data
  });
} else {
  render(<App />, root); // outside Owlbear: this browser's data, no account
}
