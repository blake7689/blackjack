import TableView from "./TableView";
import "./Charts.css";

// Labelled horizontal bars of shares (0-100). Each row shows its own figure; its tip (hover, tap or focus: CSS only) says what it is a share of. //
export default function BarRow({ title, rows, head }) {
  return (
    <figure className="chart">
      <figcaption><span>{title}</span></figcaption>
      <ul className="bars">
        {rows.map(({ label, share, detail }) => (
          <li key={label} tabIndex={0}>
            <span>{label}</span>
            <span className="bar-track" aria-hidden="true"><i style={{ width: `${share}%` }} /></span>
            <b className="num">{share}%</b>
            <span className="viz-tip">{detail}</span>
          </li>
        ))}
      </ul>
      <TableView label={`${title}, as a table`} head={head} rows={rows.map(({ label, share, detail }) => [label, detail, `${share}%`])} />
    </figure>
  );
}
