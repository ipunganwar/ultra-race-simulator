import { useEffect, useMemo, useRef, useState } from "react";
import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import type { CutoffStatus, SleepEvent } from "@urs/engine";
import type { CheckpointPin, Profile } from "./sim.worker";

interface Props {
  profile: Profile;
  onHoverCoord?: (coord: [number, number] | null) => void;
  checkpointPins?: CheckpointPin[];
  sleeps?: SleepEvent[];
}

const CP_COLOR: Record<CutoffStatus, string> = {
  miss: "#dc2626",
  tight: "#d97706",
  ok: "#16a34a",
  none: "#0284c7",
};

interface TelemetryPoint {
  km: number;
  ele: number;
  speedKmh: number;
  powerW: number;
  night: boolean;
}

function isDarkTheme(): boolean {
  const explicit = document.documentElement.getAttribute("data-theme");
  if (explicit === "dark") return true;
  if (explicit === "light") return false;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
}

/**
 * Centered moving average for display smoothing of noisy per-100m speed/power series.
 * Keeps the curve legible on 100–1000+ km routes without changing the underlying simulation.
 */
function smoothSeries(values: number[], halfWindow: number): number[] {
  const n = values.length;
  if (halfWindow <= 0 || n < 3) return values;
  const out = new Array<number>(n);
  let sum = 0;
  let count = 0;
  // Seed initial window [0 .. min(n-1, halfWindow)]
  const initEnd = Math.min(n - 1, halfWindow);
  for (let i = 0; i <= initEnd; i++) {
    sum += values[i] ?? 0;
    count++;
  }
  for (let i = 0; i < n; i++) {
    out[i] = sum / count;
    const addIdx = i + halfWindow + 1;
    if (addIdx < n) {
      sum += values[addIdx] ?? 0;
      count++;
    }
    const remIdx = i - halfWindow;
    if (remIdx >= 0) {
      sum -= values[remIdx] ?? 0;
      count--;
    }
  }
  return out;
}

/** Elevation profile with smoothed per-segment speed and power (base scenario). uPlot = canvas, fine for thousands of points. */
export function ElevationChart({ profile, onHoverCoord, checkpointPins = [], sleeps = [] }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const plotRef = useRef<uPlot | null>(null);
  const hoverCb = useRef(onHoverCoord);
  hoverCb.current = onHoverCoord;
  const markersRef = useRef({ checkpointPins, sleeps });
  markersRef.current = { checkpointPins, sleeps };

  const [dark, setDark] = useState(isDarkTheme);
  const [hovered, setHovered] = useState<TelemetryPoint | null>(null);
  const [zoomed, setZoomed] = useState(false);
  const [visible, setVisible] = useState({ ele: true, speed: true, power: false, night: true });
  const visibleRef = useRef(visible);
  visibleRef.current = visible;

  // Adaptive display smoothing window (~1–2.5 km depending on total route length).
  const smoothed = useMemo(() => {
    const n = profile.km.length;
    if (n < 5) return { speed: profile.speedKmh, power: profile.powerW };
    const totalKm = (profile.km[n - 1] ?? 0) - (profile.km[0] ?? 0);
    const targetWindowKm = totalKm < 80 ? 0.6 : totalKm < 250 ? 1.5 : 2.5;
    const avgStepKm = totalKm / Math.max(1, n - 1);
    const halfWindow = avgStepKm > 0 ? Math.max(1, Math.min(25, Math.round(targetWindowKm / avgStepKm / 2))) : 0;
    return {
      speed: smoothSeries(profile.speedKmh, halfWindow),
      power: smoothSeries(profile.powerW, halfWindow),
    };
  }, [profile]);

  // Track both manual data-theme toggles and OS color-scheme changes.
  useEffect(() => {
    const sync = () => setDark(isDarkTheme());
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    mq?.addEventListener("change", sync);
    const mo = new MutationObserver(sync);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => {
      mq?.removeEventListener("change", sync);
      mo.disconnect();
    };
  }, []);

  useEffect(() => {
    const node = el.current;
    if (!node || profile.km.length < 2) return;
    const axisStroke = dark ? "#94a3b8" : "#475569";
    const gridStroke = dark ? "rgba(148,163,184,0.14)" : "rgba(15,23,42,0.08)";
    const fullMin = profile.km[0] ?? 0;
    const fullMax = profile.km[profile.km.length - 1] ?? 1;

    const maxEle = Math.max(...profile.ele);
    const minEle = Math.min(...profile.ele);
    const eleCeil = Math.max(50, Math.ceil((maxEle * 1.08) / 50) * 50);
    const eleFloor = Math.min(0, Math.floor(minEle / 50) * 50);
    const nightBand = profile.night.map((n) => (n ? eleCeil : null));

    const v = visibleRef.current;
    const opts: uPlot.Options = {
      width: Math.max(240, node.clientWidth),
      height: node.clientWidth < 500 ? 220 : 280,
      legend: { show: false },
      cursor: {
        drag: { x: true, y: false, uni: 50 },
      },
      scales: {
        x: { time: false },
        m: { range: () => [eleFloor, eleCeil] },
        kmh: { range: (_u, _min, max) => [0, Math.max(10, Math.ceil((max * 1.12) / 5) * 5)] },
        w: { range: (_u, _min, max) => [0, Math.max(50, Math.ceil((max * 1.12) / 20) * 20)] },
      },
      series: [
        { label: "km" },
        {
          label: "Elevasi (m)",
          scale: "m",
          show: v.ele,
          stroke: dark ? "#94a3b8" : "#64748b",
          fill: dark ? "rgba(148,163,184,0.22)" : "rgba(100,116,139,0.18)",
          width: 1.5,
        },
        {
          label: "Speed (km/h)",
          scale: "kmh",
          show: v.speed,
          stroke: dark ? "#60a5fa" : "#2563eb",
          width: 1.5,
        },
        {
          label: "Power (W)",
          scale: "w",
          show: v.power,
          stroke: "#f59e0b",
          width: 1.4,
        },
        {
          label: "Malam",
          scale: "m",
          show: v.night,
          stroke: "rgba(30,41,90,0)",
          fill: dark ? "rgba(99,102,241,0.24)" : "rgba(30,41,90,0.14)",
          width: 0,
          points: { show: false },
        },
      ],
      axes: [
        { label: "km", stroke: axisStroke, grid: { stroke: gridStroke } },
        { scale: "m", label: "m", stroke: axisStroke, grid: { stroke: gridStroke } },
        { scale: "kmh", side: 1, label: "km/h", show: v.speed, stroke: dark ? "#60a5fa" : "#2563eb", grid: { show: false } },
        { scale: "w", side: 1, label: "W", show: v.power, stroke: "#f59e0b", grid: { show: false } },
      ],
      hooks: {
        draw: [
          (u) => {
            const { checkpointPins: cps, sleeps: sls } = markersRef.current;
            if (cps.length === 0 && sls.length === 0) return;
            const ctx = u.ctx;
            const top = u.bbox.top;
            const bottom = top + u.bbox.height;
            const left = u.bbox.left;
            const right = left + u.bbox.width;
            const dpr = window.devicePixelRatio || 1;
            ctx.save();
            ctx.font = `600 ${Math.round(10 * dpr)}px system-ui, sans-serif`;
            ctx.textAlign = "center";

            for (let i = 0; i < sls.length; i++) {
              const s = sls[i];
              if (!s) continue;
              const x = u.valToPos(s.distM / 1000, "x", true);
              if (x < left || x > right) continue;
              ctx.strokeStyle = "rgba(124, 58, 237, 0.75)";
              ctx.lineWidth = 1.5 * dpr;
              ctx.setLineDash([4 * dpr, 3 * dpr]);
              ctx.beginPath();
              ctx.moveTo(x, top);
              ctx.lineTo(x, bottom);
              ctx.stroke();
              ctx.setLineDash([]);
              ctx.fillStyle = "#7c3aed";
              ctx.fillText(`Z${i + 1}`, x, top + 12 * dpr);
            }

            for (const cp of cps) {
              const x = u.valToPos(cp.km, "x", true);
              if (x < left || x > right) continue;
              const col = CP_COLOR[cp.status];
              ctx.strokeStyle = col;
              ctx.lineWidth = 1.25 * dpr;
              ctx.setLineDash([3 * dpr, 3 * dpr]);
              ctx.beginPath();
              ctx.moveTo(x, top);
              ctx.lineTo(x, bottom);
              ctx.stroke();
              ctx.setLineDash([]);
              ctx.fillStyle = col;
              ctx.fillText(cp.name.slice(0, 10), x, bottom - 6 * dpr);
            }
            ctx.restore();
          },
        ],
        setScale: [
          (u, key) => {
            if (key !== "x") return;
            const sMin = u.scales.x?.min ?? fullMin;
            const sMax = u.scales.x?.max ?? fullMax;
            setZoomed(sMin > fullMin + 0.05 || sMax < fullMax - 0.05);
          },
        ],
        setCursor: [
          (u) => {
            const idx = u.cursor.idx;
            if (idx == null || idx < 0 || idx >= profile.km.length) {
              setHovered(null);
              hoverCb.current?.(null);
              return;
            }
            const km = profile.km[idx] ?? 0;
            const ele = profile.ele[idx] ?? 0;
            const speedKmh = profile.speedKmh[idx] ?? 0;
            const powerW = profile.powerW[idx] ?? 0;
            const night = Boolean(profile.night[idx]);
            setHovered({ km, ele, speedKmh, powerW, night });
            const lon = profile.lon[idx];
            const lat = profile.lat[idx];
            if (lon !== undefined && lat !== undefined) hoverCb.current?.([lon, lat]);
          },
        ],
      },
    };
    const data: uPlot.AlignedData = [profile.km, profile.ele, smoothed.speed, smoothed.power, nightBand];
    const plot = new uPlot(opts, data, node);
    plotRef.current = plot;
    setZoomed(false);
    const ro = new ResizeObserver(() => {
      const w = Math.max(240, node.clientWidth);
      plot.setSize({ width: w, height: w < 500 ? 220 : 280 });
    });
    ro.observe(node);
    return () => {
      ro.disconnect();
      plot.destroy();
      plotRef.current = null;
      hoverCb.current?.(null);
    };
  }, [profile, smoothed, dark, visible.speed, visible.power, checkpointPins, sleeps]);

  function toggleSeries(key: keyof typeof visible, seriesIdx: number): void {
    setVisible((prev) => {
      const next = !prev[key];
      if (key !== "speed" && key !== "power") {
        plotRef.current?.setSeries(seriesIdx, { show: next });
      }
      return { ...prev, [key]: next };
    });
  }

  function resetZoom(): void {
    const plot = plotRef.current;
    if (!plot || profile.km.length < 2) return;
    plot.setScale("x", { min: profile.km[0] ?? 0, max: profile.km[profile.km.length - 1] ?? 1 });
  }

  const nightPoints = profile.night.filter(Boolean).length;
  return (
    <section className="card chart-card">
      <div className="card-head chart-head">
        <h3>Profil elevasi &amp; kecepatan</h3>
        <div className="series-toggles" role="group" aria-label="Tampilkan seri grafik">
          {zoomed && (
            <button type="button" className="btn-subtle" onClick={resetZoom}>
              Reset zoom
            </button>
          )}
          <button type="button" className={visible.ele ? "series-pill active ele" : "series-pill"} aria-pressed={visible.ele} onClick={() => toggleSeries("ele", 1)}>
            Elevasi
          </button>
          <button type="button" className={visible.speed ? "series-pill active speed" : "series-pill"} aria-pressed={visible.speed} onClick={() => toggleSeries("speed", 2)}>
            Speed
          </button>
          <button type="button" className={visible.power ? "series-pill active power" : "series-pill"} aria-pressed={visible.power} onClick={() => toggleSeries("power", 3)}>
            Power
          </button>
          {nightPoints > 0 && (
            <button type="button" className={visible.night ? "series-pill active night" : "series-pill"} aria-pressed={visible.night} onClick={() => toggleSeries("night", 4)}>
              Malam
            </button>
          )}
        </div>
      </div>

      <div className="telemetry-hud" aria-live="off">
        {hovered ? (
          <>
            <span className="hud-item">
              <span className="hud-label">Jarak</span>
              <strong>{hovered.km.toFixed(1)} km</strong>
            </span>
            <span className="hud-item">
              <span className="hud-label">Elevasi</span>
              <strong>{Math.round(hovered.ele)} m</strong>
            </span>
            <span className="hud-item">
              <span className="hud-label">Speed</span>
              <strong>{hovered.speedKmh.toFixed(1)} km/j</strong>
            </span>
            <span className="hud-item">
              <span className="hud-label">Power</span>
              <strong>{Math.round(hovered.powerW)} W</strong>
            </span>
            {hovered.night && <span className="night-badge">malam</span>}
          </>
        ) : (
          <span className="hint">Arahkan kursor untuk telemetri &amp; posisi peta · seret di grafik untuk zoom.</span>
        )}
      </div>

      <div ref={el} className="chart" data-testid="elevation-chart" data-night-points={nightPoints} />
    </section>
  );
}
