import { Fragment, useEffect, useRef, useState } from "react";
import FigureText from "../FigureText/FigureText";
import "./TipLine.css";

// The tip's "i": a button and a bubble. Focus goes into the bubble so it is read; Escape, a tap outside or focus moving elsewhere closes it. It is not a
// dialog, which would stop the dock's keys (OPEN_LAYER). Its parent remounts it when the advice changes, so it closes then too.
function Why({ text, name }) {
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
      <button ref={button} type="button" className="why" aria-label={name} aria-expanded={open} onClick={() => setOpen((o) => !o)} onBlur={onBlur}><span aria-hidden="true">i</span></button>
      {open && <div ref={bubble} className="why-pop" role="note" tabIndex={-1} onBlur={onBlur}>{text}</div>}
    </>
  );
}

// The "b" beside a Coach tip, only where the strategy is not basic strategy alone: blue and grey, and said in words.
const B_WORDS = { same: "Same as basic strategy", differs: "Not what basic strategy says" };

// One row of the before-play line (#252). Each figure is its own box, so one that does not fit drops out whole, never cut (TipLine.css).
// On the narrowest screens "correct moves" is said as "correct". A string is a round's tip: a sentence, which wraps.
function Row({ parts }) {
  if (typeof parts === "string") return <span className="tip-row tip-said">{parts}</span>;
  return (
    <span className="tip-row">
      {parts.map((part, i) => (
        <span key={i} className="tip-part">
          {i > 0 && " · "}
          {part.endsWith(" moves") ? <>{part.slice(0, -6)}<span className="tip-long"> moves</span></> : part}
        </span>
      ))}
    </span>
  );
}

// The tip slot above the dock (#3, #252): `tip` is utils/strategy/advice.js `tipFor`, or empty words with only Show odds on. null (both off) is
// 0 px with nothing in it; else it keeps one height for the whole session, so nothing moves between hands. Left to right during a hand: the
// "b" and the "i", the tip in the middle, then the dealer's bust chance and the tip's one label at the far right (TipLine.css).
// `odds` (#15, utils/odds/view.js): the bust chance, and each move's figure for the screens whose keys have no room for it (TipLine.css).
export default function TipLine({ tip, odds }) {
  if (!tip) return <div className="tip-line" />;
  const figures = odds?.list ?? [];
  return (
    <div className={`tip-line on${odds ? " odds" : ""}${figures.length ? " figs" : ""}${tip.why || odds ? " play" : ""}`}>
      <span className="tip-words">
        {/* short words sit in the middle of the whole bar, longer ones between the icons and the far right (TipLine.css) */}
        <span className="tip-tip" data-short={tip.text?.length <= 14 || undefined}>
          {(tip.b || tip.why) && (
            <span className="tip-icons">
              {tip.b && <span className={`tip-b ${tip.b}`}><span aria-hidden="true">b</span><span className="sr-only">{B_WORDS[tip.b]}</span></span>}
              {tip.why && <Why key={tip.key} text={tip.why} name={tip.whyName} />}
            </span>
          )}
          <span className="tip-text">{tip.lines ? tip.lines.map((parts, i) => <Row key={i} parts={parts} />) : tip.text}</span>
          {tip.label && <span className={`tip-label ${tip.label.kind}`}>{tip.label.text}</span>}
        </span>
        {odds?.bust && <span className="tip-bust">{odds.bust}</span>}
        {figures.length > 0 && (
          <span className="tip-figs">
            {figures.map((f, i) => <Fragment key={f.move}>{i > 0 && " · "}<span className={f.best ? "best" : undefined}>{f.move === "insurance" ? `Dealer blackjack ${f.text}` : <>{f.label} <FigureText {...f} /></>}</span></Fragment>)}
          </span>
        )}
      </span>
    </div>
  );
}
