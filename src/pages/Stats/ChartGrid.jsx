import { useRef, useState } from "react";
import { Radio, Row } from "../../components/SettingsControls/Controls";
import { describe } from "../../utils/strategy/advice";
import CellPicker from "./CellPicker";
import { CODES } from "./codes";

// The 340-letter chart (charts.js) as three grids against the dealer's 2-10 and ace (#3). `index` is the row's place in the string.
const UPS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "A"];
const rows = (from, list) => list.map(([key, label], i) => ({ index: from + i, key, label }));
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const PARTS = [
  { id: "hard", name: "Hard", rows: rows(0, range(5, 20).map((n) => [`h${n}`, `${n}`])) },
  { id: "soft", name: "Soft", rows: rows(16, range(13, 20).map((n) => [`s${n}`, `${n}`])) },
  { id: "pairs", name: "Pairs", rows: rows(24, [...range(2, 10), "A"].map((n) => [`p${n}`, `${n},${n}`])) },
];
const ARROWS = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
const within = (n, max) => Math.min(max, Math.max(0, n));
const title = (cell) => describe(cell, "hard ").replace(/^./, (c) => c.toUpperCase());

export default function ChartGrid({ chart, basic, onChange }) {
  const [shown, setShown] = useState("hard");
  const [at, setAt] = useState([0, 0]); // the grid's one tab stop: [row, column]
  const [asking, setAsking] = useState(null); // the cell whose picker is open
  const grid = useRef(null);
  const part = PARTS.find((p) => p.id === shown);
  const place = (row, column) => row.index * 10 + column;
  const differing = ({ rows: list }) => list.reduce((n, row) => n + UPS.filter((_, c) => chart[place(row, c)] !== basic[place(row, c)]).length, 0);
  const total = PARTS.reduce((n, p) => n + differing(p), 0);

  const onKeyDown = (e) => {
    const step = ARROWS[e.key];
    let [r, c] = at;
    if (step) [r, c] = [within(r + step[0], part.rows.length - 1), within(c + step[1], 9)];
    else if (e.key === "Home") c = 0;
    else if (e.key === "End") c = 9;
    else return;
    e.preventDefault();
    grid.current.querySelector(`[data-cell="${part.rows[r].key}v${UPS[c]}"]`).focus(); // its onFocus moves the tab stop
  };

  return (
    <>
      <Row id="st-part" label="Chart">
        {PARTS.map((p) => (
          <Radio key={p.id} checked={shown === p.id} data-part={p.id} onClick={() => { setShown(p.id); setAt([0, 0]); }}>
            <span>{p.name}</span> <small>{differing(p)} differ</small>
          </Radio>
        ))}
      </Row>
      <p className="note">Outlined cells differ from basic strategy for your current rules: {total} in all.</p>
      <div className="chart" role="grid" aria-label={`${part.name} hands against the dealer's card`} ref={grid} onKeyDown={onKeyDown}>
        <div className="cr" role="row">
          <span role="columnheader"><span className="sr-only">Your hand</span></span>
          {UPS.map((up) => <span key={up} role="columnheader">{up}</span>)}
        </div>
        {part.rows.map((row, r) => (
          <div className="cr" role="row" key={row.key}>
            <span role="rowheader">{row.label}</span>
            {UPS.map((up, c) => {
              const code = chart[place(row, c)];
              const usual = basic[place(row, c)];
              const differs = code !== usual;
              const cell = `${row.key}v${up}`;
              return (
                <div role="gridcell" key={up}>
                  <button type="button" className="cc" data-cell={cell} data-code={code} data-short={CODES[code].short} data-differs={differs || undefined} aria-haspopup="dialog"
                    tabIndex={at[0] === r && at[1] === c ? 0 : -1}
                    aria-label={`${title(cell)}: ${CODES[code].name}${differs ? `. Differs from basic (${CODES[usual].name})` : ""}`}
                    onFocus={() => setAt([r, c])}
                    onClick={(e) => { e.currentTarget.focus(); setAsking({ cell, index: place(row, c) }); }} /* WebKit does not focus on click; the code is drawn by CSS */ />
                </div>
              );
            })}
          </div>
        ))}
      </div>
      {asking && (
        <CellPicker title={title(asking.cell)} code={chart[asking.index]} basic={basic[asking.index]} onClose={() => setAsking(null)}
          onPick={(code) => { setAsking(null); onChange(chart.slice(0, asking.index) + code + chart.slice(asking.index + 1)); }} />
      )}
    </>
  );
}
