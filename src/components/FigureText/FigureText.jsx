// A move's figure (#15, #252). An approximate one (Split ignores resplits, #250) shows "≈" and is read as "about": screen readers vary on the
// sign. `after` is only read out ("42% to win"); `unit` shows where there is room and is always read (Dock.css).
export default function FigureText({ text, approx, after, unit }) {
  return (
    <>
      {approx && <><span aria-hidden="true">≈</span><span className="sr-only">about </span></>}
      {text}
      {unit && <span className="unit">{unit}</span>}
      {after && <span className="sr-only">{after}</span>}
    </>
  );
}
