import { isFit, parseFit } from "./fit";
import { parseGpx, type TrackParseResult } from "./gpx";

// The engine compiles without DOM/Node libs; these Web APIs exist in browsers, workers and Node ≥ 19.
const web = globalThis as unknown as {
  TextDecoder: new (label: string) => { decode(b: Uint8Array): string };
  crypto: { subtle: { digest(alg: string, data: Uint8Array): Promise<ArrayBuffer> } };
};

export type RouteFormat = "gpx" | "fit";

export const detectRouteFormat = (bytes: Uint8Array): RouteFormat => (isFit(bytes) ? "fit" : "gpx");

/** Parse GPX or FIT by content (not by file extension). */
export function parseRouteFile(bytes: Uint8Array): TrackParseResult & { format: RouteFormat } {
  if (isFit(bytes)) return { ...parseFit(bytes), format: "fit" };
  return { ...parseGpx(new web.TextDecoder("utf-8").decode(bytes)), format: "gpx" };
}

/**
 * Stable route id: SHA-256 of the exact file bytes (first 64 bits, hex). Same file → same id, on any
 * device. A re-export of the "same" route (new timestamp/metadata) is a different route — by design,
 * since we cannot tell edits from metadata changes without parsing heuristics.
 */
export async function routeIdFromBytes(bytes: Uint8Array): Promise<string> {
  const digest = await web.crypto.subtle.digest("SHA-256", bytes);
  return "r" + Array.from(new Uint8Array(digest).slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
}
