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

Semua data disimpan lokal di browser:
- **Setting rider** (massa, CdA/Crr, pacing, fatigue, stop, malam) berlaku untuk semua rute dan disimpan di `localStorage` (`urs:settings:v2`). Saat dibaca, isinya divalidasi pakai zod.
- **Rute** disimpan di IndexedDB, isinya byte file plus metadata. ID rute = SHA-256 dari isi file (diambil 64 bit pertama), jadi upload file yang sama akan membuka plan-nya lagi. Konsekuensinya, file yang di-export ulang (timestamp atau metadata berubah) dianggap rute baru.
- **Plan per rute** (checkpoint, tidur terencana, mode tidur, start, time zone event, margin cutoff) disimpan di IndexedDB per ID rute. Daftar "Rute tersimpan" dipakai untuk membuka atau menghapus rute.
- **Migrasi dari v1** (dulu checkpoint disimpan bareng settings dan hanya ada satu "GPX terakhir"): jalan otomatis sekali saja. GPX lama dijadikan rute tersimpan beserta plan v1-nya. Entry IndexedDB lama baru dihapus setelah data baru selesai ditulis, sedangkan blob `urs:settings:v1` dibiarkan sebagai backup. Kalau v1 punya checkpoint tapi tidak ada GPX, plan itu dipakai untuk rute baru pertama yang di-upload.
- Settings bisa di-export/import sebagai JSON (setting rider + plan rute yang sedang dibuka).
- Tile peta diambil dari OpenFreeMap, jadi area peta yang dilihat ikut ter-request ke server mereka.

## File rute: GPX dan FIT

Format dideteksi dari isi file (header `.FIT`), bukan dari ekstensi. FIT di-decode pakai decoder kecil buatan sendiri (`packages/engine/src/fitDecode.ts`) yang hanya membaca message `record` (posisi, waktu, altitude, power, HR) dan `course_point` (dipakai sebagai waypoint/checkpoint). Alasannya:
- `fit-file-parser` 6.2.10 (MIT) gagal membaca file Garmin asli ("Invalid FIT data record header").
- `@garmin/fitsdk` lisensinya membatasi redistribusi, padahal di web app kodenya ikut terkirim ke setiap browser.

Decoder ini mendukung compressed timestamp header, developer field, big/little endian, dan chained file. CRC yang tidak cocok atau file yang terpotong cuma dilaporkan sebagai warning, tidak menggagalkan parsing. Batasnya 100 MB dan 2 juta record (placeholder). `fit-file-parser` tetap dipakai sebagai devDependency untuk membuat fixture dan cross-check di test. File FIT tanpa GPS (indoor) ditolak.

## Import checkpoint dari CSV

Contoh: [`docs/checkpoints-sample.csv`](docs/checkpoints-sample.csv).

- **Delimiter** `,`, `;`, atau tab, dideteksi otomatis dari header. Desimal pakai koma (`12,5`) cuma diterima kalau delimiter-nya bukan koma (format Excel Indonesia). Field boleh pakai tanda kutip. Baris kosong dan baris yang diawali `#` diabaikan.
- **Kolom** (header tidak case-sensitive, alias dalam kurung):
  - `name` (nama, checkpoint): wajib.
  - `km` (jarak, jarak_km, distance_km), **atau** `lat` + `lon` (lng, longitude). Lat/lon di-snap ke titik rute terdekat, maksimal 2 km. Kalau dua-duanya diisi, `km` yang dipakai.
  - `cutoff`:
    - kosong = tanpa cutoff;
    - `36` / `36.5` / `+36` = jam sejak start;
    - `+36:30` = 36 jam 30 menit sejak start;
    - `2026-12-02 08:00` = jam dinding di **time zone event**.
    - `08:00` tanpa tanggal **ditolak** karena ambigu.
  - `stop_min` (stop) dan `sleep_min` (tidur): menit, 0–1440.
  - Kolom lain diabaikan dengan peringatan.
- **All-or-nothing:** kalau ada satu saja error, tidak ada yang diimpor dan semua error ditampilkan per baris dan kolom (contoh: `Baris 4, kolom cutoff: "08:00" ambigu …`). Import yang berhasil **mengganti** daftar checkpoint yang ada, setelah konfirmasi. Batasnya 256 KB dan 1000 baris.

## Time zone event

Start, cutoff jam dinding, jam tiba, dan sunrise/sunset ditampilkan dalam time zone event (IANA, contoh `Asia/Jakarta`). Field ini independen dari time zone perangkat; kalau dikosongkan, dipakai time zone perangkat. Konversinya cuma pakai `Intl` (tanpa database tz tambahan):
- Jam yang tidak ada saat DST maju digeser ke sesudah lompatan.
- Jam yang terjadi dua kali saat DST mundur memakai yang pertama.
- Dua kasus di atas sama-sama memunculkan warning.
- Durasi dihitung dalam jam nyata. Contoh: 20:00 → 08:00 di New York saat DST mundur = 13 jam.

## Model (ringkas)

- Speed dari persamaan power steady-state: gravity + rolling + aero, drivetrain loss 2,5%, ρ dari altitude (ISA), dengan cap max speed dan min speed.
- Elevasi di-resample tiap 100 m, di-smooth pakai moving average, dan ascent dihitung pakai hysteresis.
- Fatigue: power turun linear per jam riding sampai lantai tertentu. Sleep memulihkan sebagian.
- Stop: menit per 100 km. Sleep: tiap N jam riding.

## Strategi: checkpoint, tidur, malam

- **Checkpoint** bisa diambil dari waypoint GPX (`<wpt>`) atau course point FIT, yang di-snap ke titik rute terdekat (maksimal 2 km dari rute; yang lebih jauh dilewati dan ditampilkan). Checkpoint juga bisa ditambah, diedit, atau dihapus manual. Tiap checkpoint punya stop (menit), tidur opsional (menit), dan cutoff opsional:
  - *elapsed*: jam sejak start.
  - *clock*: jam dinding di time zone event (lihat bagian Time zone event).
- Hasil per checkpoint: jam tiba di tiap skenario, sisa waktu terhadap cutoff, dan status `OK` / `tipis` (sisa < margin, default 60 menit) / `telat`. Kalau ada yang tipis atau telat, muncul peringatan.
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
