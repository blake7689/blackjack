// Betting strategies (#252): how much to bet, chosen apart from how to play. Pure. A plan is { id, name, unit, maxBet, steps, onWin, onLoss,
// atEnd, count }: `unit` whole money, `maxBet` the most per spot, `steps` "1,3,2,6" units, onWin / onLoss "first" | "next" | "back" | "stay" (a push
// always stays), `atEnd` what "next" does on the last step, `count` five multipliers "1,1,2,4,8" for true count <=1, 2, 3, 4, >=5, or null.
// The setting `bettingId` is "strategy" (no plan: the playing strategy's own betRamp), a preset's id or a saved plan's GUID.
// The presets (#260, `scales`) hold their sizes in units (`unit` 1), and `sized` gives them money: one unit is about 1% of the balance.

// No plan: the playing strategy's own bet ramp, named for what that does.
export const matchOf = ({ name, betRamp }) => ({ id: "strategy", name: betRamp ? `${name}'${/s$/i.test(name) ? "" : "s"} own bets` : "None" });

const preset = (id, name, maxBet, steps, onWin, onLoss, atEnd, count = null) => ({ id, name, unit: 1, maxBet, steps, onWin, onLoss, atEnd, count, scales: true });
export const PRESETS = [
  preset("flat", "Flat", 1, "1", "stay", "stay", "stay"),
  preset("count", "Count spread", 8, "1", "stay", "stay", "stay", "1,1,2,4,8"),
  preset("martingale", "Martingale", 32, "1,2,4,8,16,32", "first", "next", "first"),
  preset("paroli", "Paroli", 4, "1,2,4", "next", "first", "first"),
  preset("1326", "1-3-2-6", 6, "1,3,2,6", "next", "first", "first"),
];

// A preset in money for this unit (0 = not worked out yet = 1); a saved plan, or no plan, is returned untouched.
export const sized = (plan, unit) => (plan?.scales ? { ...plan, unit: unit || 1, maxBet: plan.maxBet * (unit || 1), scales: false } : plan);

const UNITS = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000, 20000, 25000];
// 1% of the balance, rounded down the ladder.
export const unitFor = (balance) => UNITS.findLast((unit) => unit * 100 <= balance) ?? 1;
// The held unit stays while it is 0.5% to 2% of the balance, so it does not move with every round.
export const nextUnit = (held, balance) => (held && held * 200 >= balance && held * 50 <= balance ? held : unitFor(balance));

// Stands in for a saved plan whose list has not arrived (#238), as UNLOADED does for a strategy: it suggests no bet, and its step never moves.
export const UNLOADED_PLAN = preset("unloaded", "", 1, "1", "stay", "stay", "stay");

// The plan an id stands for in a store of them ({ all, status }, usePlayerItems): null, no plan, for "strategy" and for one that is not there.
export const planFor = ({ all, status }, id) => all.find((p) => p.id === id) ?? (status === "loaded" || id === "strategy" ? null : UNLOADED_PLAN);

// The built-in deviations' own ramp bets exactly as this preset does, so it has no entry of its own: the preset is shown as the choice.
const SAME_AS = { "basic-dev": "count" };

// The plan the suggested bet goes by: the chosen one, else the preset that stands for this strategy's ramp, else none (its own betRamp).
export const planInForce = (plan, strategy) => plan ?? PRESETS.find((p) => p.id === SAME_AS[strategy.id]) ?? null;

// The betting choices with this strategy, and the one that `value` (the bettingId setting) stands for. An id with no plan is "strategy".
export function bettingChoices(strategy, plans, value) {
  const same = SAME_AS[strategy.id];
  const options = same ? plans : [matchOf(strategy), ...plans];
  return { options, chosen: options.find((p) => p.id === value) ?? options.find((p) => p.id === (same ?? "strategy")) };
}

export const STEP_MOVES = ["first", "next", "back", "stay"];
export const END_MOVES = ["first", "stay"];
const STEPS = /^[1-9]\d{0,2}(,[1-9]\d{0,2}){0,9}$/;
const COUNT_UNITS = /^\d{1,3}(,\d{1,3}){4}$/;
const MAX_UNIT = 99999;
const MAX_PLAN_BET = 1e6;

const whole = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;

// A plan as the API takes it: what the server sends, a saved simulator run and a kept draft are all checked against this.
export const validPlan = (p) => !!p && typeof p.name === "string" && whole(p.unit, 1, MAX_UNIT) && whole(p.maxBet, p.unit, MAX_PLAN_BET)
  && typeof p.steps === "string" && STEPS.test(p.steps) && STEP_MOVES.includes(p.onWin) && STEP_MOVES.includes(p.onLoss) && END_MOVES.includes(p.atEnd)
  && ((p.count ?? null) === null || (typeof p.count === "string" && COUNT_UNITS.test(p.count)));

// The known fields of a valid plan, without its id.
export const cleanPlan = ({ name, unit, maxBet, steps, onWin, onLoss, atEnd, count }) => ({
  name: name.slice(0, 40), unit, maxBet, steps, onWin, onLoss, atEnd, count: count ?? null,
});

// Which of the five count figures a true count takes: 1 or less, 2, 3, 4, 5 or more.
export const countBand = (tc) => Math.min(4, Math.max(0, tc - 1));

// The bet per spot the plan asks for at `step` and true count `tc`, before the balance has its say. 0 = sit out.
export function planBet({ unit, maxBet, steps, count }, step, tc) {
  const units = steps.split(",");
  const times = count ? Number(count.split(",")[countBand(tc)]) : 1;
  return Math.min(maxBet, unit * Number(units[Math.min(step, units.length - 1)]) * times);
}

// The step after a settled round that netted `net` over all spots. No plan, or a push: unchanged.
export function nextStep(plan, step, net) {
  if (!plan || net === 0) return step;
  const last = plan.steps.split(",").length - 1;
  const move = net > 0 ? plan.onWin : plan.onLoss;
  if (move === "first") return 0;
  if (move === "back") return Math.max(0, step - 1);
  if (move === "stay") return step;
  if (step < last) return step + 1;
  return plan.atEnd === "first" ? 0 : last;
}

// The smallest bet the plan makes (sitting out aside); null when it sits every count out.
export function smallestBet({ unit, maxBet, steps, count }) {
  const times = count ? count.split(",").map(Number).filter((n) => n > 0) : [1];
  return times.length ? Math.min(maxBet, unit * Math.min(...steps.split(",").map(Number)) * Math.min(...times)) : null;
}

// Whether two plans (or null) bet the same way: a rename, or a list loaded again, is no change.
const betsAs = (p) => p && JSON.stringify([!!p.scales, p.unit, p.maxBet, p.steps, p.onWin, p.onLoss, p.atEnd, p.count ?? null]); // a preset's figures are units, a saved plan's money
export const samePlan = (a, b) => betsAs(a) === betsAs(b);

// ---- the editor's working copy: a plan's fields as its inputs hold them ----

const DEFAULT_UNITS = "1,1,2,4,8";

export const planOf = ({ id, name, unit, maxBet, steps, onWin, onLoss, atEnd, byCount, count }) => ({
  id, name: name.trim(), unit: Number(unit), maxBet: Number(maxBet), steps: steps.trim().replace(/\s*,\s*/g, ","), onWin, onLoss, atEnd,
  count: byCount ? count.join(",") : null,
});

// `base` is the record as last saved (or opened): the draft is dirty while its record differs.
export function planDraftOf({ id, name, unit, maxBet, steps, onWin, onLoss, atEnd, count, updatedAt }, exists) {
  const draft = {
    id, name, unit: String(unit), maxBet: String(maxBet), steps, onWin, onLoss, atEnd, byCount: count != null, count: (count ?? DEFAULT_UNITS).split(","),
    exists, ...(updatedAt && { updatedAt }), error: "", note: "",
  };
  return { ...draft, base: JSON.stringify(planOf(draft)) };
}

export const isPlanDirty = (draft) => !!draft && JSON.stringify(planOf(draft)) !== draft.base;

export const planInvalid = (draft) => Object.values(planProblems(draft)).some(Boolean);

// Which of the editor's fields can't be saved.
export function planProblems(draft) {
  const { steps } = planOf(draft);
  const unit = /^\d{1,5}$/.test(draft.unit) && Number(draft.unit) >= 1;
  return {
    unit: !unit,
    maxBet: !(/^\d{1,7}$/.test(draft.maxBet) && whole(Number(draft.maxBet), unit ? Number(draft.unit) : 1, MAX_PLAN_BET)),
    steps: !STEPS.test(steps),
    count: draft.byCount && !draft.count.every((n) => /^\d{1,3}$/.test(n)),
  };
}
