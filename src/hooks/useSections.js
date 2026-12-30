import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";

// The accordion of Settings and Analytics: one section open at a time, closed on arrival. A deep link or a #section change while here, and
// `reveal(id)`, open a section and scroll it to the top of the page (the mockup's deep link does; the page is the scroll container, L1-22). A tap on a
// header does so only when the section it closed was above it and took the opened one off the top, under the page's head (Q3, #238). Always at once: a smooth scroll runs on for ~300 ms and the hint bubble hides on any scroll (HintLayer, L1-38). `toScroll` waits
// until the section is open: the body must be there, or the page is too short to scroll that far. `sections` must be a constant. //
export function useSections(sections) {
  const { hash, key } = useLocation(); // `key`: a link to the section already in the address opens it again
  const linked = sections.includes(hash.slice(1)) ? hash.slice(1) : null;
  const [open, setOpen] = useState(linked);
  const toScroll = useRef(null);
  const reveal = useCallback((id) => { toScroll.current = id; setOpen(id); }, []);
  useEffect(() => { if (linked) reveal(linked); }, [linked, key, reveal]);
  useEffect(() => {
    if (!toScroll.current || toScroll.current !== open) return;
    document.getElementById(`sec-${open}`)?.scrollIntoView({ block: "start", behavior: "auto" });
    toScroll.current = null;
  });
  useEffect(() => {
    const section = open && document.getElementById(`sec-${open}`);
    if (section && section.getBoundingClientRect().top < document.querySelector(".s-head").getBoundingClientRect().bottom) section.scrollIntoView({ block: "start", behavior: "auto" });
  }, [open]);
  const toggle = (id) => () => setOpen((o) => (o === id ? null : id));
  return { open, toggle, reveal };
}
