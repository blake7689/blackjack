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

// The same, and the radio it lands on is picked, unless that one is dimmed.
export function selectArrows(e) {
  if (radioArrows(e) && document.activeElement.getAttribute("aria-disabled") !== "true") document.activeElement.click();
}
