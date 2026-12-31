import { useEffect, useRef } from "react";

// The save bar of Settings and of Analytics' strategy settings (#84, #256): there while `count` is above 0, a direct child of `.settings-screen`
// (its scroll padding looks for it). Stays mounted at 0, to move the focus when it goes.
export default function SaveBar({ count, canSave, saving, onSave, onDiscard, section }) {
  // The save bar goes with the button just pressed and the focus would fall to the page: the open section's header (`section`) takes it (never a field: a phone would open its
  // keyboard). Only a keyboard's focus moves the page there (Q6, #238).
  const hadBar = useRef(false);
  useEffect(() => {
    if (hadBar.current && count === 0 && document.activeElement === document.body) {
      const header = document.getElementById(`sec-${section}-h`);
      header?.focus({ preventScroll: true });
      if (header?.matches(":focus-visible")) header.scrollIntoView({ block: "nearest" });
    }
    hadBar.current = count > 0;
  });

  return count > 0 && (
    <div className="dirty" role="region" aria-label="Unsaved changes">
      <span className="dirty-txt" aria-live="polite">{count} unsaved change{count === 1 ? "" : "s"}</span>
      <button type="button" className="btn plain" onClick={onDiscard}>Discard</button>
      <button type="button" className="btn primary" aria-disabled={!canSave || saving} onClick={onSave}>Save changes</button>
    </div>
  );
}
