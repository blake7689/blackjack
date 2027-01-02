import { useCallback, useEffect, useRef, useState } from "react";
import TableMenu from "../TopBar/TableMenu";
import { selectArrows } from "./radioArrows";
import "./SettingsControls.css";

// The Settings page's building blocks (#84, DESIGN section 5): an accordion section, a row with a radio group, a switch, a slider, and the
// hints. Every setting name is followed by an "i" (`HintI`, aria-hidden) and the same words are the control's accessible description
// (`HintText`, `aria-describedby`). The words live in ruleCatalog.js. //

const hintId = (key) => `hd-${key}`;
const noteId = (key) => `nt-${key}`;
// The hint comes first: HintLayer finds the "i" by it.
const describedBy = (id, hint, note) => [hint && hintId(id), note && noteId(id)].filter(Boolean).join(" ") || undefined;
// The visible line under a control saying what the chosen option does (#252).
const Note = ({ id, text }) => text && <p className="note" id={noteId(id)}>{text}</p>;

export const HintI = ({ id, text }) => text && <span className="hint-i" data-for={id} data-hint={text} aria-hidden="true">i</span>;
export const HintText = ({ id, text }) => text && <span className="sr-only" id={id}>{text}</span>;

const TIP_MS = 2600;
const HOVER_MS = 250;

// The "i" to show for a focused control, when its focus is one that shows a hint.
const focusHint = (layer, target) => {
  const id = target.getAttribute("aria-describedby")?.split(" ")[0];
  const el = id && layer.querySelector(`.hint-i[data-for="${id}"]`);
  return el && target.matches(":focus-visible") ? el : null;
};

// Wraps the page and shows the hint bubble: a tap or click on an "i" shows it for 2.6 s (or until the next tap; it never toggles the control),
// 250 ms of hover on the "i" with a pointer does too, and so does keyboard focus on a control it describes. One bubble at a time, fixed to the
// viewport, so any scroll hides it. //
export function HintLayer({ className, children }) {
  const [tip, setTip] = useState(null);
  const timer = useRef(0);
  const shownFor = useRef(null);
  const placed = useRef(null); // where the "i" was when the bubble was placed again after Tab's scroll (#260 L32)

  const hide = useCallback(() => { clearTimeout(timer.current); shownFor.current = null; placed.current = null; setTip(null); }, []);
  const show = (el) => {
    clearTimeout(timer.current);
    shownFor.current = el;
    placed.current = null;
    const r = el.getBoundingClientRect();
    const half = Math.min(320, window.innerWidth - 16) / 2; // the bubble is at most 320 px wide: keep it on screen
    const below = r.top < 64; // no room above for two lines: show it under the "i"
    setTip({ text: el.dataset.hint, below, left: Math.max(8 + half, Math.min(window.innerWidth - 8 - half, r.left + r.width / 2)), top: below ? r.bottom + 6 : r.top - 6 });
  };

  useEffect(() => {
    if (!tip) return undefined;
    // a scroll's event comes after it: the one from Tab's own scroll finds the "i" where the bubble already is
    const onScroll = () => {
      const was = placed.current;
      const now = was && shownFor.current.getBoundingClientRect();
      if (!was || now.left !== was.left || now.top !== was.top) hide();
    };
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => document.removeEventListener("scroll", onScroll, { capture: true });
  }, [tip, hide]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const onClickCapture = (e) => {
    const el = e.target.closest(".hint-i");
    if (!el) return shownFor.current && hide();
    e.preventDefault(); // the "i" sits inside a label: never toggle its control
    e.stopPropagation();
    if (shownFor.current === el) return hide();
    show(el);
    timer.current = setTimeout(hide, TIP_MS);
  };
  const onPointerOver = (e) => {
    const el = e.pointerType !== "touch" && e.target.closest(".hint-i");
    if (!el) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => show(el), HOVER_MS);
  };
  const onPointerOut = (e) => { if (e.pointerType !== "touch" && e.target.closest(".hint-i")) hide(); };
  const onFocus = (e) => {
    const el = focusHint(e.currentTarget, e.target);
    if (el) show(el); else hide();
  };

  // Safari ignores scroll-padding when Tab moves the focus, so it could stay behind the head or the save bar; scrollIntoView obeys it (#256 C11). On the
  // key only, so a tap or a click never moves the page. Not for what is fixed or stuck: it shows already, and asking would move the page under it. Nor on Ctrl+Tab (another browser tab).
  const onKeyUp = (e) => {
    if (e.key !== "Tab" || e.ctrlKey || e.target.closest(".s-head, .dirty, .ed-tools, .dlg")) return;
    e.target.scrollIntoView({ block: "nearest" });
    // that scroll would close the bubble, and the browser's own, which comes while the key is still down, already has: open it (again) where the
    // "i" is now (#260 L32)
    const el = shownFor.current ?? focusHint(e.currentTarget, e.target);
    if (!el) return;
    show(el);
    placed.current = el.getBoundingClientRect();
  };

  return (
    <div className={className} onClickCapture={onClickCapture} onPointerOver={onPointerOver} onPointerOut={onPointerOut} onFocus={onFocus} onBlur={hide} onKeyUp={onKeyUp}>
      {children}
      {tip && <div className={`hint-tip${tip.below ? " below" : ""}`} aria-hidden="true" style={{ left: tip.left, top: tip.top }}>{tip.text}</div>}
    </div>
  );
}

// The sticky head of Settings and Analytics: the table's menu (`felt` / `onFelt`: TableMenu), back to the table, the page's name, then whatever
// the page adds, and the page's message (`notice`: { text, error }). //
export function PageHead({ title, onBack, felt, onFelt, notice, children }) {
  // --note-h: the message under the head makes it taller by as many lines as it wraps to; the scroll padding and the chart's column headings follow (#256 C11).
  // shortcut: measured at each render, not on a resize; a ResizeObserver if a rotated phone shows it
  const measure = (head) => head?.parentElement.style.setProperty("--note-h", `${head.querySelector(".s-note")?.offsetHeight ?? 0}px`);
  return (
    <header className="s-head" ref={measure}>
      <TableMenu felt={felt} onFelt={onFelt} />
      <button type="button" className="back" onClick={onBack}><svg aria-hidden="true" focusable="false"><use href="#i-back" /></svg><span>Table</span></button>
      <h1 className="s-title">{title}</h1>
      {children}
      {/* on the page before its words, or a screen reader does not hear them (#260) */}
      <div role="status" className="s-status">{notice && <div className={`s-note${notice.error ? " error" : ""}`}>{notice.text}</div>}</div>
    </header>
  );
}

// A section is a disclosure: its header (a button inside the h2) names it, sums up its values and marks unsaved changes. The body stays in the
// page (hidden) so the header's aria-controls always points at something. //
export function Section({ id, title, summary, dirty, open, onToggle, children }) {
  return (
    <section className="sec" id={`sec-${id}`}>
      <h2 className="sec-t">
        <button type="button" className="sec-h" id={`sec-${id}-h`} aria-expanded={open} aria-controls={`sec-${id}-b`} onClick={onToggle}>
          <span className="sec-n">{title}{dirty && <span className="sec-dot"><span className="sr-only">, unsaved changes</span></span>}</span>
          <span className="sec-s">{summary}</span>
          <svg className="chev" aria-hidden="true" focusable="false"><use href="#i-chevron" /></svg>
        </button>
      </h2>
      <div className="sec-b" id={`sec-${id}-b`} role="region" aria-labelledby={`sec-${id}-h`} hidden={!open}>{children}</div>
    </section>
  );
}

// A group heading (Shoe, Dealer ...). A group with nothing to show has no heading. //
export function Group({ title, children }) {
  const kids = [children].flat().filter(Boolean);
  return kids.length > 0 && <div className="grp"><h3>{title}</h3>{kids}</div>;
}

// A row: the setting's name and "i", and a group of controls: a radiogroup of options (`Radio`) unless `role` says otherwise. `className` is the
// group's ("seg", "felts", "accents", "chip-pick"); `layout` "look" keeps the name and the group on one line at every width, "block" stacks them.
// `note` is a line shown under the group and part of its description. //
export function Row({ id, label, hint, note, className = "seg", role = "radiogroup", layout, children }) {
  return (
    <div className={`rrow${layout ? ` ${layout}` : ""}`}>
      <span className="rl" id={`fl-${id}`}>{label}<HintI id={hintId(id)} text={hint} /></span>
      <HintText id={hintId(id)} text={hint} />
      <div role={role} aria-labelledby={`fl-${id}`} aria-describedby={describedBy(id, hint, note)} className={className} onKeyDown={role === "radiogroup" ? selectArrows : undefined}>{children}</div>
      <Note id={id} text={note} />
    </div>
  );
}

export const Radio = ({ checked, ...rest }) => <button type="button" role="radio" aria-checked={checked} {...rest} />;

// A real label around a native checkbox with the switch role. A switch that cannot change is `aria-disabled` (still focusable and described). //
export function Switch({ id, label, sub, hint, note, checked, disabled, onChange }) {
  return (
    <div className="swr">
      <label className={`sw${disabled ? " off" : ""}`}>
        <input type="checkbox" role="switch" checked={checked} aria-disabled={disabled || undefined} aria-describedby={describedBy(id, hint, note)}
          onChange={(e) => !disabled && onChange(e.target.checked)} />
        <span className="tx"><span>{label}<HintI id={hintId(id)} text={hint} /></span>{sub && <small>{sub}</small>}</span>
        <span className="tr" aria-hidden="true" />
      </label>
      <HintText id={hintId(id)} text={hint} />
      <Note id={id} text={note} />
    </div>
  );
}

// A range with its label, a live value and, optionally, named stops under the track (`stops`: [[value, name, position out of 1000]], `tail` the
// last name, `current` the name of the stop that is on). `disabled` greys it out (grey, never the accent): `aria-disabled`, so it stays focusable and
// described like a disabled switch, and a change is ignored. //
export function Slider({ id, label, sub, hint, min, max, step, value, text, onChange, stops, tail, current, disabled }) {
  return (
    <div className={`slider${disabled ? " off" : ""}`}>
      <div className="top-l">
        <span><label htmlFor={`in-${id}`}>{label}<HintI id={hintId(id)} text={hint} /></label>{sub && <small>{sub}</small>}</span>
        <output htmlFor={`in-${id}`}>{text}</output>
      </div>
      <HintText id={hintId(id)} text={hint} />
      <input id={`in-${id}`} type="range" min={min} max={max} step={step} value={value} aria-valuetext={text} aria-disabled={disabled || undefined} aria-describedby={hint ? hintId(id) : undefined}
        style={{ "--pct": `${((value - min) / (max - min)) * 100}%` }} onChange={(e) => !disabled && onChange(Number(e.target.value))} />
      {stops && (
        <div className="stops" aria-hidden="true">
          {stops.map(([v, name, at]) => <span key={v} className={`${at === 0 ? "first " : ""}${name === current ? "on" : ""}`} style={{ left: `${at / 10}%` }}>{name}</span>)}
          <span className="last" style={{ left: "100%" }}>{tail}</span>
        </div>
      )}
    </div>
  );
}
