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

## Strategi: checkpoint, tidur, malam

- **Checkpoint** bisa diambil dari waypoint GPX (`<wpt>`) yang di-snap ke titik rute terdekat (maksimal 2 km dari rute; yang lebih jauh dilewati dan ditampilkan). Checkpoint juga bisa ditambah, diedit, atau dihapus manual. Tiap checkpoint punya stop (menit), tidur opsional (menit), dan cutoff opsional:
  - *elapsed*: jam sejak start.
  - *clock*: jam lokal. Dikonversi pakai **timezone browser**; diasumsikan sama dengan timezone event.
- Hasil per checkpoint: jam tiba di tiap skenario, sisa waktu terhadap cutoff, dan status `OK` / `tipis` (sisa < margin, default 60 menit) / `telat`. Kalau ada yang tipis atau telat, muncul peringatan.
- Checkpoint disimpan bersama settings, bukan per file GPX. Ganti rute berarti cek ulang checkpoint-nya.
- **Aturan stop pendek (tanpa double counting):** total stop pendek = `max(jatah per 100 km × jarak, Σ stop checkpoint)`. Stop checkpoint dipakai di km-nya masing-masing, dan sisanya (kalau ada) disebar rata per km. Total itu lalu dikali faktor stop skenario (±25%). Checkpoint tepat di start atau finish tidak menambah waktu.
- **Mode tidur:**
  - `interval`: tiap N jam riding.
  - `planned`: di km tertentu dan/atau di checkpoint dengan menit tidur > 0.
  - `both`: gabungan keduanya; counter interval di-reset setiap kali tidur.
  - `none`: tanpa tidur.
  - Tidur memulihkan 50% fatigue (placeholder).
- **Malam:** posisi matahari dihitung sendiri pakai algoritma NOAA/Meeus (tanpa dependency runtime dan aman dipakai di worker). Hasilnya dites terhadap `suncalc`: sunrise/sunset dalam ±2 menit. Segmen dianggap malam kalau elevasi matahari < −0,833° di posisi dan jam segmen itu. Saat malam, power dikali faktor malam (default 90%) dan speed di-cap (default 45 km/h). **Dua angka ini placeholder, belum dikalibrasi.** Butuh waktu start; tanpa waktu start, efek malam tidak dihitung dan muncul peringatan.
- Event (checkpoint/tidur) dijalankan di akhir segmen 100 m tempat event itu berada, jadi error posisinya ≤ 100 m.

## Back-test: cara baca hasilnya

`pnpm backtest` mensimulasikan rute dari ride yang sudah direkam dengan power konstan (rata-rata atau NP dari file), tanpa fatigue, stop, atau tidur. Hasilnya dibandingkan dengan moving time aktual (interval < 3 km/h dihitung berhenti). Ini cuma menguji model kecepatan (CdA, Crr, massa, smoothing), bukan model stop atau fatigue. Error negatif artinya model terlalu optimis. FIT belum didukung; export dulu ke GPX.
