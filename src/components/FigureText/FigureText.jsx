// A move's odds figure (#15). An approximate one (Split ignores resplits, #250) shows "≈" and is read as "about": screen readers vary on the sign.
export default function FigureText({ text, approx }) {
  return approx ? <><span aria-hidden="true">≈</span><span className="sr-only">about </span>{text}</> : text;
}
