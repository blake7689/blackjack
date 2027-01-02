import { getToken, swapToken } from "./api";
import { keptText, stopSaving } from "./keptCalls";

// A page the browser brings back from its back/forward cache still holds what it had, while a later page of this tab may have changed it (a full
// navigation, then Back). Another sign-in: its requests would go with that one's token. Other kept payouts: its next write would put its older copy
// over a payout the later page kept. Only then is it reloaded; with both unchanged it stays as it was.
export function watchRestoredPage() {
  let token, owed;
  window.addEventListener("pagehide", () => { token = getToken(); owed = keptText(); });
  window.addEventListener("pageshow", (event) => {
    if (!event.persisted || (getToken() === token && keptText() === owed)) return;
    stopSaving(); // the reload is not instant, and this page's timers can still reach a settle
    swapToken(() => new Promise(() => {})); // never ends: nothing more leaves this page, whose timers run on until it is replaced
    // Its own "Leave site?" warnings must not hold the reload: this page can no longer send or keep anything.
    window.addEventListener("beforeunload", (e) => e.stopImmediatePropagation(), true);
    window.location.reload();
  });
}
