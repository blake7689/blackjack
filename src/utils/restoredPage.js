import { getToken, swapToken } from "./api";

// A page the browser brings back from its back/forward cache still holds the player it had, while this tab may have signed in another since (a full
// navigation, then Back): its requests would go with the other sign-in's token. Only then is it reloaded; with the same sign-in it stays as it was.
export function watchRestoredPage() {
  let left;
  window.addEventListener("pagehide", () => { left = getToken(); });
  window.addEventListener("pageshow", (event) => {
    if (!event.persisted || getToken() === left) return;
    swapToken(() => new Promise(() => {})); // never ends: nothing more leaves this page, whose timers run on until it is replaced
    // Its own "Leave site?" warnings must not hold the reload: nothing here can be saved to the right account any more.
    window.addEventListener("beforeunload", (e) => e.stopImmediatePropagation(), true);
    window.location.reload();
  });
}
