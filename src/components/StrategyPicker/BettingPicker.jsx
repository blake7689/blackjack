import { useGameState } from "../../hooks/useGame";
import { usePlayer } from "../../hooks/usePlayer";
import { useBetting, useStrategies } from "../../hooks/useStrategies";
import { bettingChoices, planFor, sized, UNLOADED_PLAN } from "../../utils/strategy/betting";
import { strategyFor, UNLOADED } from "../../utils/strategy/recommend";
import { APP_SETTINGS, bettingNote, loadingWords } from "../../utils/ruleCatalog";
import { Radio, Row } from "../SettingsControls/Controls";

// The betting strategy's choice (#252), on /stats > Strategy. An id with no plan shows the playing strategy's own bets (or "None"), which is
// what it does (strategy/betting.js `bettingChoices`); while the list is loading, none.
export default function BettingPicker({ value, strategyId, help, suggest, onPick }) {
  const strategy = strategyFor(useStrategies(), strategyId);
  const plans = useBetting();
  const { all, status } = plans;
  const { betUnit, betCircle } = useGameState();
  const { player } = usePlayer();
  const { label, hint } = APP_SETTINGS.bettingId;
  const { options, chosen } = bettingChoices(strategy, all, value);
  const loading = planFor(plans, value) === UNLOADED_PLAN;
  const unknown = loading || (strategy === UNLOADED && chosen.id === "strategy"); // what is bet is not known yet
  return (
    <>
      <Row id="bettingId" label={label} hint={hint} note={unknown ? undefined : bettingNote(sized(chosen, betUnit), strategy, help, suggest, { balance: player?.credits + betCircle })} layout="picks">
        {options.map(({ id, name }) => <Radio key={id} checked={!loading && chosen.id === id} data-pick-betting={id} onClick={() => onPick(id)}><span>{name}</span></Radio>)}
      </Row>
      {status !== "loaded" && <p className="note" role="status">{loadingWords(status, "betting strategies")}</p>}
    </>
  );
}
