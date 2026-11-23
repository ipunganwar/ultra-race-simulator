// Minimal FIT decoder (FIT protocol 1.0/2.0), written for this app instead of a library because:
//  - fit-file-parser 6.2.10 (MIT) rejected a real Garmin ride file ("Invalid FIT data record header");
//  - Garmin's @garmin/fitsdk licence restricts redistribution, which conflicts with shipping it to browsers.
// Scope: only the messages we need (record, course_point), everything else is skipped by size.
// Handles normal + compressed-timestamp headers, developer fields, both endiannesses, chained files,
// invalid-value sentinels and CRC (a CRC mismatch or truncation is reported, not fatal).

export const FIT_EPOCH_MS = 631_065_600_000; // 1989-12-31T00:00:00Z

const enum Mesg {
  Record = 20,
  CoursePoint = 32,
}

interface FieldDef {
  num: number;
  size: number;
  base: number; // base type number (byte & 0x1f)
}
interface Def {
  global: number;
  littleEndian: boolean;
  fields: FieldDef[];
  devBytes: number;
  size: number;
}

export interface FitRawRecord {
  timestampMs?: number;
  lat?: number;
  lon?: number;
  altitudeM?: number;
  distanceM?: number;
  speedMs?: number;
  powerW?: number;
  heartRate?: number;
}
export interface FitRawCoursePoint {
  lat?: number;
  lon?: number;
  name?: string;
}
export interface FitDecodeResult {
  records: FitRawRecord[];
  coursePoints: FitRawCoursePoint[];
  warnings: string[];
  files: number;
}

const SEMI_TO_DEG = 180 / 2 ** 31;

// Base type: [size, invalid] (invalid as number; 64-bit types are skipped).
const BASE: Record<number, [number, number]> = {
  0: [1, 0xff], 1: [1, 0x7f], 2: [1, 0xff], 3: [2, 0x7fff], 4: [2, 0xffff], 5: [4, 0x7fffffff], 6: [4, 0xffffffff],
  7: [1, 0], 8: [4, NaN], 9: [8, NaN], 10: [1, 0], 11: [2, 0], 12: [4, 0], 13: [1, 0xff], 14: [8, NaN], 15: [8, NaN], 16: [8, NaN],
};

const CRC_TABLE = [0x0000, 0xcc01, 0xd801, 0x1400, 0xf001, 0x3c00, 0x2800, 0xe401, 0xa001, 0x6c00, 0x7800, 0xb401, 0x5000, 0x9c01, 0x8801, 0x4400];
export function fitCrc(bytes: Uint8Array, start: number, end: number): number {
  let crc = 0;
  for (let i = start; i < end; i++) {
    const b = bytes[i] ?? 0;
    let tmp = CRC_TABLE[crc & 0xf] ?? 0;
    crc = (crc >> 4) & 0x0fff;
    crc = crc ^ tmp ^ (CRC_TABLE[b & 0xf] ?? 0);
    tmp = CRC_TABLE[crc & 0xf] ?? 0;
    crc = (crc >> 4) & 0x0fff;
    crc = crc ^ tmp ^ (CRC_TABLE[(b >> 4) & 0xf] ?? 0);
  }
  return crc;
}

function readNum(dv: DataView, off: number, f: FieldDef, le: boolean): number | undefined {
  const bt = BASE[f.base];
  if (!bt || f.size < bt[0]) return undefined;
  let v: number;
  switch (f.base) {
    case 0: case 2: case 10: case 13: v = dv.getUint8(off); break;
    case 1: v = dv.getInt8(off); break;
    case 3: v = dv.getInt16(off, le); break;
    case 4: case 11: v = dv.getUint16(off, le); break;
    case 5: v = dv.getInt32(off, le); break;
    case 6: case 12: v = dv.getUint32(off, le); break;
    case 8: v = dv.getFloat32(off, le); return Number.isFinite(v) ? v : undefined;
    case 9: v = dv.getFloat64(off, le); return Number.isFinite(v) ? v : undefined;
    default: return undefined;
  }
  return v === bt[1] ? undefined : v;
}

function readString(bytes: Uint8Array, off: number, size: number): string | undefined {
  let end = off;
  while (end < off + size && bytes[end] !== 0) end++;
  if (end === off) return undefined;
  // Small ASCII/UTF-8 names; decode without TextDecoder to stay lib-free.
  let s = "";
  try {
    s = decodeURIComponent(Array.from(bytes.subarray(off, end), (b) => "%" + b.toString(16).padStart(2, "0")).join(""));
  } catch {
    s = String.fromCharCode(...bytes.subarray(off, end));
  }
  return s.trim() || undefined;
}

export interface FitDecodeLimits {
  maxRecords: number;
}

export function decodeFit(bytes: Uint8Array, limits: FitDecodeLimits = { maxRecords: 2_000_000 }): FitDecodeResult {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: FitDecodeResult = { records: [], coursePoints: [], warnings: [], files: 0 };
  let pos = 0;
  while (pos + 12 <= bytes.length) {
    const headerSize = bytes[pos] ?? 0;
    if ((headerSize !== 12 && headerSize !== 14) || String.fromCharCode(bytes[pos + 8] ?? 0, bytes[pos + 9] ?? 0, bytes[pos + 10] ?? 0, bytes[pos + 11] ?? 0) !== ".FIT") {
      if (out.files === 0) throw new Error("Bukan file FIT (header tidak valid).");
      out.warnings.push(`${bytes.length - pos} byte sisa di akhir file diabaikan.`);
      break;
    }
    const dataSize = dv.getUint32(pos + 4, true);
    const start = pos + headerSize;
    let end = start + dataSize;
    if (end + 2 > bytes.length) {
      out.warnings.push("File FIT terpotong (lebih pendek dari ukuran di header); data dibaca sampai habis.");
      end = bytes.length;
    } else if (fitCrc(bytes, pos, end) !== dv.getUint16(end, true)) {
      out.warnings.push("CRC file FIT tidak cocok (file mungkin rusak); data tetap dibaca.");
    }
    out.files++;
    decodeData(bytes, dv, start, end, out, limits);
    pos = end + 2;
  }
  return out;
}

function decodeData(bytes: Uint8Array, dv: DataView, start: number, end: number, out: FitDecodeResult, limits: FitDecodeLimits): void {
  const defs = new Map<number, Def>();
  let lastTs = 0; // FIT seconds, for compressed-timestamp headers
  let p = start;
  while (p < end) {
    const h = bytes[p++] ?? 0;
    if ((h & 0x80) === 0 && (h & 0x40) !== 0) {
      // Definition message
      if (p + 5 > end) break;
      const le = bytes[p + 1] === 0;
      const global = dv.getUint16(p + 2, le);
      const n = bytes[p + 4] ?? 0;
      p += 5;
      const fields: FieldDef[] = [];
      let size = 0;
      for (let i = 0; i < n && p + 3 <= end; i++, p += 3) {
        const f = { num: bytes[p] ?? 0, size: bytes[p + 1] ?? 0, base: (bytes[p + 2] ?? 0) & 0x1f };
        fields.push(f);
        size += f.size;
      }
      let devBytes = 0;
      if (h & 0x20) {
        const nd = bytes[p++] ?? 0;
        for (let i = 0; i < nd && p + 3 <= end; i++, p += 3) devBytes += bytes[p + 1] ?? 0;
      }
      defs.set(h & 0x0f, { global, littleEndian: le, fields, devBytes, size: size + devBytes });
      continue;
    }
    let local: number;
    let ts: number | undefined;
    if (h & 0x80) {
      local = (h >> 5) & 0x03;
      const offset = h & 0x1f;
      lastTs = lastTs + ((offset - (lastTs & 0x1f)) & 0x1f);
      ts = lastTs;
    } else local = h & 0x0f;
    const def = defs.get(local);
    if (!def) throw new Error(`Data FIT rusak: message lokal ${local} tanpa definisi (offset ${p - 1}).`);
    if (p + def.size > end) {
      out.warnings.push("Message terakhir terpotong; diabaikan.");
      break;
    }
    const wanted = def.global === Mesg.Record || def.global === Mesg.CoursePoint;
    if (!wanted) {
      // Still track timestamps (field 253) for compressed headers.
      let q = p;
      for (const f of def.fields) {
        if (f.num === 253) {
          const v = readNum(dv, q, f, def.littleEndian);
          if (v !== undefined) lastTs = v;
        }
        q += f.size;
      }
      p += def.size;
      continue;
    }
    const v: Record<number, number | undefined> = {};
    let name: string | undefined;
    let q = p;
    for (const f of def.fields) {
      if (def.global === Mesg.CoursePoint && f.num === 6) name = readString(bytes, q, f.size);
      else v[f.num] = readNum(dv, q, f, def.littleEndian);
      q += f.size;
    }
    p += def.size;
    if (def.global === Mesg.Record) {
      const t = v[253] ?? ts;
      if (v[253] !== undefined) lastTs = v[253];
      const r: FitRawRecord = {};
      if (t !== undefined) r.timestampMs = FIT_EPOCH_MS + t * 1000;
      if (v[0] !== undefined && v[1] !== undefined) {
        r.lat = v[0] * SEMI_TO_DEG;
        r.lon = v[1] * SEMI_TO_DEG;
      }
      const alt = v[78] ?? v[2];
      if (alt !== undefined) r.altitudeM = alt / 5 - 500;
      if (v[5] !== undefined) r.distanceM = v[5] / 100;
      const spd = v[73] ?? v[6];
      if (spd !== undefined) r.speedMs = spd / 1000;
      if (v[7] !== undefined) r.powerW = v[7];
      if (v[3] !== undefined) r.heartRate = v[3];
      out.records.push(r);
      if (out.records.length > limits.maxRecords) throw new Error(`Terlalu banyak record (> ${limits.maxRecords}).`);
    } else {
      const c: FitRawCoursePoint = {};
      if (v[2] !== undefined && v[3] !== undefined) {
        c.lat = v[2] * SEMI_TO_DEG;
        c.lon = v[3] * SEMI_TO_DEG;
      }
      if (name !== undefined) c.name = name;
      out.coursePoints.push(c);
    }
  }
}
