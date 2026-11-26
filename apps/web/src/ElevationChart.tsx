import { useEffect, useRef } from "react";
import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import type { Profile } from "./sim.worker";

interface Props {
  profile: Profile;
}

/** Elevation profile with per-segment speed and power (base scenario). uPlot = canvas, fine for thousands of points. */
export function ElevationChart({ profile }: Props) {
  const el = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const node = el.current;
    if (!node || profile.km.length < 2) return;
    const isDark = window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
    const axisStroke = isDark ? "#94a3b8" : "#475569";
    const gridStroke = isDark ? "rgba(148,163,184,0.14)" : "rgba(15,23,42,0.08)";

    // Night shading: a filled band at the top of the elevation scale wherever the base scenario rides in the dark.
    const maxEle = Math.max(...profile.ele);
    const minEle = Math.min(...profile.ele);
    const nightBand = profile.night.map((n) => (n ? maxEle + Math.max(10, (maxEle - minEle) * 0.05) : null));
    const opts: uPlot.Options = {
      width: Math.max(300, node.clientWidth),
      height: 280,
      scales: { x: { time: false }, m: {}, kmh: {}, w: {} },
      series: [
        { label: "km", value: (_u, v) => (v == null ? "-" : v.toFixed(1)) },
        {
          label: "Elevasi (m)",
          scale: "m",
          stroke: isDark ? "#94a3b8" : "#64748b",
          fill: isDark ? "rgba(148,163,184,0.18)" : "rgba(100,116,139,0.15)",
          width: 1.5,
          value: (_u, v) => (v == null ? "-" : v.toFixed(0)),
        },
        {
          label: "Speed (km/h)",
          scale: "kmh",
          stroke: isDark ? "#60a5fa" : "#2563eb",
          width: 1.5,
          value: (_u, v) => (v == null ? "-" : v.toFixed(1)),
        },
        {
          label: "Power (W)",
          scale: "w",
          stroke: "#d97706",
          width: 1.5,
          show: false,
          value: (_u, v) => (v == null ? "-" : v.toFixed(0)),
        },
        {
          label: "Malam",
          scale: "m",
          stroke: "rgba(30,41,90,0)",
          fill: isDark ? "rgba(99,102,241,0.22)" : "rgba(30,41,90,0.14)",
          width: 0,
          points: { show: false },
          value: (_u, v) => (v == null ? "" : "gelap"),
        },
      ],
      axes: [
        { label: "km", stroke: axisStroke, grid: { stroke: gridStroke } },
        { scale: "m", label: "m", stroke: axisStroke, grid: { stroke: gridStroke } },
        { scale: "kmh", side: 1, label: "km/h", stroke: axisStroke, grid: { show: false } },
      ],
    };
    const data: uPlot.AlignedData = [profile.km, profile.ele, profile.speedKmh, profile.powerW, nightBand];
    const plot = new uPlot(opts, data, node);
    const ro = new ResizeObserver(() => plot.setSize({ width: Math.max(300, node.clientWidth), height: 280 }));
    ro.observe(node);
    return () => {
      ro.disconnect();
      plot.destroy();
    };
  }, [profile]);

  const nightPoints = profile.night.filter(Boolean).length;
  return (
    <section className="card chart-card">
      <div className="card-head">
        <h3>Profil elevasi &amp; kecepatan</h3>
      </div>
      <div ref={el} className="chart" data-testid="elevation-chart" data-night-points={nightPoints} />
    </section>
  );
}
