// The strategy editor's working copy (#3): a record's fields, with the bet ramp split into what its inputs hold.
const DEFAULT_RAMP = "25:1,1,2,4,8";

// What a save sends.
export const recordOf = ({ id, name, chart, deviations, bet, unit, units }) => ({ id, name: name.trim(), chart, deviations, betRamp: bet ? `${unit}:${units.join(",")}` : null });

// `base` is the record as last saved (or opened): the draft is dirty while its record differs.
export const isDirty = (draft) => !!draft && JSON.stringify(recordOf(draft)) !== draft.base;

export function draftOf({ id, name, chart, deviations, betRamp }, exists) {
  const [unit, units] = (betRamp ?? DEFAULT_RAMP).split(":");
  const draft = { id, name, chart, deviations, bet: betRamp != null, unit, units: units.split(","), exists, busy: false, error: "", note: "" };
  return { ...draft, base: JSON.stringify(recordOf(draft)) };
}

export const rampInvalid = ({ bet, unit, units }) => bet && !(/^\d{1,5}$/.test(unit) && Number(unit) >= 1 && units.every((u) => /^\d{1,3}$/.test(u)));

// "<name> copy" in at most 40 UTF-16 units (what the server counts): the name is cut to 35, never ending on half a surrogate pair.
export const copyName = (name) => `${name.trim().slice(0, 35).replace(/[\uD800-\uDBFF]$/, "")} copy`;
