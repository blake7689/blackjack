import { useBetting, useStrategies } from "../../hooks/useStrategies";
import { bettingChoices } from "../../utils/strategy/betting";
import { APP_SETTINGS, bettingNote } from "../../utils/ruleCatalog";
import { Radio, Row } from "../SettingsControls/Controls";

// The betting strategy's choice (#252), on /stats > Strategy. An id with no plan shows the playing strategy's own bets (or "None"), which is
// what it does (strategy/betting.js `bettingChoices`).
export default function BettingPicker({ value, strategyId, help, suggest, onPick }) {
  const strategies = useStrategies().all;
  const { all, status } = useBetting();
  const { label, hint } = APP_SETTINGS.bettingId;
  const strategy = strategies.find((s) => s.id === strategyId) ?? strategies[0];
  const { options, chosen } = bettingChoices(strategy, all, value);
  return (
    <>
      <Row id="bettingId" label={label} hint={hint} note={bettingNote(chosen, strategy, help, suggest)} layout="picks">
        {options.map(({ id, name }) => <Radio key={id} checked={chosen.id === id} data-pick-betting={id} onClick={() => onPick(id)}><span>{name}</span></Radio>)}
      </Row>
      {status !== "loaded" && <p className="note" role="status">{status === "loading" ? "Loading your betting strategies..." : "Couldn't load your betting strategies. Trying again."}</p>}
    </>
  );
}
