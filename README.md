# Ultra Race Simulator

Web planner buat ultra cycling (300–1.500 km): upload GPX, terus app ngitung estimasi finish time (skenario optimis / base / konservatif) dan pacing per segmen. Semua dihitung di browser (Web Worker), jadi file GPX nggak dikirim ke server.

> Status: step 1 (scaffold + engine awal). Parameter model (CdA, Crr, fatigue, stop, sleep) masih **typical/placeholder** dan harus dikalibrasi. Jangan dipakai buat keputusan race dulu.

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
```

## Model (ringkas)

- Speed dari persamaan power steady-state: gravity + rolling + aero, drivetrain loss 2,5%, ρ dari altitude (ISA), dengan cap max speed dan min speed.
- Elevasi di-resample tiap 100 m, di-smooth pakai moving average, dan ascent dihitung pakai hysteresis.
- Fatigue: power turun linear per jam riding sampai lantai tertentu. Sleep memulihkan sebagian.
- Stop: menit per 100 km. Sleep: tiap N jam riding.
