import type { RunOutput } from "../sim.worker";
import { fmtClock, fmtDuration, makeWhen, zoneOf } from "../time";

interface Props {
  out: RunOutput;
  routeName: string;
  startLocal: string;
  timeZone: string;
}

function csvCell(v: string | number): string {
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function buildPacingCsv(out: RunOutput, routeName: string, startLocal: string, timeZone: string): string {
  const tz = zoneOf(timeZone);
  const when = makeWhen(startLocal, timeZone);
  const base = out.scenarios.base;
  const opt = out.scenarios.optimistic;
  const cons = out.scenarios.conservative;

  const lines: string[][] = [
    ["Ultra Race Simulator — Rencana Pacing"],
    ["Rute", routeName],
    ["Jarak (km)", (out.distanceM / 1000).toFixed(1)],
    ["Tanjakan (m)", String(Math.round(out.ascentM))],
    ["Rata-rata gowes (km/j)", base.avgMovingSpeedKmh.toFixed(1)],
    ["Time zone", tz],
    ["Start", startLocal || "-"],
    ...(out.sunAtStart
      ? [
          ["Terbit", fmtClock(out.sunAtStart.sunriseMs, timeZone)],
          ["Terbenam", fmtClock(out.sunAtStart.sunsetMs, timeZone)],
        ]
      : []),
    [],
    ["Ringkasan Skenario", "Total", "Finish", "Gowes", "Stop Pendek", "Tidur", "Malam"],
    [
      "Optimistis",
      fmtDuration(opt.totalTimeS),
      when(opt.totalTimeS),
      fmtDuration(opt.movingTimeS),
      fmtDuration(opt.stopTimeS),
      `${fmtDuration(opt.sleepTimeS)} (${opt.sleepCount}x)`,
      fmtDuration(opt.nightMovingS),
    ],
    [
      "Perkiraan",
      fmtDuration(base.totalTimeS),
      when(base.totalTimeS),
      fmtDuration(base.movingTimeS),
      fmtDuration(base.stopTimeS),
      `${fmtDuration(base.sleepTimeS)} (${base.sleepCount}x)`,
      fmtDuration(base.nightMovingS),
    ],
    [
      "Konservatif",
      fmtDuration(cons.totalTimeS),
      when(cons.totalTimeS),
      fmtDuration(cons.movingTimeS),
      fmtDuration(cons.stopTimeS),
      `${fmtDuration(cons.sleepTimeS)} (${cons.sleepCount}x)`,
      fmtDuration(cons.nightMovingS),
    ],
  ];

  if (out.sleeps.length > 0) {
    lines.push([], ["Rencana Tidur (Perkiraan)", "Km", "Mulai", "Durasi"]);
    out.sleeps.forEach((s, i) => {
      lines.push([`Tidur ${i + 1}`, (s.distM / 1000).toFixed(1), when(s.startElapsedS), fmtDuration(s.durationS)]);
    });
  }

  if (out.checkpoints.length > 0) {
    lines.push([], ["Checkpoint", "Km", "Tiba Optimistis", "Tiba Perkiraan", "Tiba Konservatif", "Cutoff", "Status Perkiraan"]);
    for (const cp of out.checkpoints) {
      lines.push([
        cp.name,
        (cp.distM / 1000).toFixed(1),
        when(cp.arrivalS.optimistic),
        when(cp.arrivalS.base),
        when(cp.arrivalS.conservative),
        cp.cutoffElapsedS === undefined ? "-" : when(cp.cutoffElapsedS),
        cp.status.base === "none" ? "-" : cp.status.base.toUpperCase(),
      ]);
    }
  }

  lines.push([], ["Estimasi Tiba (per 50 km)", "Optimistis", "Perkiraan", "Konservatif", "Gelap?"]);
  const last = out.marks[out.marks.length - 1];
  for (const m of out.marks) {
    if (m !== last && Math.round(m.distM / 1000) % 50 !== 0) continue;
    lines.push([
      `${(m.distM / 1000).toFixed(m === last ? 1 : 0)} km`,
      when(m.elapsedS.optimistic),
      when(m.elapsedS.base),
      when(m.elapsedS.conservative),
      m.night ? "malam" : "",
    ]);
  }

  return lines.map((row) => row.map(csvCell).join(",")).join("\n");
}

function downloadCsv(filename: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function PacingExport({ out, routeName, startLocal, timeZone }: Props) {
  const safeName = routeName.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-|-$/g, "").toLowerCase() || "rute";

  return (
    <div className="pacing-actions no-print">
      <button
        type="button"
        className="btn-subtle"
        onClick={() => downloadCsv(`${safeName}-pacing.csv`, buildPacingCsv(out, routeName, startLocal, timeZone))}
      >
        Export CSV
      </button>
      <button type="button" className="btn-subtle" onClick={() => window.print()}>
        Cetak / PDF
      </button>
    </div>
  );
}
