import { useId, useRef } from "react";
import { createPortal } from "react-dom";
import { Radio } from "../../components/SettingsControls/Controls";
import "../../components/SettingsControls/Dialog.css";
import { useDialogFocus } from "../../hooks/useDialogFocus";
import { CODES } from "./codes";
import { radioArrows } from "./radioArrows";

// The nine chart letters for one cell (#3): the current one is checked and focused; picking closes. `rules` are the cell's count rules (#252).
export default function CellPicker({ title, code, basic, rules, onPick, onClose }) {
  const ref = useRef(null);
  const titleId = useId();
  const basicId = useId();
  const rulesId = useId();
  useDialogFocus(ref, onClose, '[aria-checked="true"]');

  return createPortal(
    <div className="dlg-overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} className="dlg cell-dlg" role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={rules.length ? `${basicId} ${rulesId}` : basicId}>
        <h2 id={titleId}>{title}</h2>
        <p id={basicId}>Basic strategy: {CODES[basic].name}</p>
        {rules.length > 0 && <p id={rulesId}>Count rule: {rules.map((r) => r.text).join("; ")}.</p>}
        <div className="seg moves" role="radiogroup" aria-labelledby={titleId} onKeyDown={radioArrows}>
          {Object.entries(CODES).map(([value, { short, name }]) => (
            <Radio key={value} checked={value === code} data-code={value} onClick={() => onPick(value)}><b aria-hidden="true" data-short={short} /><span>{name}</span></Radio>
          ))}
        </div>
        <div className="btn-row">
          {code !== basic && <button type="button" className="btn" onClick={() => onPick(basic)}>Reset to basic</button>}
          <button type="button" className="btn plain" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
