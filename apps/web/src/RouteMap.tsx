import { useEffect, useRef, useState } from "react";
import { LngLatBounds, Map as MlMap, setWorkerUrl, type GeoJSONSource } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
// MapLibre derives its worker URL from its own module URL, which bundling breaks
// ("Worker failed to load" in the production build). Point it at the emitted asset explicitly.
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";

setWorkerUrl(maplibreWorkerUrl);

// OpenFreeMap: free vector tiles, no API key (https://openfreemap.org). Only the viewport's tiles are
// requested from their servers; the GPX itself never leaves the browser.
const STYLE_URL = "https://tiles.openfreemap.org/styles/liberty";

interface Props {
  track: [number, number][];
}

export function RouteMap({ track }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<MlMap | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!el.current) return;
    let m: MlMap;
    try {
      m = new MlMap({ container: el.current, style: STYLE_URL, center: [106.8, -6.2], zoom: 5, attributionControl: { compact: true } });
    } catch (e) {
      setError(`Peta tidak bisa ditampilkan (WebGL?): ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    map.current = m;
    m.on("load", () => {
      m.addSource("route", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      m.addLayer({ id: "route", type: "line", source: "route", paint: { "line-color": "#2563eb", "line-width": 3.5 } });
      setLoaded(true);
    });
    return () => {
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
    const b = new LngLatBounds();
    for (const c of track) b.extend(c);
    m.fitBounds(b, { padding: 30, duration: 0 });
  }, [track, loaded]);

  if (error) return <p className="err">{error}</p>;
  return (
    <section className="card map-card">
      <div className="card-head">
        <h3>Peta rute</h3>
      </div>
      <div ref={el} className="map" data-testid="route-map" data-loaded={loaded ? "true" : "false"} />
    </section>
  );
}
