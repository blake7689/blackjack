import "./Charts.css";

// A chart's figures as a table. The wrapper scrolls, so it takes focus and has a name. `rows`: arrays of cells, the first one names the row. //
export default function TableView({ label, head, rows }) {
  return (
    <details className="viz-table">
      <summary>Show as table</summary>
      <div className="viz-scroll" role="region" aria-label={label} tabIndex={0}>
        <table>
          <thead><tr>{head.map((name) => <th key={name} scope="col">{name}</th>)}</tr></thead>
          <tbody>
            {rows.map(([name, ...cells], row) => (
              <tr key={row}><th scope="row">{name}</th>{cells.map((cell, i) => <td key={i}>{cell}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
