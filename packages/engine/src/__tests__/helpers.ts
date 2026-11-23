/** Metres per degree of latitude for the engine's Earth radius. */
export const M_PER_DEG_LAT = (2 * Math.PI * 6_371_008.8) / 360;

export interface ProfilePoint {
  distM: number;
  eleM: number;
}

/** Build a synthetic GPX along a meridian from an elevation profile function. */
export function syntheticGpx(totalM: number, stepM: number, ele: (d: number) => number): string {
  const pts: string[] = [];
  for (let d = 0; d <= totalM; d += stepM) {
    const lat = d / M_PER_DEG_LAT;
    pts.push(`<trkpt lat="${lat.toFixed(7)}" lon="0"><ele>${ele(d).toFixed(2)}</ele></trkpt>`);
  }
  return `<?xml version="1.0"?><gpx version="1.1"><trk><trkseg>${pts.join("")}</trkseg></trk></gpx>`;
}

/** 10 km flat, 10 km climb at 5% (to 500 m), 10 km descent back to 0, with ±1 m deterministic noise. */
export const hillyProfile = (d: number): number => {
  const noise = Math.sin(d / 37) * 1;
  if (d <= 10_000) return noise;
  if (d <= 20_000) return (d - 10_000) * 0.05 + noise;
  return Math.max(0, 500 - (d - 20_000) * 0.05) + noise;
};
