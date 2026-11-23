import type { PresetMeta } from "@urs/engine";

type Confidence = PresetMeta["confidence"];

/** Copy from UI/UX ("lo" → "kamu" to match the rest of the app). Shown only for "perkiraan kasar". */
export const ROUGH_HINT =
  "Perkiraan kasar: dihitung dari data peserta PBP, belum dicocokkan dengan ride nyata. Hasilnya bisa lebih akurat kalau kamu kalibrasi pakai data ride sendiri di mode Lengkap.";

export const isRough = (c: Confidence): boolean => c === "perkiraan kasar";

/** Engine `meta.confidence` as a badge; when rough it is described by the hint element `hintId`. */
export function ConfidenceBadge({ confidence, hintId, testId }: { confidence: Confidence; hintId: string; testId: string }) {
  return (
    <span className={isRough(confidence) ? "badge rough" : "badge ok"} data-testid={testId} aria-describedby={isRough(confidence) ? hintId : undefined}>
      {confidence}
    </span>
  );
}
