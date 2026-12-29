const STEP = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 };

// The arrows of a radiogroup: the next radio takes focus; true when one did.
export function radioArrows(e) {
  const radios = [...e.currentTarget.querySelectorAll('[role="radio"]')];
  const at = radios.indexOf(document.activeElement);
  if (!STEP[e.key] || at < 0) return false;
  e.preventDefault();
  radios[(at + STEP[e.key] + radios.length) % radios.length].focus();
  return true;
}
