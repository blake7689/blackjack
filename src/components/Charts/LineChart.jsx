import { useId, useState } from "react";
import TableView from "./TableView";
import "./Charts.css";

const sign = (v) => (v > 0 ? "up" : v < 0 ? "down" : "zero");
const MARKERS_UP_TO = 31; // more points than this: only the last one and the one being read get a dot

// One series over an even x axis, hand-made: the svg is a stretched 100x100 (strokes keep their width, all text stays in HTML). `money` colours what is above
// zero and below it with the diverging pair, grey on zero; else one accent line from 0 to `max`. The plot is a slider to the keyboard and screen readers:
// arrows, Home and End read one point after another; pointing or tapping reads the nearest one. `points`: [{ label, value }]; `of`: what the figure beside the title is of. //
export default function LineChart({ title, points, format, money = false, max, head, of }) {
  const [at, setAt] = useState(null);
  const id = useId();
  const values = points.map((p) => p.value);
  const low = Math.min(0, ...values);
  const high = max ?? Math.max(0, ...values);
  const last = points.length - 1;
  const x = (i) => (last ? (100 * i) / last : 50);
  const y = (v) => 100 - (100 * (v - low)) / (high - low || 1);
  const zero = y(0);
  const line = points.map((p, i) => `${i ? "L" : "M"}${x(i)} ${y(p.value)}`).join("");
  const tone = (v) => (money ? sign(v) : "series");
  const read = at ?? last;
  const marked = points.map((_, i) => i).filter((i) => points.length <= MARKERS_UP_TO || i === last || i === at);

  const move = (i) => setAt(Math.min(last, Math.max(0, i)));
  const seek = (e) => {
    const box = e.currentTarget.getBoundingClientRect();
    move(Math.round(((e.clientX - box.left) / (box.width || 1)) * last));
  };
  const onKeyDown = (e) => {
    if (e.key === "Escape") return setAt(null);
    const to = { ArrowLeft: read - 1, ArrowDown: read - 1, ArrowRight: read + 1, ArrowUp: read + 1, Home: 0, End: last }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    move(to);
  };

  return (
    <figure className="chart">
      <figcaption><span>{title}{of && ` · ${of}`}</span><b className="num">{format(points[last].value)}</b></figcaption>
      <div className="ln">
        <div className="ln-y num" aria-hidden="true"><span>{format(high)}</span><span>{format(low)}</span></div>
        <div className="ln-plot" role="slider" tabIndex={0} aria-label={title} aria-valuemin={0} aria-valuemax={last} aria-valuenow={read}
          aria-valuetext={`${points[read].label}: ${format(points[read].value)}`} onKeyDown={onKeyDown} onPointerDown={seek} onPointerMove={seek}
          onPointerLeave={(e) => { if (e.pointerType === "mouse") setAt(null); }} onFocus={() => setAt((i) => i ?? last)} onBlur={() => setAt(null)}>
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" focusable="false">
            <path className="ln-grid" d="M0 0H100M0 50H100M0 100H100" />
            <path className="ln-base" d={`M0 ${zero}H100`} />
            {money ? (
              <>
                <clipPath id={`${id}up`}><rect x="-5" y="-5" width="110" height={zero + 4.4} /></clipPath>
                <clipPath id={`${id}down`}><rect x="-5" y={zero + 0.6} width="110" height={104.4 - zero} /></clipPath>
                <path className="ln-line zero" d={line} />
                <path className="ln-line up" d={line} clipPath={`url(#${id}up)`} />
                <path className="ln-line down" d={line} clipPath={`url(#${id}down)`} />
              </>
            ) : <path className="ln-line series" d={line} />}
            {at !== null && <path className="ln-cross" d={`M${x(at)} 0V100`} />}
            {marked.map((i) => (
              <g key={i}>
                <path className="ln-ring" d={`M${x(i)} ${y(points[i].value)}h0`} />
                <path className={`ln-dot ${tone(points[i].value)}`} d={`M${x(i)} ${y(points[i].value)}h0`} />
              </g>
            ))}
          </svg>
          {at !== null && (
            <div className="viz-tip" aria-hidden="true" style={{ left: `${x(at)}%`, transform: `translateX(-${x(at)}%)` }}>
              <b className="num">{format(points[at].value)}</b> <span>{points[at].label}</span>
            </div>
          )}
        </div>
        <div className="ln-x" aria-hidden="true"><span>{points[0].label}</span>{last > 0 && <span>{points[last].label}</span>}</div>
      </div>
      <TableView label={`${title}, as a table`} head={head} rows={points.map((p) => [p.label, format(p.value)])} />
    </figure>
  );
}
