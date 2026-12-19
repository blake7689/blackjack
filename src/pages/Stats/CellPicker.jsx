import { useId, useRef } from "react";
import { createPortal } from "react-dom";
import { Radio } from "../../components/SettingsControls/Controls";
import "../../components/SettingsControls/Dialog.css";
import { useDialogFocus } from "../../hooks/useDialogFocus";
import { CODES } from "./codes";

const STEP = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 };

// The nine chart letters for one cell (#3): the current one is checked and focused; picking closes.
export default function CellPicker({ title, code, basic, onPick, onClose }) {
  const ref = useRef(null);
  const titleId = useId();
  const basicId = useId();
  useDialogFocus(ref, onClose, '[aria-checked="true"]');
  const arrows = (e) => {
    const radios = [...e.currentTarget.querySelectorAll('[role="radio"]')];
    const at = radios.indexOf(document.activeElement);
    if (!STEP[e.key] || at < 0) return;
    e.preventDefault();
    radios[(at + STEP[e.key] + radios.length) % radios.length].focus();
  };

  return createPortal(
    <div className="dlg-overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} className="dlg cell-dlg" role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={basicId}>
        <h2 id={titleId}>{title}</h2>
        <p id={basicId}>Basic strategy: {CODES[basic].name}</p>
        <div className="seg moves" role="radiogroup" aria-labelledby={titleId} onKeyDown={arrows}>
          {Object.entries(CODES).map(([value, { short, name }]) => (
            <Radio key={value} checked={value === code} data-code={value} onClick={() => onPick(value)}><b aria-hidden="true" data-short={short} /><span>{name}</span></Radio>
          ))}
        </div>
        <button type="button" className="btn plain" onClick={onClose}>Cancel</button>
      </div>
    </div>,
    document.body,
  );
}
