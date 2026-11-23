/** Writes src/__tests__/fixtures/ride-small.fit: 20 km north of Jakarta, 10 s records with power + 2 course points. */
import { writeFileSync } from "node:fs";
import { FitBaseType as T, FitEncoder } from "fit-file-parser";

const semi = (deg: number) => Math.round((deg * 2 ** 31) / 180);
const e = new FitEncoder();
const t0 = FitEncoder.toFitTimestamp(new Date("2026-06-01T00:00:00Z"));
e.writeMessage(0, [
  { number: 0, size: 1, baseType: T.Enum, value: 4 }, // type = activity
  { number: 4, size: 4, baseType: T.Uint32, value: t0 },
]);
const speed = 25 / 3.6;
const dLat = (speed * 10) / 111_195; // ~10 s of riding per record, due north
const n = Math.round(20_000 / (speed * 10));
for (let i = 0; i <= n; i++) {
  const ele = 50 + 40 * Math.sin(i / 30);
  e.writeMessage(20, [
    { number: 253, size: 4, baseType: T.Uint32, value: t0 + i * 10 },
    { number: 0, size: 4, baseType: T.Sint32, value: semi(-6.2 + i * dLat) },
    { number: 1, size: 4, baseType: T.Sint32, value: semi(106.8) },
    { number: 78, size: 4, baseType: T.Uint32, value: Math.round((ele + 500) * 5) },
    { number: 7, size: 2, baseType: T.Uint16, value: 170 + (i % 20) },
  ]);
}
const cp = (name: string, km: number) => {
  const s = FitEncoder.string(name);
  e.writeMessage(
    32,
    [
      { number: 1, size: 4, baseType: T.Uint32, value: t0 },
      { number: 2, size: 4, baseType: T.Sint32, value: semi(-6.2 + (km * 1000) / 111_195) },
      { number: 3, size: 4, baseType: T.Sint32, value: semi(106.8) },
      { number: 5, size: 1, baseType: T.Enum, value: 0 },
      { number: 6, size: s.byteLength, baseType: T.String, value: s },
    ],
    1,
  );
};
cp("CP FIT A", 8);
cp("CP FIT B", 15);
const out = new URL("../src/__tests__/fixtures/ride-small.fit", import.meta.url);
writeFileSync(out, e.close());
console.log("wrote", out.pathname, n + 1, "records");
