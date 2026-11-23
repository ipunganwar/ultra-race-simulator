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

# Back-test model terhadap ride yang sudah direkam (GPX/FIT dengan waktu; power opsional)
pnpm backtest path/ke/ride.fit --mass 85 [--cda 0.32] [--crr 0.0045] [--np] [--power 180] [--json]
# Tanpa power meter (speed mode), plus prediksi elapsed time:
pnpm backtest ride.fit --mass 84 --flat-speed 24 --fatigue 1.8 --climb-pct 160 --descent-pct 10 --threshold 1 --max-speed 30 \
  --stops 130 --sleep-after 11 --sleep-min 465 --night-pct 89
# Kalibrasi speed mode dari beberapa ride + leave-one-out (simpan file pribadi di data/private/, folder ini di-gitignore)
pnpm calibrate data/private/*.fit data/private/*.gpx [--mass 84] [--long-stop 60] [--json data/private/report.json]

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
  - `clock` ("Jam tertentu (malam)"): tidur kalau jam lokal event sudah masuk jendela tidur (default mulai 22:00, selama 4 jam) **dan** sudah riding minimal N jam sejak start atau tidur terakhir (default 6). Rider bangun jam tertentu (default 06:30), dan durasinya di-clamp ke min–max (default 180–600 mnt). Kalau jam bangun dikosongkan, dipakai durasi tetap (`Durasi tidur interval`), tetap kena clamp. Ada dua aturan tambahan:
    - *gas terus*: kalau estimasi sisa riding < N jam (default 2), jendela tidur dilewati;
    - *safety*: kalau sudah melek ≥ N jam (default 30), rider tidur di mana pun, jam berapa pun.
    Butuh waktu start dan time zone event; tanpa waktu start tidak ada tidur yang dihitung (muncul peringatan). Skenario optimis/konservatif mengalikan durasi tidur dengan faktor stop (±25%), setelah clamp.
  - `none`: tanpa tidur.
  - Tidur memulihkan 50% fatigue (placeholder).
- **Malam:** posisi matahari dihitung sendiri pakai algoritma NOAA/Meeus (tanpa dependency runtime dan aman dipakai di worker). Hasilnya dites terhadap `suncalc`: sunrise/sunset dalam ±2 menit. Segmen dianggap malam kalau elevasi matahari < −0,833° di posisi dan jam segmen itu. Saat malam, power dikali faktor malam (default 90%) dan speed di-cap (default 45 km/h). **Dua angka ini placeholder, belum dikalibrasi.** Butuh waktu start; tanpa waktu start, efek malam tidak dihitung dan muncul peringatan.
- Event (checkpoint/tidur) dijalankan di akhir segmen 100 m tempat event itu berada, jadi error posisinya ≤ 100 m.

## Back-test: cara baca hasilnya

`pnpm backtest` mensimulasikan rute dari ride yang sudah direkam dengan power konstan (rata-rata atau NP dari file), tanpa fatigue, stop, atau tidur. Hasilnya dibandingkan dengan moving time aktual (interval < 3 km/h dihitung berhenti). Ini cuma menguji model kecepatan (CdA, Crr, massa, smoothing), bukan model stop atau fatigue. Error negatif artinya model terlalu optimis. Untuk ride tanpa power, pakai `--flat-speed` (speed mode). Kalau ditambah `--stops`, prediksi elapsed time (stop, tidur interval, efek malam) juga ikut dibandingkan.

## Kalibrasi (speed mode, tanpa power meter)

Default planner sekarang memakai **speed mode**. Angka yang ditandai "kalibrasi" di form diambil dari 3 ride asli pemilik app. File-nya ada di `data/private/` dan tidak pernah di-commit.

| Ride | Jarak | Elapsed | Moving | Stop | Long stop (≥ 60 mnt) |
|---|---|---|---|---|---|
| A (FIT) | 218 km | 14j41 | 10j33 | 28% | tidak ada |
| B (FIT) | 581 km | 57j41 | 27j35 | 52% | 535 mnt setelah 12,1 j riding, 484 mnt setelah 21,2 j (malam hari, rekaman di-pause) |
| C (GPX) | 499 km | 41j44 | 24j29 | 41% | 375 mnt setelah 12,4 j (malam hari, rekaman di-pause) |

**Cara kerja `pnpm calibrate`** (`packages/engine/src/calibrate.ts`):
- Interval < 3 km/h dihitung berhenti.
- Gap rekaman > 10 menit dipecah: jarak ÷ median speed ride dihitung riding, sisanya berhenti.
- Stop yang dipisah riding < 2 menit digabung jadi satu stop.
- Speed per kelas grade dihitung di bin 100 m, elevasinya di-smooth dengan cara yang sama seperti engine.
- Fatigue = regresi linear speed datar (|grade| < 1%) terhadap jam riding. Hasilnya dikonversi ke power lewat elastisitas fisika di 24 km/h (≈ 2,4).
- Faktor tanjakan, faktor turunan, threshold grade, dan max speed di-fit ke speed per kelas grade, **bukan** ke total waktu.
- Setiap ride diprediksi pakai parameter hasil fit dari **ride lain** (leave-one-out).

**Hasil leave-one-out** (asumsi total massa 84 kg, CdA 0,32, Crr 0,0045):

| Ride yang diprediksi | Moving | Elapsed | Range skenario berisi aktual? | Default lama (power 143 W) |
|---|---|---|---|---|
| A 218 km | +1,7% | +6,2% | ya (14j04–17j10) | moving −22%, elapsed −39% |
| B 581 km | +0,4% | −9,1% | ya (45j43–59j25) | moving −24%, elapsed −58% |
| C 499 km | −5,3% | +22,1% | **tidak** (model tidur 2×, aktual 1×) | moving −26%, elapsed −49% |

**Default hasil gabungan 3 ride:**
- speed datar di awal: 24 km/h (≈ 85 W);
- fatigue: 1,8 %/jam riding (speed datar turun 0,6–1,0 %/jam);
- power tanjakan 160% dan power turunan 10%, mulai dari grade ±1%;
- max speed: 30 km/h;
- stop pendek: 130 mnt/100 km;
- tidur: tiap 11 jam riding, 465 mnt;
- power malam: 89% (speed datar malam 4–7% lebih lambat).

**Batasan, harus dibaca:**
- Tiga ride itu bukti yang lemah.
- Fatigue tercampur dengan malam, panas, angin, dan medan.
- Massa rider tidak diketahui, sehingga faktor tanjakan menyerap error massa. Kalau massa diubah, kecepatan tanjakan ikut berubah.
- Max speed 30 adalah nilai terendah yang dicoba di grid.
- Model tidur interval tidak bisa meniru pola "tidur malam jam 22–23": inilah sumber error elapsed terbesar (C +22%). Mode `clock` sudah dicoba untuk ini; lihat di bawah.
- Ascent dari engine (smoothing 500 m) lebih rendah dari ascent perangkat. Contoh ride A: 1.255 m vs 1.899 m.
- Semua angka tetap bisa diubah di form.

### Model tidur jam (`clock`) vs interval

Pembanding diuji leave-one-out di 3 ride yang sama, dengan model speed/stop yang sama. Yang beda cuma model tidurnya:
- **interval (stats)**: default yang sekarang dipakai. Parameternya diambil dari statistik long stop.
- **interval (tuned)**: jam dan durasi di-grid ke error elapsed. Ini pembanding yang adil buat `clock`, karena `clock` juga di-fit ke elapsed.
- **clock (tuned)**: grid jam mulai 21:00–23:30, min riding {6, 8, 10} j, jam bangun 05:00–07:30, gas terus {0, 2, 4} j. Nilai yang di-fix: jendela 4 j, clamp 180–600 mnt, safety 30 j.

| Ride (LOO) | interval (stats) moving / elapsed | interval (tuned) | clock (tuned) | Tidur aktual vs model (stats / tuned / clock) |
|---|---|---|---|---|
| A 218 km | +1,7% / +6,2% | +1,7% / +6,2% | +1,7% / +6,2% | 0 vs 0 / 0 / 0 |
| B 581 km | +0,4% / −9,1% | +2,4% / −17,6% (range **meleset**) | −0,2% / **−5,0%** | 2 (17j) vs 2 (12j30) / 1 (7j) / 2 (15j) |
| C 499 km | −5,3% / +22,1% (range **meleset**) | −3,9% / **+3,8%** | −4,9% / +24,8% | 1 (6j15) vs 2 (17j) / 1 (9j) / 2 (18j) |
| \|elapsed\| rata-rata | 12,5% | 9,2% | 12,0% | |
| RMS elapsed | 14,2% | 11,0% | 15,0% | |
| Range berisi aktual | 2/3 | 2/3 | 3/3 | |

**Kesimpulan: `clock` tidak terbukti lebih baik out-of-sample, jadi default tetap `interval` (11 j / 465 mnt).**
- `clock` menang jauh di B (−5% vs −9%).
- Tapi `clock` kalah di C (+25%). Di C, rider gas terus ke finish di malam kedua. Satu-satunya ride yang menunjukkan perilaku "gas terus" itu adalah C sendiri, jadi waktu C ditinggal (LOO), fit-nya memilih `gas terus = 0` dan model tidur 2×.
- Interval tuned malah punya rata-rata terbaik, tapi meleset di B, dan dengan 3 ride bedanya belum meyakinkan. Default interval juga tidak diubah.
- Kalau di-fit ke ketiga ride (in-sample), `clock` dapat elapsed +5,7 / −1,4 / +3,2%. Angka ini **bukan** bukti, karena dinilai dari data yang sama dengan yang dipakai fit.

**Default mode `clock`** (fit gabungan 3 ride, dipakai kalau user memilih mode ini):
- mulai tidur 22:00; bangun 06:30;
- min riding 6 j. Ini nilai terendah di grid dan lemah teridentifikasi; jam mulai jendela yang lebih banyak menentukan;
- gas terus kalau sisa < 2 j.
- Placeholder (tidak di-fit): jendela 4 j, clamp 180–600 mnt, safety 30 j melek.

Asumsi massa total 84 kg tetap berlaku. Ride diasumsikan di zona `Asia/Jakarta` (`--tz`). Run lengkap `pnpm calibrate` sekarang sekitar 5,5 menit.
