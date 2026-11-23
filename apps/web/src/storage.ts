// Persistence (all local, nothing leaves the browser):
// - rider-global settings: localStorage (tiny, synchronous at startup, zod-validated on load).
// - routes: IndexedDB via idb-keyval — file bytes (can be many MB) + a per-route plan (checkpoints,
//   planned sleeps, start time, event time zone). A small index lists saved routes.
// Migration from v1 (one settings blob incl. checkpoints + a single "last GPX"): runs once, writes the new
// keys first and only then removes the old IndexedDB entry; the v1 localStorage blob is kept as a backup.
import { createStore, del, get, set, update, type UseStore } from "idb-keyval";
import { z } from "zod";
import {
  DEFAULT_PLANNER_SETTINGS,
  GlobalSettingsSchema,
  upgradeOldMassDefaults,
  PlannerSettingsSchema,
  PRESET_LEVELS,
  REST_STYLES,
  RoutePlanSchema,
  ClimbSpeedKmhSchema,
  SleepHoursSchema,
  detectRouteFormat,
  migrateLegacySettings,
  routeIdFromBytes,
  splitSettings,
  type GlobalSettings,
  type PlannerSettings,
  type RouteFormat,
  type RoutePlan,
} from "@urs/engine";

const SETTINGS_V1 = "urs:settings:v1";
const SETTINGS_V2 = "urs:settings:v2";
const PENDING_PLAN = "urs:pending-plan:v1";
const LEGACY_GPX = "urs:last-gpx";
const ROUTES = "urs:routes";
const LAST_ROUTE = "urs:last-route";
const fileKey = (id: string) => `urs:route-file:${id}`;
const planKey = (id: string) => `urs:plan:${id}`;

// idb-keyval's default store ("keyval-store"/"keyval") — same one v1 used, so the legacy entry is found.
let store: UseStore | undefined;
const db = (): UseStore => (store ??= createStore("keyval-store", "keyval"));

// ---- global settings --------------------------------------------------------------------------
function readJson(key: string): unknown {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as unknown) : undefined;
  } catch {
    return undefined;
  }
}
function writeJson(key: string, v: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    // Storage full / disabled (private mode): the app still works without persistence.
  }
}

const DEFAULT_GLOBAL = splitSettings(DEFAULT_PLANNER_SETTINGS).global;

export function loadGlobalSettings(): GlobalSettings {
  const v2 = readJson(SETTINGS_V2);
  if (v2 !== undefined) {
    const r = GlobalSettingsSchema.safeParse(v2);
    return r.success ? upgradeOldMassDefaults(r.data) : DEFAULT_GLOBAL;
  }
  const v1 = readJson(SETTINGS_V1);
  if (v1 === undefined) return DEFAULT_GLOBAL;
  const m = migrateLegacySettings(v1);
  const global = upgradeOldMassDefaults(m.global);
  writeJson(SETTINGS_V2, global);
  if (m.plan) writeJson(PENDING_PLAN, m.plan);
  return global;
}
export const saveGlobalSettings = (g: GlobalSettings): void => writeJson(SETTINGS_V2, g);

// ---- UI mode (Pemula / Lengkap) and the last applied beginner preset ----------------------------
const UI_PREFS = "urs:ui:v1";
const UiPrefsSchema = z.object({
  mode: z.enum(["pemula", "lengkap"]),
  applied: z
    .object({
      level: z.enum(PRESET_LEVELS),
      restStyle: z.enum(REST_STYLES),
      // Same range as the engine (imported, never copied). An out-of-range value is dropped on load
      // (falls back to the saved rider mass) instead of discarding the whole prefs object.
      massKg: PlannerSettingsSchema.shape.riderMassKg.unwrap().optional().catch(undefined),
      // Engine's sleep-length schema (range + step); anything else (corrupt / old value) drops only this field.
      sleepHours: SleepHoursSchema.optional().catch(undefined),
      // Manual short-stop rate (Atur sendiri): engine range, default unwrapped; a bad value drops only this field.
      stopMinPer100Km: PlannerSettingsSchema.shape.stopMinPer100Km.unwrap().optional().catch(undefined),
      // Manual fresh flat speed (Atur sendiri): engine range, default unwrapped; a bad value drops only this field.
      flatSpeedKmh: PlannerSettingsSchema.shape.flatSpeedKmh.unwrap().optional().catch(undefined),
      // Manual climb speed, stored only when the rider edited it (the estimate is never saved); engine schema.
      climbSpeedKmh: ClimbSpeedKmhSchema.optional().catch(undefined),
    })
    .nullable(),
});
export type UiPrefs = z.output<typeof UiPrefsSchema>;

/** First run starts in Pemula; someone who already has saved settings keeps the full form. */
export function loadUiPrefs(): UiPrefs {
  const r = UiPrefsSchema.safeParse(readJson(UI_PREFS));
  if (r.success) return r.data;
  const hasSettings = readJson(SETTINGS_V2) !== undefined || readJson(SETTINGS_V1) !== undefined;
  return { mode: hasSettings ? "lengkap" : "pemula", applied: null };
}
export const saveUiPrefs = (p: UiPrefs): void => writeJson(UI_PREFS, p);

/** A v1 plan waiting for a route (v1 had checkpoints but no saved GPX). Consumed once. */
export function takePendingPlan(): RoutePlan | null {
  const raw = readJson(PENDING_PLAN);
  if (raw === undefined) return null;
  try {
    localStorage.removeItem(PENDING_PLAN);
  } catch {
    /* ignore */
  }
  const r = RoutePlanSchema.safeParse(raw);
  return r.success ? r.data : null;
}

// ---- routes --------------------------------------------------------------------------------------
export const RouteMetaSchema = z.object({
  id: z.string(),
  name: z.string(),
  format: z.enum(["gpx", "fit"]),
  sizeBytes: z.number(),
  savedAt: z.string(),
  openedAt: z.string(),
  distanceKm: z.number().optional(),
});
export type RouteMeta = z.infer<typeof RouteMetaSchema>;

export async function listRoutes(): Promise<RouteMeta[]> {
  const r = z.array(RouteMetaSchema).safeParse(await get(ROUTES, db()));
  return r.success ? [...r.data].sort((a, b) => b.openedAt.localeCompare(a.openedAt)) : [];
}

async function upsertMeta(meta: RouteMeta): Promise<void> {
  await update(
    ROUTES,
    (cur: unknown) => {
      const list = z.array(RouteMetaSchema).safeParse(cur);
      return [...(list.success ? list.data.filter((m) => m.id !== meta.id) : []), meta];
    },
    db(),
  );
}

export interface OpenRoute {
  meta: RouteMeta;
  bytes: Uint8Array;
  plan: RoutePlan;
}

/** Add a file as a route (or reopen it if the same bytes are already saved). */
export async function addRoute(
  name: string,
  bytes: Uint8Array,
  planForNew: () => RoutePlan,
): Promise<OpenRoute & { existed: boolean }> {
  const id = await routeIdFromBytes(bytes);
  const existing = (await listRoutes()).find((m) => m.id === id);
  if (existing) {
    const opened = await openRoute(id);
    if (opened) return { ...opened, existed: true };
  }
  const now = new Date().toISOString();
  const format: RouteFormat = detectRouteFormat(bytes);
  const meta: RouteMeta = { id, name, format, sizeBytes: bytes.byteLength, savedAt: now, openedAt: now };
  // Never overwrite a plan that already exists for this id (concurrent add from another tab/effect).
  const prior = RoutePlanSchema.safeParse(await get(planKey(id), db()));
  const plan = prior.success ? prior.data : planForNew();
  // File and plan first, index last: an interrupted write never lists a route without its file.
  await set(fileKey(id), bytes, db());
  if (!prior.success) await set(planKey(id), plan, db());
  await upsertMeta(meta);
  await set(LAST_ROUTE, id, db());
  return { meta, bytes, plan, existed: false };
}

export async function openRoute(id: string): Promise<OpenRoute | null> {
  const meta = (await listRoutes()).find((m) => m.id === id);
  const raw: unknown = await get(fileKey(id), db());
  if (!meta || !(raw instanceof Uint8Array)) return null;
  const p = RoutePlanSchema.safeParse(await get(planKey(id), db()));
  const opened: RouteMeta = { ...meta, openedAt: new Date().toISOString() };
  await upsertMeta(opened);
  await set(LAST_ROUTE, id, db());
  return { meta: opened, bytes: raw, plan: p.success ? p.data : RoutePlanSchema.parse({}) };
}

export const savePlan = (id: string, plan: RoutePlan): Promise<void> => set(planKey(id), plan, db());
export const updateRouteMeta = (meta: RouteMeta): Promise<void> => upsertMeta(meta);

export async function deleteRoute(id: string): Promise<void> {
  await update(ROUTES, (cur: unknown) => {
    const list = z.array(RouteMetaSchema).safeParse(cur);
    return list.success ? list.data.filter((m) => m.id !== id) : [];
  }, db());
  await del(fileKey(id), db());
  await del(planKey(id), db());
  if ((await get(LAST_ROUTE, db())) === id) await del(LAST_ROUTE, db());
}

export async function lastRouteId(): Promise<string | undefined> {
  const v: unknown = await get(LAST_ROUTE, db());
  return typeof v === "string" ? v : undefined;
}
export const clearLastRoute = (): Promise<void> => del(LAST_ROUTE, db());

/**
 * v1 kept one GPX as {name, xml}. Turn it into a saved route carrying the v1 plan, then remove it.
 * Single-flight per page: React StrictMode (dev) runs startup effects twice, and two concurrent runs
 * would race on the pending plan.
 */
let migration: Promise<string | null> | null = null;
export function migrateLegacyGpx(planForNew: () => RoutePlan): Promise<string | null> {
  return (migration ??= doMigrateLegacyGpx(planForNew));
}
async function doMigrateLegacyGpx(planForNew: () => RoutePlan): Promise<string | null> {
  const r = z.object({ name: z.string(), xml: z.string() }).safeParse(await get(LEGACY_GPX, db()));
  if (!r.success) return null;
  const added = await addRoute(r.data.name, new TextEncoder().encode(r.data.xml), planForNew);
  await del(LEGACY_GPX, db());
  return added.meta.id;
}

// ---- JSON export/import (global + current plan) ----------------------------------------------------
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

export function downloadText(filename: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
