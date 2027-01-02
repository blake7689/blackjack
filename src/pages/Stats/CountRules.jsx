import { useEffect, useRef, useState } from "react";
import { differsAtH17, INSURANCE, rulesFor, ruleText, surrendersFirst } from "../../utils/strategy/deviations";
import { afterSurrender, isCovered, noRoom, removeRule, saveRule, storedAs, unusedRule } from "../../utils/strategy/draft";
import { signedCount } from "../../utils/strategy/explain";

const INDEXES = Array.from({ length: 41 }, (_, i) => i - 20);
const MOVES = { hit: "Hit", stand: "Stand", double: "Double", split: "Split", surrender: "Surrender", insurance: "Take insurance" };

const when = ({ index, below }) => (below ? `under ${signedCount(index)}` : `at ${signedCount(index)} or more`);
const words = (rule) => `${when(rule)}, ${MOVES[rule.action].toLowerCase()}`;

// One cell's count rules (#252), or the insurance rule: listed, added, changed and removed. `countRules` as the strategy holds it (null = the
// standard list); `onChange(text)` gets the whole list. `code` is the cell's letter in `chart`.
export default function CountRules({ cell, chart, code, countRules, settings, onChange }) {
  const insurance = cell === INSURANCE.cell;
  const moves = insurance ? ["insurance"] : ["hit", "stand", "double", ...(cell[0] === "p" ? ["split"] : []), "surrender"];
  const [form, setForm] = useState(null); // { old: the changed rule's stored text or null, was: as shown, index, below, action, error }
  const [said, setSaid] = useState("");
  const [refused, setRefused] = useState(""); // why a rule could not be removed
  const ref = useRef(null);
  const toFocus = useRef(null); // a selector, once the next render has it
  useEffect(() => {
    if (!toFocus.current) return;
    ref.current.querySelector(toFocus.current)?.focus();
    toFocus.current = null;
  });

  const { own, standard } = rulesFor(countRules, settings);
  const rules = [...own, ...surrendersFirst(standard)].filter((r) => r.cell === cell); // the order they are tried in
  // a pair that is not split also follows its hard total's
  const total = cell[0] === "p" && cell[1] !== "A" ? cell.replace(/^p(\d+)/, (_, n) => `h${n * 2}`) : null;
  const inherits = !!total && [...own, ...standard].some((r) => r.cell === total);
  const full = noRoom(countRules, cell, settings);
  const one = insurance && rules.length > 0;

  const open = (rule) => {
    toFocus.current = "select";
    setSaid("");
    setRefused("");
    setForm(rule
      ? { old: storedAs(rule), was: ruleText(rule), index: rule.index, below: !!rule.below, action: moves.includes(rule.action) ? rule.action : moves[0], error: "" }
      : { old: null, index: 3, below: false, action: moves[0], error: "" });
  };
  const opener = (old) => (old === null ? "[data-add]" : `[data-change="${old}"]`);
  const close = (focus) => {
    toFocus.current = focus;
    setForm(null);
  };
  const save = () => {
    const next = ruleText({ cell, index: form.index, below: form.below, action: form.action });
    if (next === form.was) return close(opener(form.old)); // nothing changed: the standard list is not written out
    const { error, countRules: saved, text } = saveRule(countRules, form.old, next, settings);
    if (error) return setForm({ ...form, error });
    onChange(saved);
    setSaid(`Rule saved: ${words(form)}`);
    close(opener(text));
  };
  const remove = (rule) => {
    const { error, countRules: saved } = removeRule(countRules, rule, settings);
    setRefused(error ?? "");
    if (error) return;
    onChange(saved);
    setSaid(`Rule removed: ${words(rule)}`);
    close("[data-add]");
  };
  const select = (label, key, options, read) => (
    <label>{label}
      <select value={form[key]} onChange={(e) => setForm({ ...form, [key]: read(e.target.value), error: "" })}>
        {options.map(([value, name]) => <option key={String(value)} value={value}>{name}</option>)}
      </select>
    </label>
  );

  return (
    <div className="rules" ref={ref}>
      {!insurance && <h3>Count rules</h3>}
      {rules.length > 0 && (
        <ul>
          {rules.map((rule, i) => {
            const text = storedAs(rule);
            const why = unusedRule(rule, cell, settings, chart) ?? (isCovered(rules, i, cell, settings, chart) ? "a rule above already covers it" : null);
            const after = rule.action !== "surrender" && standard.includes(rule) ? afterSurrender(cell, code, settings, countRules, chart) : "";
            return (
              <li key={text}>
                <span>{words(rule).replace(/^./, (c) => c.toUpperCase())}{after}{why && <small>Not used: {why}.</small>}</span>
                <button type="button" className="btn" data-change={text} aria-label={`Change rule: ${words(rule)}`} onClick={() => open(rule)}>Change</button>
                <button type="button" className="btn" aria-label={`Remove rule: ${words(rule)}`} onClick={() => remove(rule)}>Remove</button>
              </li>
            );
          })}
        </ul>
      )}
      {!rules.length && <p className="note">{insurance ? "No rule: insurance is never taken." : "No count rule of its own."}</p>}
      {inherits && <p className="note">A pair you don&apos;t split also follows the rules of hard {total.slice(1).split("v")[0]}.</p>}
      {rules.length > 1 && <p className="note">The first rule that fits is played.</p>}
      {differsAtH17(cell) && <p className="note">Changes here are for tables like yours: the dealer {settings.dealerHitsSoft17 ? "hits" : "stands on"} soft 17.</p>}
      {refused && <p className="ferr" role="alert">{refused}</p>}
      {form ? (
        <div className="rule-form" role="group" aria-label={form.old === null ? "New count rule" : "Change count rule"}>
          {select("Count", "index", INDEXES.map((n) => [n, signedCount(n)]), Number)}
          {!insurance && select("Applies", "below", [[false, "or more"], [true, "under"]], (v) => v === "true")}
          {!insurance && select("Move", "action", moves.map((m) => [m, MOVES[m]]), String)}
          {form.error && <p className="ferr" role="alert">{form.error}</p>}
          <div className="btn-row">
            <button type="button" className="btn primary" onClick={save}>Save rule</button>
            <button type="button" className="btn plain" onClick={() => close(opener(form.old))}>Cancel rule</button>
          </div>
        </div>
      ) : !one && (
        <>
          <button type="button" className="btn" data-add aria-disabled={!!full} onClick={() => !full && open(null)}>Add count rule</button>
          {full && <p className="note">{full}</p>}
        </>
      )}
      {!insurance && <p className="note">If a rule&apos;s move isn&apos;t possible, the next rule or the chart decides.</p>}
      <span className="sr-only" aria-live="polite">{said}</span>
    </div>
  );
}
