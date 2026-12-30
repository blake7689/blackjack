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
      if (document.activeElement === (e.shiftKey ? start : end)) { e.preventDefault(); (e.shiftKey ? end : start).focus(); }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => { document.removeEventListener("keydown", onKeyDown); giveFocusBack(previous); };
  }, [ref, first]);
}
