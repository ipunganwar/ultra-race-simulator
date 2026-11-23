import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fmtCsvIssue, importCheckpointCsv, parseCheckpointCsv, parseCsvRows, parseCutoffCell } from "../csv";
import { parseGpx } from "../gpx";
import { buildRoute } from "../route";

const route = buildRoute(parseGpx(readFileSync(new URL("./fixtures/route-checkpoints.gpx", import.meta.url), "utf8")).points);

describe("CSV rows", () => {
  it("quotes, escaped quotes, CRLF, BOM, comments and blank lines", () => {
    const rows = parseCsvRows('\uFEFFname,km\r\n# comment\r\n"Pos ""A"", Bogor",20\r\n\r\nB,45\n', ",");
    expect(rows.map((r) => r.cells)).toEqual([["name", "km"], ['Pos "A", Bogor', "20"], ["B", "45"]]);
    expect(rows.map((r) => r.line)).toEqual([1, 3, 5]);
  });
});

describe("cutoff cells", () => {
  it.each([
    ["", { kind: "none" }],
    ["36", { kind: "elapsed", hours: 36 }],
    ["+36.5", { kind: "elapsed", hours: 36.5 }],
    ["+36:30", { kind: "elapsed", hours: 36.5 }],
    ["2026-12-02 08:00", { kind: "clock", local: "2026-12-02T08:00" }],
    ["2026-12-02T08:00", { kind: "clock", local: "2026-12-02T08:00" }],
  ])("%s", (cell, expected) => expect(parseCutoffCell(cell)).toEqual(expected));
  it("rejects ambiguous / unknown", () => {
    expect(parseCutoffCell("08:00")).toHaveProperty("error", expect.stringMatching(/ambigu/));
    expect(parseCutoffCell("besok pagi")).toHaveProperty("error");
    expect(parseCutoffCell("2026-12-02 25:00")).toHaveProperty("error");
  });
});

describe("checkpoint CSV import", () => {
  it("imports the documented sample (km rows + lat/lon row snapped to the route)", () => {
    const text = readFileSync(new URL("../../../../docs/checkpoints-sample.csv", import.meta.url), "utf8");
    const r = importCheckpointCsv(text, route);
    expect(r.errors).toEqual([]);
    expect(r.checkpoints.map((c) => [c.name, c.km, c.cutoffKind])).toEqual([
      ["CP1 Bogor", 20, "elapsed"],
      ["CP2 Puncak", 45, "clock"],
      ["Finish", 60, "elapsed"],
    ]);
    expect(r.checkpoints[0]).toMatchObject({ stopMin: 10, cutoffElapsedH: 1.5 });
    expect(r.checkpoints[1]).toMatchObject({ stopMin: 20, sleepMin: 30, cutoffLocal: "2026-12-01T19:00" });
  });

  it("semicolon delimiter with decimal comma and header aliases (Excel ID)", () => {
    const r = importCheckpointCsv("Nama;Jarak_km;Stop;Cutoff\nCP A;12,5;5;+2:15\n", route);
    expect(r.errors).toEqual([]);
    expect(r.checkpoints[0]).toMatchObject({ name: "CP A", km: 12.5, stopMin: 5, cutoffKind: "elapsed", cutoffElapsedH: 2.25 });
  });

  it("row-level errors name line + column, and nothing is imported", () => {
    const text = ["name,km,lat,lon,cutoff,stop_min", "Ok,10,,,,", ",20,,,,", "Bad km,abc,,,,", "Neg,-1,,,,", "Ambig,30,,,08:00,", "Far,,-6.2,107.5,,", "Half,,-6.2,,,", "Long,99,,,,", "Stop,10,,,,2000"].join("\n");
    const r = importCheckpointCsv(text, route);
    expect(r.checkpoints).toEqual([]);
    const msgs = r.errors.map(fmtCsvIssue);
    expect(msgs).toEqual([
      "Baris 3, kolom name: nama wajib diisi",
      'Baris 4, kolom km: bukan angka: "abc"',
      "Baris 5, kolom km: km tidak boleh negatif",
      expect.stringMatching(/^Baris 6, kolom cutoff: "08:00" ambigu/),
      expect.stringMatching(/^Baris 7, kolom lat: titik berjarak .* dari rute/),
      expect.stringMatching(/^Baris 8, kolom (km|lon): /),
      expect.stringMatching(/^Baris 8, kolom (km|lon): /),
      "Baris 9, kolom km: km 99 melewati panjang rute (60.0 km)",
      expect.stringMatching(/^Baris 10, kolom stopMin: /),
    ]);
  });

  it("file-level errors: missing columns, empty, unknown column warning", () => {
    expect(parseCheckpointCsv("").errors[0]?.message).toMatch(/kosong/);
    expect(parseCheckpointCsv("km\n10").errors.map((e) => e.message).join()).toMatch(/"name"/);
    expect(parseCheckpointCsv("name,cutoff\nA,1").errors.map((e) => e.message).join()).toMatch(/"km" atau "lat"/);
    expect(parseCheckpointCsv("name,km\n").errors[0]?.message).toMatch(/Tidak ada baris/);
    const w = parseCheckpointCsv("name,km,warna\nA,1,merah");
    expect(w.errors).toEqual([]);
    expect(w.warnings[0]?.message).toMatch(/warna/);
    expect(parseCheckpointCsv("name,km\n" + "A,1\n".repeat(1001)).errors[0]?.message).toMatch(/Terlalu banyak/);
  });

  it("lat/lon rows need a route", () => {
    expect(importCheckpointCsv("name,lat,lon\nA,-6.2,106.8", null).errors[0]?.message).toMatch(/butuh rute/);
  });
});
