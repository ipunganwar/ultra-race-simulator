# Ultra Race Simulator

Web planner buat ultra cycling (300–1.500 km): upload GPX, terus app ngitung estimasi finish time (skenario optimis / base / konservatif) dan pacing per segmen. Semua dihitung di browser (Web Worker), jadi file GPX nggak dikirim ke server.

> Status: planner MVP awal (form rider/strategy, peta, elevation profile, estimasi jam tiba, back-test CLI). Parameter model (CdA, Crr, fatigue, stop, sleep) masih **typical/placeholder** dan harus dikalibrasi. Jangan dipakai buat keputusan race dulu.

## Struktur

```
apps/web         Vite + React + TS (UI, Web Worker via Comlink)
packages/engine  TypeScript murni (tanpa DOM): parse GPX (txml), route pipeline, solver power→speed, simulate()
```

## Cara jalanin

Butuh Node ≥ 20. pnpm di-pin lewat `packageManager` (pnpm 10), aktifkan pakai Corepack:

```bash
corepack enable pnpm   # sekali saja
pnpm install
pnpm dev               # buka URL yang muncul (default http://localhost:5173)
pnpm test              # unit test engine (Vitest)
pnpm typecheck         # tsc strict di semua package
pnpm build             # build production web ke apps/web/dist

# Back-test model terhadap ride yang sudah direkam (GPX dengan <time>, power opsional)
pnpm backtest path/ke/ride.gpx --mass 85 [--cda 0.32] [--crr 0.0045] [--np] [--power 180] [--json]

# Browser test (Playwright; Chromium di-install di dalam node_modules project)
pnpm e2e:install       # sekali saja
pnpm e2e               # dev server
pnpm e2e:prod          # production build + preview
```

## Penyimpanan data

Semua lokal di browser. Settings disimpan di `localStorage` (kecil, dibaca sinkron saat start, divalidasi zod). File GPX terakhir disimpan di IndexedDB (bisa berukuran MB). Settings bisa di-export/import sebagai JSON. Tile peta diambil dari OpenFreeMap, jadi area peta yang dilihat ikut ter-request ke server mereka.

## Model (ringkas)

- Speed dari persamaan power steady-state: gravity + rolling + aero, drivetrain loss 2,5%, ρ dari altitude (ISA), dengan cap max speed dan min speed.
- Elevasi di-resample tiap 100 m, di-smooth pakai moving average, dan ascent dihitung pakai hysteresis.
- Fatigue: power turun linear per jam riding sampai lantai tertentu. Sleep memulihkan sebagian.
- Stop: menit per 100 km. Sleep: tiap N jam riding.

## Back-test: cara baca hasilnya

`pnpm backtest` mensimulasikan rute dari ride yang sudah direkam dengan power konstan (rata-rata atau NP dari file), tanpa fatigue, stop, atau tidur. Hasilnya dibandingkan dengan moving time aktual (interval < 3 km/h dihitung berhenti). Ini cuma menguji model kecepatan (CdA, Crr, massa, smoothing), bukan model stop atau fatigue. Error negatif artinya model terlalu optimis. FIT belum didukung; export dulu ke GPX.
