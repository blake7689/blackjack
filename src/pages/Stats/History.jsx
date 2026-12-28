import { useCallback, useId, useState } from "react";
import Net from "../../components/Charts/Net";
import { cents } from "../../utils/blackjackLogic";
import { money } from "../../utils/money";
import { getRounds } from "../../utils/playerEngine";
import { decisionText, groupByShoe, insuranceNet, netOf, NOT_KEPT, readDetail, RESULT_TAGS, timeLabel } from "../../utils/stats";
import "../../components/Playerhand/PlayerHand.css"; // the table's result tags (.tag)
import Loadable from "./Loadable";

const PAGE = 50;

function Tag({ result }) {
  const tag = RESULT_TAGS.get(result);
  return tag ? <span className={`tag ${tag[0]}`}>{tag[1]}</span> : null;
}

// One round: cards, a tag per hand and the net; it opens to each hand's cards and graded choices. //
function Round({ round }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const { dealer, hands } = readDetail(round.detail);
  const insurance = insuranceNet(round.detail);
  return (
    <li className="rnd">
      <button type="button" className="rnd-h" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}>
        <span className="rnd-cards">{hands.map((h) => h.cards.join(" ")).join(" · ")} vs {dealer.join(" ")}</span>
        <Net value={netOf(round)} />
        <span className="rnd-tags">
          {hands.map((h, i) => <Tag key={i} result={h.result} />)}
          {insurance !== 0 && <span className="rnd-ins">Insurance {insurance > 0 ? "won" : "lost"} {money(insurance)}</span>}
        </span>
      </button>
      <div className="rnd-b" id={id} hidden={!open}>
        {open && hands.map((hand, i) => (
          <div key={i} className="rnd-hand">
            <b>{round.spots > 1 && `Spot ${hand.spot + 1}, `}Hand {i + 1}: {hand.cards.join(" ")}</b>
            {hand.decisions.length > 0
              ? <ul>{hand.decisions.map((d, n) => <li key={n}>{decisionText(d)}</li>)}</ul>
              : <p>No decisions</p>}
          </div>
        ))}
      </div>
    </li>
  );
}

function Shoe({ rounds, partial }) {
  const presets = [...new Set(rounds.map((r) => r.preset).filter(Boolean))].join(", ");
  const decks = rounds.map((r) => readDetail(r.detail).decks).find(Boolean);
  return (
    <div className="shoe-grp">
      <h3>{timeLabel(rounds[0].createdAt)}</h3>
      <p className="shoe-sum">
        <span>{rounds.length} round{rounds.length === 1 ? "" : "s"}</span>
        <Net value={cents(rounds.reduce((sum, r) => sum + netOf(r), 0))} />
        {presets && <span>{presets}</span>}
        {decks && <span>{decks} deck{decks === 1 ? "" : "s"}</span>}
        {partial && <span>so far (more of this shoe may follow)</span>}
      </p>
      <ul className="rnds">{rounds.map((r) => <Round key={r.id} round={r} />)}</ul>
    </div>
  );
}

// The pages fetched so far, grouped by shoe; `first` is the section's own load. //
function Shoes({ first }) {
  const [{ items, nextBefore }, setPages] = useState(first);
  const [more, setMore] = useState(null); // "loading" | "failed"
  const loadMore = async () => {
    if (more === "loading") return;
    setMore("loading");
    try {
      const page = await getRounds({ ...first.query, limit: PAGE, before: nextBefore });
      setPages((p) => ({ items: [...p.items, ...page.items], nextBefore: page.nextBefore }));
      setMore(null);
    } catch {
      setMore("failed");
    }
  };
  // The next page is older, so only the shoe of the oldest round shown can go on there.
  const oldest = items.at(-1).shoeId;
  return (
    <>
      {groupByShoe(items).map((rounds) => <Shoe key={rounds[0].id} rounds={rounds} partial={!!nextBefore && rounds[0].shoeId === oldest} />)}
      {more === "failed" && <p className="st-err" role="alert">Couldn&apos;t load more rounds.</p>}
      {nextBefore && <button type="button" className="btn more" aria-disabled={more === "loading"} onClick={loadMore}>Load more</button>}
      <p className="note">{NOT_KEPT}</p>
    </>
  );
}

export default function History({ scope }) {
  const load = useCallback(async (stale) => {
    const query = await scope(stale);
    return query ? { ...(await getRounds({ ...query, limit: PAGE })), query } : { items: [] };
  }, [scope]);
  return (
    <Loadable load={load} isEmpty={({ items }) => items.length === 0}>
      {(first) => <Shoes first={first} />}
    </Loadable>
  );
}
