import type { RouteMeta } from "./storage";

interface Props {
  routes: RouteMeta[];
  currentId: string | null;
  onOpen: (id: string) => void;
  onDelete: (id: string) => void;
}

const dateFmt = new Intl.DateTimeFormat("id-ID", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

export function RouteList({ routes, currentId, onOpen, onDelete }: Props) {
  if (routes.length === 0) return null;
  return (
    <details className="routes" open data-testid="route-list">
      <summary>Rute tersimpan ({routes.length})</summary>
      <table className="num">
        <thead>
          <tr>
            <th>Nama file</th>
            <th>Format</th>
            <th>Km</th>
            <th>Terakhir dibuka</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {routes.map((r) => (
            <tr key={r.id} data-testid="route-row" className={r.id === currentId ? "current" : undefined}>
              <td title={r.id}>{r.name}</td>
              <td>{r.format.toUpperCase()}</td>
              <td>{r.distanceKm === undefined ? "-" : r.distanceKm.toFixed(1)}</td>
              <td>{dateFmt.format(new Date(r.openedAt))}</td>
              <td>
                {r.id === currentId ? (
                  <b>dibuka</b>
                ) : (
                  <button type="button" onClick={() => onOpen(r.id)}>
                    Buka
                  </button>
                )}{" "}
                <button
                  type="button"
                  onClick={() => {
                    if (window.confirm(`Hapus rute "${r.name}" beserta plan-nya dari browser ini?`)) onDelete(r.id);
                  }}
                >
                  Hapus
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="hint">Rute dikenali dari hash isi file: upload file yang sama lagi akan membuka plan-nya.</p>
    </details>
  );
}
