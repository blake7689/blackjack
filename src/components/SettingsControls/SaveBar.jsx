import { useEffect, useRef } from "react";

// The save bar of Settings and of Analytics' strategy settings (#84, #256): there while `count` is above 0 or there is a `note` (Analytics: an
// untouched new draft, #260), a direct child of `.settings-screen` (its scroll padding looks for it). Stays mounted without it, to move the focus.
export default function SaveBar({ count, note, canSave, saving, onSave, onDiscard, section }) {
  const shown = count > 0 || !!note;
  // The save bar goes with the button just pressed and the focus would fall to the page: the open section's header (`section`) takes it (never a field: a phone would open its
  // keyboard). Only a keyboard's focus moves the page there (Q6, #238).
  const hadBar = useRef(false);
  useEffect(() => {
    if (hadBar.current && !shown && document.activeElement === document.body) {
      const header = document.getElementById(`sec-${section}-h`);
      header?.focus({ preventScroll: true });
      if (header?.matches(":focus-visible")) header.scrollIntoView({ block: "nearest" });
    }
    hadBar.current = shown;
  });

  return (
    <>
      {/* on the page before its words, or a screen reader does not hear them (#260); the count is put another way, so the bar's stays the only such text */}
      <span className="sr-only" aria-live="polite">{count ? `Unsaved changes: ${count}` : note}</span>
      {shown && (
        <div className="dirty" role="region" aria-label="Unsaved changes">
          <span className="dirty-txt">{count ? `${count} unsaved change${count === 1 ? "" : "s"}` : note}</span>
          <button type="button" className="btn plain" onClick={onDiscard}>Discard</button>
          <button type="button" className="btn primary" aria-disabled={!canSave || saving} onClick={onSave}>Save changes</button>
        </div>
      )}
    </>
  );
}
