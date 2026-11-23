// Checkpoint import from CSV (organiser sheets, Excel exports). All-or-nothing: any row error → nothing imported.
import { z } from "zod";
import { snapWaypointsToRoute } from "./checkpoints";
import type { CheckpointSetting } from "./planner";
import type { Route } from "./route";

export const CSV_LIMITS = { maxChars: 256 * 1024, maxRows: 1000 };

export interface CsvIssue {
  /** 1-based line in the file (0 = whole file). */
  line: number;
  column?: string;
  message: string;
}

type Delim = "," | ";" | "\t";

/** RFC 4180-ish: quoted fields, "" escapes, CRLF/LF, BOM. Returns rows with their starting line. */
export function parseCsvRows(text: string, delim: Delim): { line: number; cells: string[] }[] {
  const rows: { line: number; cells: string[] }[] = [];
  let cells: string[] = [];
  let cell = "";
  let inQ = false;
  let line = 1;
  let rowLine = 1;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQ) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else inQ = false;
      } else {
        if (ch === "\n") line++;
        cell += ch;
      }
      continue;
    }
    if (ch === '"' && cell.trim() === "") {
      inQ = true;
      cell = "";
    } else if (ch === delim) {
      cells.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      cells.push(cell);
      rows.push({ line: rowLine, cells });
      cells = [];
      cell = "";
      line++;
      rowLine = line;
    } else cell += ch;
  }
  if (cell !== "" || cells.length > 0) {
    cells.push(cell);
    rows.push({ line: rowLine, cells });
  }
  return rows.filter((r) => !(r.cells.length === 1 && r.cells[0]?.trim() === "") && !r.cells[0]?.trim().startsWith("#"));
}

function detectDelimiter(text: string): Delim {
  const header = text.replace(/^\uFEFF/, "").split(/\r?\n/).find((l) => l.trim() !== "" && !l.trim().startsWith("#")) ?? "";
  const count = (d: string) => header.split(d).length - 1;
  const best = ([",", ";", "\t"] as Delim[]).sort((a, b) => count(b) - count(a))[0];
  return best && count(best) > 0 ? best : ",";
}

const HEADER_ALIASES: Record<string, string> = {
  name: "name", nama: "name", checkpoint: "name",
  km: "km", distance_km: "km", jarak_km: "km", jarak: "km",
  lat: "lat", latitude: "lat",
  lon: "lon", lng: "lon", long: "lon", longitude: "lon",
  cutoff: "cutoff",
  stop_min: "stopMin", stop: "stopMin", stop_menit: "stopMin",
  sleep_min: "sleepMin", sleep: "sleepMin", tidur_menit: "sleepMin", tidur: "sleepMin",
};
const normHeader = (h: string): string => h.trim().toLowerCase().replace(/[\s-]+/g, "_");

export type CsvCutoff = { kind: "none" } | { kind: "elapsed"; hours: number } | { kind: "clock"; local: string };

/**
 * Cutoff cell:
 *   ""                         → none
 *   "36" / "36.5" / "+36"      → elapsed hours since start
 *   "+36:30"                   → elapsed 36 h 30 min (the + is REQUIRED for H:MM, see below)
 *   "2026-12-02 08:00" / "2026-12-02T08:00" → wall-clock in the event time zone
 * A bare "08:00" is rejected as ambiguous (08:00 on which day? or 8 h after start?).
 */
export function parseCutoffCell(raw: string): CsvCutoff | { error: string } {
  const s = raw.trim();
  if (s === "") return { kind: "none" };
  let m = /^\+?(\d+(?:[.,]\d+)?)$/.exec(s);
  if (m?.[1]) return { kind: "elapsed", hours: Number(m[1].replace(",", ".")) };
  m = /^\+(\d+):([0-5]\d)$/.exec(s);
  if (m?.[1] && m[2]) return { kind: "elapsed", hours: Number(m[1]) + Number(m[2]) / 60 };
  m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})$/.exec(s);
  if (m?.[1] && m[2] && m[3]) {
    if (Number(m[2]) > 23) return { error: `jam tidak valid: "${s}"` };
    return { kind: "clock", local: `${m[1]}T${m[2]}:${m[3]}` };
  }
  if (/^\d{1,2}:\d{2}$/.test(s)) return { error: `"${s}" ambigu: pakai +HH:MM untuk jam sejak start, atau YYYY-MM-DD HH:MM untuk jam dinding` };
  return { error: `format cutoff tidak dikenal: "${s}"` };
}

const RowSchema = z
  .object({
    name: z.string().trim().min(1, "nama wajib diisi").max(80, "nama maksimal 80 karakter"),
    km: z.number().min(0, "km tidak boleh negatif").optional(),
    lat: z.number().min(-90).max(90).optional(),
    lon: z.number().min(-180).max(180).optional(),
    stopMin: z.number().min(0, "tidak boleh negatif").max(1440, "maksimal 1440 menit").default(0),
    sleepMin: z.number().min(0, "tidak boleh negatif").max(1440, "maksimal 1440 menit").default(0),
  })
  .superRefine((r, ctx) => {
    if (r.km === undefined && (r.lat === undefined || r.lon === undefined))
      ctx.addIssue({ code: "custom", path: ["km"], message: "isi km, atau lat + lon" });
    if ((r.lat === undefined) !== (r.lon === undefined))
      ctx.addIssue({ code: "custom", path: [r.lat === undefined ? "lat" : "lon"], message: "lat dan lon harus diisi berdua" });
  });

export interface CsvCheckpointRow {
  line: number;
  name: string;
  km?: number;
  lat?: number;
  lon?: number;
  stopMin: number;
  sleepMin: number;
  cutoff: CsvCutoff;
}

export interface CsvParseResult {
  rows: CsvCheckpointRow[];
  errors: CsvIssue[];
  warnings: CsvIssue[];
}

/** Parse + validate the CSV text (no route needed). */
export function parseCheckpointCsv(text: string): CsvParseResult {
  const errors: CsvIssue[] = [];
  const warnings: CsvIssue[] = [];
  if (text.length > CSV_LIMITS.maxChars) return { rows: [], errors: [{ line: 0, message: `File terlalu besar (maks ${CSV_LIMITS.maxChars / 1024} KB).` }], warnings };
  const delim = detectDelimiter(text);
  const all = parseCsvRows(text, delim);
  const head = all[0];
  if (!head) return { rows: [], errors: [{ line: 0, message: "File kosong." }], warnings };
  const cols = head.cells.map((h) => HEADER_ALIASES[normHeader(h)]);
  head.cells.forEach((h, i) => {
    if (!cols[i] && h.trim() !== "") warnings.push({ line: head.line, column: h.trim(), message: `kolom "${h.trim()}" tidak dikenal, diabaikan` });
  });
  if (!cols.includes("name")) errors.push({ line: head.line, message: 'Header wajib punya kolom "name".' });
  if (!cols.includes("km") && !(cols.includes("lat") && cols.includes("lon"))) errors.push({ line: head.line, message: 'Header wajib punya kolom "km" atau "lat" + "lon".' });
  const dataRows = all.slice(1);
  if (dataRows.length > CSV_LIMITS.maxRows) errors.push({ line: 0, message: `Terlalu banyak baris (${dataRows.length}, maks ${CSV_LIMITS.maxRows}).` });
  if (dataRows.length === 0) errors.push({ line: 0, message: "Tidak ada baris data." });
  if (errors.length > 0) return { rows: [], errors, warnings };

  // Decimal comma is only unambiguous when the delimiter is not a comma (Indonesian Excel uses ";").
  const num = (s: string): number | undefined | "bad" => {
    const t = s.trim();
    if (t === "") return undefined;
    const v = Number(delim === "," ? t : t.replace(",", "."));
    return Number.isFinite(v) ? v : "bad";
  };
  const rows: CsvCheckpointRow[] = [];
  for (const r of dataRows) {
    const rec: Record<string, string> = {};
    cols.forEach((c, i) => {
      if (c) rec[c] = r.cells[i] ?? "";
    });
    const cand: Record<string, unknown> = { name: rec["name"] ?? "" };
    let rowOk = true;
    const bad = new Set<string>();
    for (const k of ["km", "lat", "lon", "stopMin", "sleepMin"]) {
      const v = num(rec[k] ?? "");
      if (v === "bad") {
        errors.push({ line: r.line, column: k, message: `bukan angka: "${(rec[k] ?? "").trim()}"` });
        rowOk = false;
        bad.add(k);
      } else if (v !== undefined) cand[k] = v;
    }
    const cutoff = parseCutoffCell(rec["cutoff"] ?? "");
    if ("error" in cutoff) {
      errors.push({ line: r.line, column: "cutoff", message: cutoff.error });
      rowOk = false;
    }
    const z = RowSchema.safeParse(cand);
    if (!z.success) {
      for (const i of z.error.issues) if (!bad.has(String(i.path[0] ?? ""))) errors.push({ line: r.line, column: String(i.path[0] ?? ""), message: i.message });
      continue;
    }
    if (!rowOk || "error" in cutoff) continue;
    if (z.data.km !== undefined && z.data.lat !== undefined) warnings.push({ line: r.line, message: "km dan lat/lon dua-duanya diisi; km yang dipakai" });
    const row: CsvCheckpointRow = { line: r.line, name: z.data.name, stopMin: z.data.stopMin, sleepMin: z.data.sleepMin, cutoff };
    if (z.data.km !== undefined) row.km = z.data.km;
    else if (z.data.lat !== undefined && z.data.lon !== undefined) {
      row.lat = z.data.lat;
      row.lon = z.data.lon;
    }
    rows.push(row);
  }
  return { rows, errors, warnings };
}

export interface CsvImportResult {
  checkpoints: CheckpointSetting[];
  errors: CsvIssue[];
  warnings: CsvIssue[];
}

/**
 * Parse, then place rows on the route: km is checked against the route length, lat/lon is snapped
 * to the nearest route sample (max `maxOffsetM`). Any error → no checkpoints returned.
 */
export function importCheckpointCsv(text: string, route: Route | null, maxOffsetM = 2000): CsvImportResult {
  const p = parseCheckpointCsv(text);
  const errors = [...p.errors];
  const checkpoints: CheckpointSetting[] = [];
  for (const r of p.rows) {
    let km = r.km;
    if (km === undefined && r.lat !== undefined && r.lon !== undefined) {
      if (!route) {
        errors.push({ line: r.line, message: "lat/lon butuh rute yang sudah di-upload" });
        continue;
      }
      const s = snapWaypointsToRoute(route, [{ lat: r.lat, lon: r.lon, name: r.name }], maxOffsetM);
      const hit = s.snapped[0];
      if (!hit) {
        errors.push({ line: r.line, column: "lat", message: `titik berjarak ${((s.skipped[0]?.offsetM ?? 0) / 1000).toFixed(1)} km dari rute (maks ${maxOffsetM / 1000} km)` });
        continue;
      }
      km = Math.round(hit.distM / 100) / 10;
    }
    if (km === undefined) continue;
    if (route && km * 1000 > route.distanceM + 1) {
      errors.push({ line: r.line, column: "km", message: `km ${km} melewati panjang rute (${(route.distanceM / 1000).toFixed(1)} km)` });
      continue;
    }
    const cp: CheckpointSetting = { id: `csv-${r.line}`, name: r.name, km, stopMin: r.stopMin, sleepMin: r.sleepMin, cutoffKind: r.cutoff.kind };
    if (r.cutoff.kind === "elapsed") cp.cutoffElapsedH = Math.round(r.cutoff.hours * 1000) / 1000;
    if (r.cutoff.kind === "clock") cp.cutoffLocal = r.cutoff.local;
    checkpoints.push(cp);
  }
  errors.sort((a, b) => a.line - b.line);
  return errors.length > 0 ? { checkpoints: [], errors, warnings: p.warnings } : { checkpoints: checkpoints.sort((a, b) => a.km - b.km), errors, warnings: p.warnings };
}

export const fmtCsvIssue = (i: CsvIssue): string => `${i.line > 0 ? `Baris ${i.line}` : "File"}${i.column ? `, kolom ${i.column}` : ""}: ${i.message}`;
