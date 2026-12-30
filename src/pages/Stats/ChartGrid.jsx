import { useRef, useState } from "react";
import ConfirmDialog from "../../components/SettingsControls/ConfirmDialog";
import { Radio, Row } from "../../components/SettingsControls/Controls";
import { selectArrows } from "../../components/SettingsControls/radioArrows";
import { describe } from "../../utils/strategy/advice";
import { INSURANCE, rulesFor } from "../../utils/strategy/deviations";
import { countRulesAt } from "../../utils/strategy/draft";
import { signedCount } from "../../utils/strategy/explain";
import CellPicker from "./CellPicker";
import { CODES, PAIR_ONLY } from "./codes";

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

// What a tap on a cell does: open it (the picker), set the picked move, or put the cell back to basic.
const TOOLS = [["open", "Open cell", "Open"], ...Object.entries(CODES).map(([code, { name }]) => [code, name]), ["reset", "Reset cell", "Reset"]];

// `basic` is what the strategy started from: the outline and both resets are measured against it. `countRules`: the player's list, null =
// the standard one.
export default function ChartGrid({ chart, basic, deviations, countRules, settings, onChange, onRules }) {
  const [tool, setTool] = useState("open");
  const [said, setSaid] = useState(""); // a painted cell, for a screen reader
  const [resetting, setResetting] = useState(null); // "chart" | "rules"
  const resetButton = useRef(null);
  const [shown, setShown] = useState("hard");
  const [at, setAt] = useState([0, 0]); // the grid's one tab stop: [row, column]
  const [asking, setAsking] = useState(null); // the cell whose picker is open
  const grid = useRef(null);
  const part = PARTS.find((p) => p.id === shown);
  const place = (row, column) => row.index * 10 + column;
  const differing = ({ rows: list }) => list.reduce((n, row) => n + UPS.filter((_, c) => chart[place(row, c)] !== basic[place(row, c)]).length, 0);
  const total = PARTS.reduce((n, p) => n + differing(p), 0);
  const rulesAt = (cell, index) => countRulesAt(cell, chart[index], deviations, settings, countRules, chart);
  // what the count does in a cell, in words. The player's own list can hold several that overlap, so say which wins.
  const lineOf = (rules) => (rules.length
    ? `Count rule${countRules != null && rules.length > 1 ? "s, first that fits" : ""}: ${rules.map((r) => r.text).join("; ")}` : "");
  const custom = typeof countRules === "string";
  const insured = rulesFor(countRules).standard.filter((r) => r.cell === INSURANCE.cell).map((r) => r.index).sort((a, b) => a - b)[0];
  const write = (index, code) => onChange(chart.slice(0, index) + code + chart.slice(index + 1));
  const tap = (cell, index) => {
    if (tool === "open") return setAsking({ cell, index });
    const code = tool === "reset" ? basic[index] : tool;
    write(index, code);
    setSaid(`${title(cell)} set to ${CODES[code].name}`);
  };

  const onKeyDown = (e) => {
    const step = ARROWS[e.key];
    let [r, c] = at;
    if (step) [r, c] = [within(r + step[0], part.rows.length - 1), within(c + step[1], 9)];
    else if (e.key === "Home") c = 0;
    else if (e.key === "End") c = 9;
    else return;
    e.preventDefault();
    const next = grid.current.querySelector(`[data-cell="${part.rows[r].key}v${UPS[c]}"]`);
    next.focus(); // its onFocus moves the tab stop
    next.scrollIntoView({ block: "nearest" }); // WebKit's focus() ignores scroll-padding, so the cell can stay under the head or the tools
  };

  return (
    <>
      <Row id="st-part" label="Chart">
        {PARTS.map((p) => (
          <Radio key={p.id} checked={shown === p.id} data-part={p.id} onClick={() => { setShown(p.id); setAt([0, 0]); if (p.id !== "pairs" && PAIR_ONLY.includes(tool)) setTool("open"); }}>
            <span>{p.name}</span> <small>{differing(p)} differ</small>
          </Radio>
        ))}
      </Row>
      <p className="note">Outlined cells differ from basic strategy for your current rules: {total} in all.</p>
      <ul className="ed-key" aria-label="Key">
        {Object.entries(CODES).map(([code, { short, name }]) => <li key={code} data-code={code}><b className="mv" data-short={short} aria-hidden="true" />{name}</li>)}
        <li><b className="mv ring" aria-hidden="true" />Outline: you changed it</li>
        {deviations && <li><b>+3</b>{custom ? "a count rule" : "another move"} at that count or more</li>}
        {deviations && <li><b>&lt;0</b>{custom ? "a count rule" : "another move"} under that count</li>}
      </ul>
      <div className="ed-chart">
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
                const rules = rulesAt(cell, place(row, c));
                return (
                  <div role="gridcell" key={up}>
                    <button type="button" className="cc" data-cell={cell} data-code={code} data-short={CODES[code].short} data-differs={differs || undefined} aria-haspopup={tool === "open" ? "dialog" : undefined}
                      data-count={rules.map((r) => r.mark.replace(/^<(?=-\d\d)/, "<\n")).join("\n") || undefined} /* "<-10" is wider than a cell at 320 px */
                      tabIndex={at[0] === r && at[1] === c ? 0 : -1}
                      aria-label={`${title(cell)}: ${CODES[code].name}${differs ? `. Changed from basic (${CODES[usual].name})` : ""}${rules.length ? `. ${lineOf(rules)}` : ""}`}
                      onFocus={() => setAt([r, c])}
                      onClick={(e) => { e.currentTarget.focus(); tap(cell, place(row, c)); }} /* WebKit does not focus on click; the code is drawn by CSS */ />
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        {/* under the grid and stuck to the screen's foot while the chart is on it: within a thumb's reach, whatever row is being set */}
        <div className="ed-tools">
          <p>{tool === "open" ? "Tap a cell to open it" : tool === "reset" ? "Tap cells to reset them" : `Tap cells: ${CODES[tool].name}`}</p>
          <div className="ed-pal" role="radiogroup" aria-label="Tapping a cell" onKeyDown={selectArrows}>
            {TOOLS.filter(([value]) => shown === "pairs" || !PAIR_ONLY.includes(value)).map(([value, name, text]) => (
              <Radio key={value} checked={tool === value} tabIndex={tool === value ? 0 : -1} data-tool={value} data-code={CODES[value] ? value : undefined} aria-label={name}
                onClick={(e) => { e.currentTarget.focus(); setTool(value); }}>
                {text ?? <b data-short={CODES[value].short} aria-hidden="true" />}
              </Radio>
            ))}
          </div>
        </div>
      </div>
      <span className="sr-only" aria-live="polite">{said}</span>
      {deviations && (
        <div className="ed-ins">
          <p className="note">{insured === undefined ? "Insurance is not in the chart, and has no count rule: it is never taken."
            : `Insurance is not in the chart: take it at count ${signedCount(insured)} or more.`}</p>
          <button type="button" className="btn" aria-haspopup="dialog" onClick={(e) => { e.currentTarget.focus(); setAsking({ cell: INSURANCE.cell }); }}>Insurance rule</button>
        </div>
      )}
      <div className="btn-row ed-reset">
        <button ref={resetButton} type="button" className="btn" aria-disabled={!total} onClick={() => total && setResetting("chart")}>Reset chart</button>
        {custom && <button type="button" className="btn" onClick={(e) => { e.currentTarget.focus(); setResetting("rules"); }}>Reset count rules</button>}
      </div>
      {resetting === "chart" && (
        <ConfirmDialog title="Reset the whole chart?" body={`Every changed cell (${total}) in Hard, Soft and Pairs goes back to basic strategy.${custom ? " Your count rules stay." : ""}`}
          safe="Keep my changes" danger="Reset chart" onSafe={() => setResetting(null)} onDanger={() => { setResetting(null); onChange(basic); }} />
      )}
      {resetting === "rules" && (
        <ConfirmDialog title="Reset the count rules?" body="Your count rules are replaced by the 22 standard ones, insurance included."
          safe="Keep my rules" danger="Reset rules" onSafe={() => setResetting(null)}
          onDanger={() => { setResetting(null); onRules(null); resetButton.current.focus(); }} /> /* this button goes with the list */
      )}
      {asking && (
        <CellPicker cell={asking.cell} chart={chart} deviations={deviations} countRules={countRules} settings={settings} onRules={onRules} onClose={() => setAsking(null)}
          {...(asking.cell === INSURANCE.cell ? { title: "Insurance" } : {
            title: title(asking.cell), code: chart[asking.index], basic: basic[asking.index], line: lineOf(rulesAt(asking.cell, asking.index)),
            onPick: (code) => { setAsking(null); write(asking.index, code); },
          })} />
      )}
    </>
  );
}
