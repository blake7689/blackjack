import "./Charts.css";

// One headline figure, a term and its value inside a <dl className="tiles">. //
export default function StatTile({ label, wide, children }) {
  return (
    <div className={wide ? "tile wide" : "tile"}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}
