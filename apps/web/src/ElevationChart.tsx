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
    const opts: uPlot.Options = {
      width: Math.max(300, node.clientWidth),
      height: 280,
      scales: { x: { time: false }, m: {}, kmh: {}, w: {} },
      series: [
        { label: "km", value: (_u, v) => (v == null ? "-" : v.toFixed(1)) },
        { label: "Elevasi (m)", scale: "m", stroke: "#6b7280", fill: "rgba(107,114,128,0.15)", width: 1, value: (_u, v) => (v == null ? "-" : v.toFixed(0)) },
        { label: "Speed (km/h)", scale: "kmh", stroke: "#2563eb", width: 1, value: (_u, v) => (v == null ? "-" : v.toFixed(1)) },
        { label: "Power (W)", scale: "w", stroke: "#d97706", width: 1, show: false, value: (_u, v) => (v == null ? "-" : v.toFixed(0)) },
      ],
      axes: [
        { label: "km" },
        { scale: "m", label: "m" },
        { scale: "kmh", side: 1, label: "km/h", grid: { show: false } },
      ],
    };
    const data: uPlot.AlignedData = [profile.km, profile.ele, profile.speedKmh, profile.powerW];
    const plot = new uPlot(opts, data, node);
    const ro = new ResizeObserver(() => plot.setSize({ width: Math.max(300, node.clientWidth), height: 280 }));
    ro.observe(node);
    return () => {
      ro.disconnect();
      plot.destroy();
    };
  }, [profile]);

  return <div ref={el} className="chart" data-testid="elevation-chart" />;
}
