import "./Charts.css";

// One headline figure, a term and its value inside a <dl className="tiles">. //
export default function StatTile({ label, children }) {
  return (
    <div className="tile">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}
