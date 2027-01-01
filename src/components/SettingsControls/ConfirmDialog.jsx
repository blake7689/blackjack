import { useId, useRef } from "react";
import { createPortal } from "react-dom";
import { useDialogFocus } from "../../hooks/useDialogFocus";
import "./Dialog.css";

// A confirm for a destructive step (Delete profile, Discard, Start a new shoe): the safe button comes first and takes focus, the danger
// button is an outline (DESIGN sections 5 and 8). Escape means the safe answer, Tab stays inside, and focus goes back where it was.
// `children` (Delete profile's password field) sit between the text and the buttons. While `busy`, both buttons and Escape do nothing, unless
// `leavable`: then the safe answer still closes the dialog (a write that may take 90 s goes on without it) and only the danger button waits.
// Where the safe button loses work (#256), `onEscape` is what Escape does instead and `first` (a selector, "h2" for the heading) takes the focus. //
export default function ConfirmDialog({ title, body, safe, danger, onSafe, onDanger, children, busy, leavable, onEscape = onSafe, first }) {
  const ref = useRef(null);
  const titleId = useId();
  const bodyId = useId();
  const stuck = busy && !leavable;
  useDialogFocus(ref, stuck ? () => {} : onEscape, first);

  return createPortal(
    <div className="dlg-overlay">
      <div ref={ref} className="dlg" role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={bodyId}>
        <h2 id={titleId} tabIndex={first === "h2" ? -1 : undefined}>{title}</h2>
        <p id={bodyId}>{body}</p>
        {children}
        <div className="dlg-act">
          <button type="button" className="btn plain" aria-disabled={stuck || undefined} onClick={stuck ? undefined : onSafe}>{safe}</button>
          <button type="button" className="btn danger-o" aria-disabled={busy || undefined} onClick={busy ? undefined : onDanger}>{danger}</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
