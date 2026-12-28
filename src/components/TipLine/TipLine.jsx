import { Fragment, useEffect, useRef, useState } from "react";
import FigureText from "../FigureText/FigureText";
import "./TipLine.css";

// Coach's "why": a text button and a bubble. Focus goes into the bubble so it is read; Escape, a tap outside or focus moving elsewhere closes it. It is not a
// dialog, which would stop the dock's keys (OPEN_LAYER). Its parent remounts it when the advice changes, so it closes then too.
function Why({ text, more }) {
  const [open, setOpen] = useState(false);
  const button = useRef(null);
  const bubble = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    bubble.current.focus({ preventScroll: true });
    const onKey = (e) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current.focus();
    };
    const onTap = (e) => { if (!bubble.current.contains(e.target) && !button.current.contains(e.target)) setOpen(false); };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onTap, true);
    return () => { document.removeEventListener("keydown", onKey); document.removeEventListener("pointerdown", onTap, true); };
  }, [open]);
  // Only focus that lands somewhere else: WebKit focuses nothing on a button click, and closing there would let that click open it again.
  const onBlur = (e) => { if (e.relatedTarget && e.relatedTarget !== button.current && e.relatedTarget !== bubble.current) setOpen(false); };
  return (
    <>
      <button ref={button} type="button" className="why" aria-expanded={open} onClick={() => setOpen((o) => !o)} onBlur={onBlur}>why{more && <span className="why-more">{more}</span>}</button>
      {open && <div ref={bubble} className="why-pop" role="note" tabIndex={-1} onBlur={onBlur}>{text}</div>}
    </>
  );
}

// The tip slot above the dock (#3): `tip` is utils/strategy/advice.js `tipFor`, or empty words with only Show odds on. null (both off) is 0 px
// with nothing in it; else it keeps one height for the whole session, so nothing moves between hands.
// `odds` (#15, utils/odds/view.js): the dealer's bust chance, and each move's figure for the screens whose keys have no room for it (TipLine.css).
export default function TipLine({ tip, odds }) {
  if (!tip) return <div className="tip-line" />;
  const figures = odds?.list ?? [];
  return (
    <div className={`tip-line on${odds ? " odds" : ""}${figures.length ? " figs" : ""}`}>
      <span className="tip-words">
        <span className={`tip-text${tip.why ? " said" : ""}`}>{tip.text}</span>
        {/* `more` shows only at 320 px (TipLine.css); six figures leave no room for the words without a third line */}
        {tip.why && <Why key={tip.key} text={tip.why} more={figures.length >= 6 ? "?" : figures.length > 0 && " this move"} />}
        {odds?.bust && <span className="tip-bust">{odds.bust}</span>}
        {figures.length > 0 && (
          <span className="tip-figs">
            {figures.map((f, i) => <Fragment key={f.move}>{i > 0 && " · "}<span className={f.best ? "best" : undefined}>{f.label} <FigureText {...f} /></span></Fragment>)}
          </span>
        )}
      </span>
    </div>
  );
}
