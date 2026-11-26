import { useCallback, useEffect, useRef, useState } from "react";
import { LngLatBounds, Map as MlMap, Popup, setWorkerUrl, type GeoJSONSource } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
// MapLibre derives its worker URL from its own module URL, which bundling breaks
// ("Worker failed to load" in the production build). Point it at the emitted asset explicitly.
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import type { SleepEvent } from "@urs/engine";
import type { CheckpointPin } from "./sim.worker";

setWorkerUrl(maplibreWorkerUrl);

// OpenFreeMap: free vector tiles, no API key (https://openfreemap.org). Only the viewport's tiles are
// requested from their servers; the GPX itself never leaves the browser.
const STYLE_URL = "https://tiles.openfreemap.org/styles/liberty";

interface Props {
  track: [number, number][];
  hoverCoord?: [number, number] | null;
  checkpointPins?: CheckpointPin[];
  sleeps?: SleepEvent[];
}

export function RouteMap({ track, hoverCoord = null, checkpointPins = [], sleeps = [] }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<MlMap | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fitTrack = useCallback((m: MlMap, coords: [number, number][], animate = false) => {
    if (coords.length < 2) return;
    const b = new LngLatBounds();
    for (const c of coords) b.extend(c);
    m.fitBounds(b, { padding: 32, duration: animate ? 350 : 0 });
  }, []);

  useEffect(() => {
    if (!el.current) return;
    let m: MlMap;
    try {
      m = new MlMap({
        container: el.current,
        style: STYLE_URL,
        center: [106.8, -6.2],
        zoom: 5,
        renderWorldCopies: false,
        attributionControl: { compact: true },
      });
    } catch (e) {
      setError(`Peta tidak bisa ditampilkan (WebGL?): ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    map.current = m;
    const ro = new ResizeObserver(() => m.resize());
    ro.observe(el.current);
    m.on("load", () => {
      m.addSource("route", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      m.addLayer({ id: "route-casing", type: "line", source: "route", paint: { "line-color": "#ffffff", "line-width": 6, "line-opacity": 0.7 } });
      m.addLayer({ id: "route", type: "line", source: "route", paint: { "line-color": "#2563eb", "line-width": 3.5 } });

      // Predicted sleep locations (violet pins)
      m.addSource("sleeps", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      m.addLayer({
        id: "sleep-pins",
        type: "circle",
        source: "sleeps",
        paint: {
          "circle-radius": 7,
          "circle-color": "#7c3aed",
          "circle-stroke-width": 2,
          "circle-stroke-color": "#ffffff",
        },
      });

      // Checkpoints (color-coded by cutoff status)
      m.addSource("checkpoints", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      m.addLayer({
        id: "cp-pins",
        type: "circle",
        source: "checkpoints",
        paint: {
          "circle-radius": 6.5,
          "circle-color": [
            "match",
            ["get", "status"],
            "miss", "#dc2626",
            "tight", "#d97706",
            "ok", "#16a34a",
            "#0284c7",
          ],
          "circle-stroke-width": 2,
          "circle-stroke-color": "#ffffff",
        },
      });

      const popup = new Popup({ closeButton: false, closeOnClick: false, offset: 10 });
      for (const layerId of ["cp-pins", "sleep-pins"] as const) {
        m.on("mouseenter", layerId, (e) => {
          m.getCanvas().style.cursor = "pointer";
          const f = e.features?.[0];
          const geom = f?.geometry;
          const label = typeof f?.properties?.label === "string" ? f.properties.label : "";
          if (geom?.type === "Point" && label) {
            popup.setLngLat(geom.coordinates as [number, number]).setText(label).addTo(m);
          }
        });
        m.on("mouseleave", layerId, () => {
          m.getCanvas().style.cursor = "";
          popup.remove();
        });
      }

      // Live hover point synced with elevation chart
      m.addSource("hover-point", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      m.addLayer({
        id: "hover-point-halo",
        type: "circle",
        source: "hover-point",
        paint: { "circle-radius": 11, "circle-color": "#2563eb", "circle-opacity": 0.25 },
      });
      m.addLayer({
        id: "hover-point-dot",
        type: "circle",
        source: "hover-point",
        paint: { "circle-radius": 5.5, "circle-color": "#2563eb", "circle-stroke-width": 2.5, "circle-stroke-color": "#ffffff" },
      });
      m.resize();
      setLoaded(true);
    });
    return () => {
      ro.disconnect();
      m.remove();
      map.current = null;
      setLoaded(false);
    };
  }, []);

  useEffect(() => {
    const m = map.current;
    if (!m || !loaded || track.length < 2) return;
    const src = m.getSource<GeoJSONSource>("route");
    src?.setData({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: track } });
    fitTrack(m, track, false);
  }, [track, loaded, fitTrack]);

  useEffect(() => {
    const m = map.current;
    if (!m || !loaded) return;
    const cpSrc = m.getSource<GeoJSONSource>("checkpoints");
    cpSrc?.setData({
      type: "FeatureCollection",
      features: checkpointPins.map((cp) => ({
        type: "Feature",
        properties: { label: `${cp.name} (km ${cp.km})`, status: cp.status },
        geometry: { type: "Point", coordinates: cp.coord },
      })),
    });
    const slSrc = m.getSource<GeoJSONSource>("sleeps");
    slSrc?.setData({
      type: "FeatureCollection",
      features: sleeps.map((s, i) => ({
        type: "Feature",
        properties: { label: `Tidur ${i + 1} (km ${Math.round(s.distM / 1000)})` },
        geometry: { type: "Point", coordinates: [s.lon, s.lat] },
      })),
    });
  }, [checkpointPins, sleeps, loaded]);

  useEffect(() => {
    const m = map.current;
    if (!m || !loaded) return;
    const src = m.getSource<GeoJSONSource>("hover-point");
    if (!src) return;
    src.setData(
      hoverCoord
        ? { type: "Feature", properties: {}, geometry: { type: "Point", coordinates: hoverCoord } }
        : { type: "FeatureCollection", features: [] },
    );
  }, [hoverCoord, loaded]);

  if (error) return <p className="err">{error}</p>;
  return (
    <section className="card map-card">
      <div className="card-head">
        <h3>Peta rute</h3>
        <div className="map-head-right">
          {checkpointPins.length > 0 && (
            <span className="map-legend-item">
              <span className="dot cp-dot" /> {checkpointPins.length} CP
            </span>
          )}
          {sleeps.length > 0 && (
            <span className="map-legend-item">
              <span className="dot sleep" /> {sleeps.length} tidur
            </span>
          )}
          {loaded && track.length >= 2 && (
            <button type="button" className="btn-subtle" onClick={() => map.current && fitTrack(map.current, track, true)}>
              Fokus rute
            </button>
          )}
        </div>
      </div>
      <div ref={el} className="map" data-testid="route-map" data-loaded={loaded ? "true" : "false"} />
    </section>
  );
}
