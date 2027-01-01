import { useEffect, useRef } from "react";
import { focusTarget, giveFocusBack } from "../utils/opener";

// A modal dialog's keyboard: `first` takes focus, Escape is `onClose`, Tab stays inside, and focus goes back where it was.
export function useDialogFocus(ref, onClose, first = "button") {
  const latest = useRef(onClose);
  useEffect(() => { latest.current = onClose; });
  useEffect(() => {
    const previous = focusTarget();
    ref.current.querySelector(first).focus();
    const onKeyDown = (e) => {
      if (e.key === "Escape") return latest.current();
      if (e.key !== "Tab") return;
      const stops = ref.current.querySelectorAll("input, select, button");
      const [start, end] = [stops[0], stops[stops.length - 1]];
      const at = document.activeElement;
      // A focused heading (`first`) is before the first stop: Shift+Tab from it would leave the dialog.
      if (at === (e.shiftKey ? start : end) || (e.shiftKey && at.matches("h2") && ref.current.contains(at))) { e.preventDefault(); (e.shiftKey ? end : start).focus(); }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => { document.removeEventListener("keydown", onKeyDown); giveFocusBack(previous); };
  }, [ref, first]);
}
