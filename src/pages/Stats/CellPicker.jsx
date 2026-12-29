import { useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Radio } from "../../components/SettingsControls/Controls";
import { radioArrows } from "../../components/SettingsControls/radioArrows";
import "../../components/SettingsControls/Dialog.css";
import { useDialogFocus } from "../../hooks/useDialogFocus";
import { CODES, PAIR_ONLY } from "./codes";
import CountRules from "./CountRules";

// One cell (#3): the chart letters this hand can take (the current one is checked and focused; picking closes) and the cell's count rules (#252), which
// apply as they are saved. `line` says in words what the count does here. With no `code` it is the insurance rule alone.
export default function CellPicker({ title, cell, chart, code, basic, line, deviations, countRules, settings, onRules, onPick, onClose }) {
  const ref = useRef(null);
  const titleId = useId();
  const basicId = useId();
  const rulesId = useId();
  const [opened] = useState(countRules);
  useDialogFocus(ref, onClose, code ? '[aria-checked="true"]' : "button");

  return createPortal(
    <div className="dlg-overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} className="dlg cell-dlg" role="dialog" aria-modal="true" aria-labelledby={titleId}
        aria-describedby={[code && basicId, line && rulesId].filter(Boolean).join(" ") || undefined}>
        <h2 id={titleId}>{title}</h2>
        {code && <p id={basicId}>Basic strategy: {CODES[basic].name}</p>}
        {line && <p id={rulesId}>{line}.</p>}
        {code && (
          <div className="seg moves" role="radiogroup" aria-labelledby={titleId} onKeyDown={radioArrows}>
            {Object.entries(CODES).filter(([value]) => cell[0] === "p" || value === code || !PAIR_ONLY.includes(value)).map(([value, { short, name }]) => (
              <Radio key={value} checked={value === code} data-code={value} onClick={() => onPick(value)}><b aria-hidden="true" data-short={short} /><span>{name}</span></Radio>
            ))}
          </div>
        )}
        {deviations
          ? <CountRules cell={cell} chart={chart} code={code} countRules={countRules} settings={settings} onChange={onRules} />
          : <p className="note">Count rules are off for this strategy. Turn on Deviations, above the chart, to use them.</p>}
        <div className="btn-row">
          {code !== basic && <button type="button" className="btn" onClick={() => onPick(basic)}>Reset to basic</button>}
          <button type="button" className="btn plain" onClick={onClose}>{countRules === opened ? "Cancel" : "Done"}</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
