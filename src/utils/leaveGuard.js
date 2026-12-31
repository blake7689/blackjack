// Settings and Analytics set `ask` while they hold unsaved changes (#84, hooks/useLeaveGuard.js); the nav actions (hooks/useNavActions.jsx) call it before
// leaving: `ask(go)` shows "Discard your changes?" and runs `go` on Discard. react-router's useBlocker does not work with <BrowserRouter>, so this is the
// guard. `at` is the history entry on show meanwhile: the browser's Back and Forward are undone to it, and the router never hears of them (#256).
export const leaveGuard = { ask: null, at: null };

let undoing = 0; // the steps of the move being undone
let going = null; // the entry a Discard is on its way to: that move is the router's

function onPopState(event) {
  const idx = event.state?.idx; // react-router numbers its entries
  const { ask, at } = leaveGuard;
  const steps = undoing;
  const discarded = idx === going;
  going = null;
  undoing = 0;
  if (!ask || discarded) return;
  if (steps && idx === at.idx) { // the undo has landed
    event.stopImmediatePropagation();
    return ask(() => { going = at.idx + steps; window.history.go(steps); });
  }
  // within the page nothing is lost; 0 or NaN (an entry the router did not make) cannot be undone
  if (!(idx - at.idx) || window.location.pathname === at.pathname) return;
  event.stopImmediatePropagation();
  undoing = idx - at.idx;
  window.history.go(-undoing);
}

// ahead of the router's own listener, which is added when it mounts
window.addEventListener("popstate", onPopState, true);
