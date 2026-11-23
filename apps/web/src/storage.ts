// Persistence (all local, nothing leaves the browser):
// - settings: localStorage — tiny JSON, synchronous read at startup (no loading flash), validated by zod on load.
// - last GPX: IndexedDB via idb-keyval — files can be many MB; localStorage is small (~5 MB) and blocks the main thread.
import { del, get, set } from "idb-keyval";
import { z } from "zod";
import { DEFAULT_PLANNER_SETTINGS, PlannerSettingsSchema, type PlannerSettings } from "@urs/engine";

const SETTINGS_KEY = "urs:settings:v1";
const GPX_KEY = "urs:last-gpx";

export function loadSettings(): PlannerSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_PLANNER_SETTINGS;
    const parsed = PlannerSettingsSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : DEFAULT_PLANNER_SETTINGS;
  } catch {
    return DEFAULT_PLANNER_SETTINGS;
  }
}

export function saveSettings(s: PlannerSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
  } catch {
    // Storage full or disabled (private mode): the app still works without persistence.
  }
}

const ExportFileSchema = z.object({
  app: z.literal("ultra-race-simulator"),
  kind: z.literal("settings"),
  exportedAt: z.string(),
  settings: PlannerSettingsSchema,
});

export function exportSettingsJson(s: PlannerSettings): string {
  return JSON.stringify({ app: "ultra-race-simulator", kind: "settings", exportedAt: new Date().toISOString(), settings: s }, null, 2);
}

/** Parse an exported settings file. Throws with a readable message on invalid input. */
export function importSettingsJson(text: string): PlannerSettings {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error("File bukan JSON yang valid.");
  }
  const r = ExportFileSchema.safeParse(json);
  if (!r.success) throw new Error("Format file settings tidak dikenali: " + r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  return r.data.settings;
}

export interface StoredGpx {
  name: string;
  xml: string;
  savedAt: string;
}

export const saveGpx = (g: StoredGpx): Promise<void> => set(GPX_KEY, g);
export async function loadGpx(): Promise<StoredGpx | undefined> {
  const v: unknown = await get(GPX_KEY);
  const r = z.object({ name: z.string(), xml: z.string(), savedAt: z.string() }).safeParse(v);
  return r.success ? r.data : undefined;
}
export const clearGpx = (): Promise<void> => del(GPX_KEY);

export function downloadText(filename: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
