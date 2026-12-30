import { Fragment } from "react";
import { signed } from "../../utils/money";
import "./Charts.css";

// Money won or lost: the sign says which, the mark beside it colours it (the diverging pair; the text stays a text colour). //
export default function Net({ value }) {
  return (
    <span className="net num">
      <i className={value > 0 ? "up" : value < 0 ? "down" : "zero"} aria-hidden="true" />
      {/* one span, so the flex row keeps the amount whole; it may break after a thousands comma */}
      <span>{signed(value).split(",").map((part, i) => <Fragment key={i}>{i > 0 && <>,<wbr /></>}{part}</Fragment>)}</span>
    </span>
  );
}
