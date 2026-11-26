// Worker-safe GPX parsing: uses txml (pure JS), never DOMParser.
// Import the "txml/txml" subpath: the package root also re-exports a Node stream helper.
import { parse, type TNode } from "txml/txml";

export interface GpxPoint {
  lat: number;
  lon: number;
  /** Elevation in metres, if the file has it. */
  ele?: number;
  /** Cumulative distance in metres from the device (e.g. FIT wheel sensor / filtered stream), if present. */
  distM?: number;
  /** Timestamp (epoch ms) from `<time>`, for recorded rides. */
  time?: number;
  /** Power in watts from a power extension (`<power>`, `<PowerInWatts>`), if present. */
  powerW?: number;
}

export interface GpxParseResult {
  name?: string;
  points: GpxPoint[];
  /** Named waypoints (`<wpt>`) — candidate checkpoints. */
  waypoints: (GpxPoint & { name?: string })[];
  source: "trk" | "rte" | "fit";
  warnings: string[];
}
/** Same shape for any supported track format (GPX or FIT). */
export type TrackParseResult = GpxParseResult;

export interface GpxParseLimits {
  /** Max input size in characters. Guards against memory blow-ups. */
  maxChars: number;
  /** Max number of track/route points accepted. */
  maxPoints: number;
}

// Placeholder limits: tune after measuring real 1,500 km exports.
export const DEFAULT_GPX_LIMITS: GpxParseLimits = {
  maxChars: 100 * 1024 * 1024,
  maxPoints: 2_000_000,
};

export class GpxError extends Error {
  override readonly name = "GpxError";
}

const localName = (tag: string): string => {
  const i = tag.indexOf(":");
  return (i >= 0 ? tag.slice(i + 1) : tag).toLowerCase();
};

const elements = (nodes: (TNode | string)[]): TNode[] =>
  nodes.filter((n): n is TNode => typeof n !== "string");

function collect(nodes: (TNode | string)[], name: string, out: TNode[]): TNode[] {
  for (const n of elements(nodes)) {
    if (localName(n.tagName) === name) out.push(n);
    else collect(n.children, name, out);
  }
  return out;
}

function childText(node: TNode, name: string): string | undefined {
  const child = elements(node.children).find((c) => localName(c.tagName) === name);
  if (!child) return undefined;
  const text = child.children.filter((c): c is string => typeof c === "string").join("").trim();
  return text.length > 0 ? text : undefined;
}

const POWER_TAGS = new Set(["power", "powerinwatts"]);

/** Depth-first search for the first descendant whose local name is in `names`. */
function descendantText(node: TNode, names: Set<string>): string | undefined {
  for (const c of elements(node.children)) {
    if (names.has(localName(c.tagName))) {
      const t = c.children.filter((x): x is string => typeof x === "string").join("").trim();
      if (t.length > 0) return t;
    }
    const deeper = descendantText(c, names);
    if (deeper !== undefined) return deeper;
  }
  return undefined;
}

function toPoint(node: TNode, warnings: string[]): GpxPoint | null {
  const lat = Number(node.attributes["lat"]);
  const lon = Number(node.attributes["lon"]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    warnings.push(`Titik dengan koordinat invalid dilewati (lat=${String(node.attributes["lat"])}, lon=${String(node.attributes["lon"])})`);
    return null;
  }
  const p: GpxPoint = { lat, lon };
  const eleText = childText(node, "ele");
  const ele = eleText === undefined ? NaN : Number(eleText);
  if (Number.isFinite(ele)) p.ele = ele;
  const timeText = childText(node, "time");
  const time = timeText === undefined ? NaN : Date.parse(timeText);
  if (Number.isFinite(time)) p.time = time;
  const ext = elements(node.children).find((c) => localName(c.tagName) === "extensions");
  const powerText = ext ? descendantText(ext, POWER_TAGS) : undefined;
  const power = powerText === undefined ? NaN : Number(powerText);
  if (Number.isFinite(power) && power >= 0 && power < 3000) p.powerW = power;
  return p;
}

/** Parse a GPX document. Prefers track points; falls back to route points. */
export function parseGpx(xml: string, limits: GpxParseLimits = DEFAULT_GPX_LIMITS): GpxParseResult {
  if (xml.length > limits.maxChars) {
    throw new GpxError(`File terlalu besar (${xml.length} karakter, maksimum ${limits.maxChars}).`);
  }
  let doc: (TNode | string)[];
  try {
    doc = parse(xml, { keepComments: false });
  } catch (e) {
    throw new GpxError(`XML tidak bisa di-parse: ${e instanceof Error ? e.message : String(e)}`);
  }
  const gpx = collect(doc, "gpx", [])[0];
  if (!gpx) throw new GpxError("Bukan file GPX (tidak ada elemen <gpx>).");

  const warnings: string[] = [];
  let source: "trk" | "rte" = "trk";
  let rawPoints = collect(gpx.children, "trkpt", []);
  if (rawPoints.length === 0) {
    rawPoints = collect(gpx.children, "rtept", []);
    source = "rte";
  }
  if (rawPoints.length > limits.maxPoints) {
    throw new GpxError(`Terlalu banyak titik (${rawPoints.length}, maksimum ${limits.maxPoints}).`);
  }
  const points = rawPoints.map((p) => toPoint(p, warnings)).filter((p): p is GpxPoint => p !== null);
  if (points.length < 2) throw new GpxError("GPX butuh minimal 2 titik track/route yang valid.");

  const waypoints = collect(gpx.children, "wpt", [])
    .map((w) => {
      const p = toPoint(w, warnings);
      if (!p) return null;
      const name = childText(w, "name");
      return name === undefined ? p : { ...p, name };
    })
    .filter((w): w is GpxPoint & { name?: string } => w !== null);

  const missingEle = points.filter((p) => p.ele === undefined).length;
  if (missingEle > 0) warnings.push(`${missingEle} dari ${points.length} titik tidak punya elevasi.`);

  const meta = elements(gpx.children).find((c) => localName(c.tagName) === "metadata");
  const trk = collect(gpx.children, source, [])[0];
  const name = (meta && childText(meta, "name")) ?? (trk && childText(trk, "name"));

  return name === undefined
    ? { points, waypoints, source, warnings }
    : { name, points, waypoints, source, warnings };
}
