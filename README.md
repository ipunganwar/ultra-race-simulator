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
pnpm backtest ride.fit --mass 93 --flat-speed 24 --fatigue 1.8 --climb-pct 160 --descent-pct 10 --threshold 1 --max-speed 30 \
  --stops 130 --sleep-after 11 --sleep-min 465 --night-pct 89
# Kalibrasi speed mode dari beberapa ride + leave-one-out (simpan file pribadi di data/private/, folder ini di-gitignore)
pnpm calibrate data/private/*.fit data/private/*.gpx [--mass 93] [--long-stop 60] [--json data/private/report.json]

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
  - `clock` ("Jam tertentu (malam)"): tidur kalau jam lokal event sudah masuk jendela tidur (default mulai 23:00, selama 4 jam) **dan** sudah riding minimal N jam sejak start atau tidur terakhir (default 6). Rider bangun jam tertentu (default 05:00), dan durasinya di-clamp ke min–max (default 180–600 mnt). Kalau jam bangun dikosongkan, dipakai durasi tetap (`Durasi tidur interval`), tetap kena clamp. Ada dua aturan tambahan:
    - *gas terus*: kalau estimasi sisa riding < N jam (default 0 = mati), jendela tidur dilewati;
    - *safety*: kalau sudah melek ≥ N jam (default 30), rider tidur di mana pun, jam berapa pun.
    Butuh waktu start dan time zone event. Tanpa waktu start dipakai aturan interval (tiap N jam riding), dan muncul peringatan. **Ini mode default** sejak uji 4 ride (lihat Kalibrasi). Skenario optimis/konservatif mengalikan durasi tidur dengan faktor stop (±25%), setelah clamp.
  - `none`: tanpa tidur.
  - Tidur memulihkan 50% fatigue (placeholder).
- **Malam:** posisi matahari dihitung sendiri pakai algoritma NOAA/Meeus (tanpa dependency runtime dan aman dipakai di worker). Hasilnya dites terhadap `suncalc`: sunrise/sunset dalam ±2 menit. Segmen dianggap malam kalau elevasi matahari < −0,833° di posisi dan jam segmen itu. Saat malam, power dikali faktor malam (default 90%) dan speed di-cap (default 45 km/h). **Dua angka ini placeholder, belum dikalibrasi.** Butuh waktu start; tanpa waktu start, efek malam tidak dihitung dan muncul peringatan.
- Event (checkpoint/tidur) dijalankan di akhir segmen 100 m tempat event itu berada, jadi error posisinya ≤ 100 m.

## Back-test: cara baca hasilnya

`pnpm backtest` mensimulasikan rute dari ride yang sudah direkam dengan power konstan (rata-rata atau NP dari file), tanpa fatigue, stop, atau tidur. Hasilnya dibandingkan dengan moving time aktual (interval < 3 km/h dihitung berhenti). Ini cuma menguji model kecepatan (CdA, Crr, massa, smoothing), bukan model stop atau fatigue. Error negatif artinya model terlalu optimis. Untuk ride tanpa power, pakai `--flat-speed` (speed mode). Kalau ditambah `--stops`, prediksi elapsed time (stop, tidur interval, efek malam) juga ikut dibandingkan.

## Kalibrasi (speed mode, tanpa power meter)

Default planner memakai **speed mode**. Angka yang ditandai "kalibrasi" di form diambil dari 4 ride asli pemilik app. File-nya ada di `data/private/` dan tidak pernah di-commit.

**Massa:** rider 82 kg + sepeda ~11 kg = **93 kg** (dari pemilik). Berat bawaan (tas, air, makanan) belum diketahui. Field-nya terpisah dan default 0 (placeholder), jadi kalibrasi di bawah menganggap bawaan 0. Kalau di ride aslinya ada bawaan, massa sebenarnya lebih besar, dan faktor tanjakan ikut menyerap selisihnya. Setting lama yang masih berisi default lama yang tidak pernah diubah (70 + 14) otomatis diganti ke 82 + 11.

| Ride | Jarak | Ascent (engine / perangkat) | Elapsed | Moving | Stop | Long stop (≥ 60 mnt) |
|---|---|---|---|---|---|---|
| A (FIT) | 218 km | 1.255 / 1.899 m | 14j41 | 10j33 | 28% | tidak ada |
| B (FIT) | 581 km | 967 m / – | 57j41 | 27j35 | 52% | 535 mnt setelah 12,1 j riding, 484 mnt setelah 21,2 j (malam, rekaman di-pause) |
| C (GPX) | 499 km | 1.011 m / – | 41j44 | 24j29 | 41% | 375 mnt setelah 12,4 j (malam, rekaman di-pause) |
| D (FIT, hilly) | 233 km | 2.073 / 2.925 m | 21j52 | 12j03* | 45% | 85 mnt dan 75 mnt, sore hari (15:54 dan 17:25 WIB), bukan tidur. Tembus malam tanpa tidur, finish 03:57 WIB |

\* Moving time perangkat 12j15. Bedanya karena di sini interval < 3 km/h dihitung berhenti. Jarak hasil decode 232,8 km (perangkat 231,5 km).

**Cara kerja `pnpm calibrate`** (`packages/engine/src/calibrate.ts`):
- Interval < 3 km/h dihitung berhenti.
- Gap rekaman > 10 menit dipecah: jarak ÷ median speed ride dihitung riding, sisanya berhenti.
- Stop yang dipisah riding < 2 menit digabung jadi satu stop.
- Speed per kelas grade dihitung di bin 100 m, elevasinya di-smooth dengan cara yang sama seperti engine.
- Fatigue = regresi linear speed datar (|grade| < 1%) terhadap jam riding. Hasilnya dikonversi ke power lewat elastisitas fisika di 24 km/h (≈ 2,4).
- Faktor tanjakan, faktor turunan, threshold grade, dan max speed di-fit ke speed per kelas grade, **bukan** ke total waktu.
- Ada tiga model tidur yang dibandingkan:
  - **interval (stats)**: tiap N jam, durasi dari statistik long stop;
  - **interval (tuned)**: N jam dan durasi di-grid ke error elapsed;
  - **clock (tuned)**: grid jam mulai 21:00–23:30, min riding {6, 8, 10} j, bangun 05:00–07:30, gas terus {0, 2, 4} j. Nilai yang di-fix: jendela 4 j, clamp 180–600 mnt, safety 30 j.
- Setiap ride diprediksi pakai parameter hasil fit dari **ride lain** (leave-one-out). Satu run penuh sekitar 9 menit untuk 4 ride.

**Hasil leave-one-out, 4 ride** (error moving / elapsed; CdA 0,32, Crr 0,0045; long stop ≥ 60 mnt):

| Ride yang diprediksi | interval (stats), 84 kg | interval (stats), 93 kg | interval (tuned), 93 kg | **clock (tuned), 93 kg** | Tidur aktual vs clock |
|---|---|---|---|---|---|
| A 218 km | +1,9 / +43,8% | +6,6 / +47,2% | +6,8 / +39,3% | +7,5 / **+12,6%** | 0 vs 0 |
| B 581 km | −3,1 / −9,4% | −1,2 / −8,5% | +1,0 / −14,2% | +0,9 / −9,0% | 2 vs 2 |
| C 499 km | −5,4 / +19,1% | −6,4 / +18,5% | −5,3 / −1,7% | −5,4 / **−1,8%** | 1 vs 1 |
| D 233 km | −0,4 / +13,5% | −0,2 / +13,6% | +0,3 / −21,5% | +0,3 / −21,5% | 0 vs 0 |
| rata-rata \|moving\| / \|elapsed\| | 2,7 / 21,4% | 3,6 / 21,9% | 3,4 / 19,2% | 3,5 / **11,2%** | |
| RMS elapsed | 25,3% | 26,6% | 23,5% | **13,3%** | |
| Range skenario berisi aktual | 2/4 | 2/4 | 1/4 | 2/4 | |
| Jumlah tidur yang benar | 0/4 | 0/4 | 3/4 | **4/4** | |

Dengan long stop ≥ 180 mnt (jeda sore D dihitung stop biasa), `clock` tetap menang: rata-rata |elapsed| 10,9% vs 28,2% (interval stats) dan 19,1% (interval tuned).

**Kesimpulan dan default yang berubah:**
- **Mode tidur default sekarang `clock`.** Di uji 3 ride hasilnya masih seri. Dengan 4 ride, error elapsed rata-ratanya kira-kira separuh error interval (11% vs 19–22%), dan jumlah tidurnya benar di keempat ride.
  - Interval (stats) memasukkan jeda sore D sebagai "tidur". Akibatnya interval jadi tiap 6–8 j, dan ride A kena tidur palsu (+44%).
- **Parameter `clock` (fit gabungan 4 ride):**
  - mulai 23:00, bangun 05:00, min riding 6 j, gas terus 0. "Gas terus" jadi tidak perlu karena C sudah selesai sebelum jendela 23:00 di malam kedua.
  - **05:00 dan 6 j adalah batas grid.** Nilai sebenarnya mungkin di luar grid.
- **Massa default 82 + 11 (+ bawaan 0).**
  - Speed datar tidak berubah (23,8 km/h).
  - Power ekuivalennya naik 83 → 86 W.
  - Faktor tanjakan hasil fit gabungan naik 150% → 160%. Default 160% tetap.
  - Prediksi moving out-of-sample **tidak membaik** dengan massa asli (rata-rata |moving| 2,7% → 3,6%). Selisihnya terutama dari ride A: di 93 kg, grid memilih threshold ±0,5%, bukan ±1%. Jadi massa asli dipakai karena itu faktanya, bukan karena akurasinya naik.
- **Tidak diubah:** speed datar 24, fatigue 1,8, stop 130 mnt/100 km, power malam 89%, interval 11 j / 465 mnt (dipakai sebagai fallback kalau start belum diisi). Fit gabungan 4 ride memberi 23,8 / 1,5 / 139 / 91 / 12 j·360 mnt (tuned). Bedanya kecil dan belum terbukti lebih baik out-of-sample.

### Model stop vs medan (uji 4 ride, belum dipakai)

Keempat ride sama-sama touring solo, jadi bisa dibandingkan. Stop non-tidur adalah semua stop < 180 mnt: stop pendek plus jeda siang. Stop ≥ 180 mnt (375–535 mnt, semuanya malam) dihitung tidur. Climb diukur dari ascent engine.

| Ride | Climb (m/km) | Stop non-tidur (mnt/100 km) | Stop non-tidur (mnt/jam riding) |
|---|---|---|---|
| A 218 km | 5,75 | 113,8 | 23,5 |
| B 581 km | 1,66 | 135,3 | 28,5 |
| C 499 km | 2,03 | 132,1 | 26,9 |
| D 233 km | 8,90 | 252,8 | 48,8 |

Climb **tidak** menjelaskan stop secara konsisten. A cukup hilly tapi stop-nya paling sedikit, sedangkan D paling hilly dan stop-nya paling banyak.

Ada empat model stop yang diuji (`pnpm calibrate … --stop-models`). Tiap model dapat fit tidur `clock` sendiri, dan semuanya leave-one-out.

| Ride (LOO elapsed) | S0: stop < 60 mnt per km (sekarang) | S1: non-tidur per km | S2: non-tidur = a + b·climb | S3: non-tidur per jam riding |
|---|---|---|---|---|
| A | +12,6% | +15,6% | +26,9% | +17,6% |
| B | −9,0% | −6,3% | −19,5% | −6,3% |
| C | −1,8% | +0,1% | +2,5% | −0,4% |
| D | −21,5% | −21,5% | −27,6% | −20,1% |
| MAE / RMS | **11,2 / 13,3%** | 10,9 / 13,7% | 19,1 / 21,6% | 11,1 / 13,7% |

**Keputusan: default tidak diubah.** Tidak ada model yang menang di MAE **dan** RMS sekaligus.
- S1 dan S3 sedikit lebih baik di MAE, tapi RMS-nya lebih buruk. Bedanya juga jauh di bawah noise yang wajar untuk 4 ride.
- S2 (climb) jelas overfit: kemiringannya berubah dari +17 jadi −5 mnt/100 km per m/km, tergantung ride mana yang ditinggal.
- Error D (−20 s/d −28%) tidak bisa diprediksi dari tiga ride lain, dengan model mana pun. D cuma satu titik, jadi belum ketahuan apakah ini efek tanjakan, panas, atau memang hari itu.
- Satu perubahan kecil: batas `stopMinPer100Km` dinaikkan dari 240 ke 600, karena rate D yang terukur (253) sebelumnya tidak bisa diisi di form.

### Preset pemula (`beginnerPreset`)

Ada tiga pilihan untuk pemula (`packages/engine/src/presets.ts`): level (santai / sedang / kencang), gaya istirahat (tidur-malam / gas-terus / sering-berhenti), dan opsional berat badan. Bisa juga pilih durasi tidur tetap (`sleepHours`, 0 = tanpa tidur, atau kelipatan 0,5 jam dari 0,5 sampai 10; `SLEEP_HOUR_OPTIONS` 1,5 / 3 / 4,5 / 6 jam adalah saran chip), stop pendek manual (`stopMinPer100Km`), speed datar (`flatSpeedKmh`), dan/atau speed tanjakan (`climbSpeedKmh`). Pilihan itu diubah jadi setting planner lengkap yang sudah divalidasi zod, plus `meta.confidence`. Isinya `"dikalibrasi"` hanya untuk sedang + tidur-malam tanpa `sleepHours`, `stopMinPer100Km`, `flatSpeedKmh`, dan `climbSpeedKmh`; kombinasi lain (termasuk kalau durasi tidur, stop pendek, atau speed diisi manual) `"perkiraan kasar"`.

**Data PBP 2023:**
- **Sumber:** spreadsheet resmi "Palmarès Paris-Brest-Paris Randonneur 2023" dari Audax Club Parisien, diunduh sekali (diakses 2026-11-23).
  - Situs ACP tidak punya syarat pakai yang melarang, dan robots.txt-nya cuma menutup `/wp-admin/`.
  - pbpresults.com **tidak** dipakai: itu salinan tidak resmi, dan robots.txt-nya memblokir crawler AI.
- **Penyimpanan:** file mentahnya cuma ada di `data/private/`. Di repo hanya ada rasio agregat, tanpa data per rider.
- **Filter:** `VE` (sepeda solo), homologated.
- **Grup start:** disimpulkan dari huruf plat, karena waktu tiap huruf tidak pernah lewat batasnya:
  - A–E: 80 jam;
  - F–U: 90 jam;
  - W–Z dan `+`: 84 jam;
  - V (1 rider): dibuang.

| Grup | N homologated / start | P25 | P50 | P75 | P25/P50 | P75/P50 |
|---|---|---|---|---|---|---|
| 80 jam | 1042 / 1248 | 60,3 j | 69,5 j | 74,0 j | 0,868 | 1,065 |
| 84 jam | 667 / 871 | 70,3 j | 78,1 j | 80,8 j | 0,901 | 1,035 |
| **90 jam** (dipakai) | **3033 / 4176** | 80,5 j | 86,3 j | 88,0 j | **0,932** | **1,020** |

Ekor lambat grup 90 jam terpotong batas waktu: 27% yang start tidak homologated. Jadi P75/P50 = 1,020 terlalu kecil untuk "santai", dan harus dibaca sebagai batas bawah.

**Cara skala level:**
- Flat speed dikali k, dan stop per 100 km dibagi k.
- k dicari dengan bisection (`scripts/presets-fit.ts`) di ride B, 581 km, dengan start asli dan tidur-malam. Targetnya: elapsed ÷ elapsed(sedang) = rasio PBP.
- Hasilnya k santai = 0,977 dan k kencang = 1,090.

**Gaya istirahat:**
- **tidur-malam:** mode `clock` (default hasil kalibrasi). Tanpa `sleepHours`, bangun jam 05:00 (nilai terkalibrasi). Kalau `sleepHours` diisi dengan nilai > 0, jendela malam tetap dipakai, tapi durasinya dipatok persis selama itu (`clockWake` kosong, min/max clamp = durasi). `sleepHours: 0` (`SLEEP_HOURS_NONE`) mematikan tidur sama sekali (`sleepMode: "none"`), termasuk aturan aman 30 jam melek.
- **gas-terus:** jendela malam dimatikan (min riding 48 j). Rider cuma tidur kalau aturan safety melek 30 j kena, selama 180 mnt dengan durasi tetap.
  - Dasarnya: ride D melek ±22 j tanpa tidur, dan ride C gas terus di malam kedua.
  - 180 mnt itu **placeholder**, karena tidak ada data tidur singkat. Kalau `sleepHours` diisi dengan nilai > 0, placeholder itu diganti durasi pilihan pengguna. `sleepHours: 0` juga mematikan tidur sama sekali (`sleepMode: "none"`), jadi aturan 30 jam melek tidak jalan.
- **sering-berhenti:** stop 253 mnt/100 km, yaitu stop non-tidur terukur di ride D, bukan 130 (kecuali `stopMinPer100Km` diisi manual). Aturan tidurnya sama dengan tidur-malam, termasuk `sleepHours`.
- **`sleepHours` (opsional):** 0 (`SLEEP_HOURS_NONE`) = tanpa tidur (`sleepMode: "none"`), atau kelipatan 0,5 jam dari 0,5 sampai 10. `SLEEP_HOURS_MIN` = 0 agar stepper UI bisa turun ke 0; `SLEEP_HOURS_STEP` tetap 0,5. `SLEEP_HOUR_OPTIONS` (1,5 / 3 / 4,5 / 6 jam) hanya saran untuk chip di UI (0 tidak termasuk). Semua kombinasi dengan `sleepHours` (termasuk 0) belum dikalibrasi; untuk 0, data kalibrasi cuma punya satu ride tanpa tidur (ride D, 233 km), jadi akurasi untuk ride panjang tanpa tidur belum diketahui.
- **`stopMinPer100Km` (opsional):** mengganti angka dasar gaya istirahat (130 atau 253) dan **tidak** dibagi faktor level, karena ini angka yang diketik pengguna. Rentangnya sama dengan `PlannerSettingsSchema.stopMinPer100Km`. Kalau diisi, confidence selalu `"perkiraan kasar"`, dengan catatan "Stop pendek X mnt/100 km: input pengguna."
- **`flatSpeedKmh` (opsional):** mengganti speed datar hasil skala level dan **tidak** dikali faktor level. Rentangnya sama dengan `PlannerSettingsSchema.flatSpeedKmh` (10–50 km/j). Ini speed di jalan datar pada **awal** event (waktu masih segar); fatigue kemudian menurunkannya. Faktor level tetap membagi jatah stop, kecuali `stopMinPer100Km` juga diisi. Kalau diisi, confidence `"perkiraan kasar"`, dengan catatan "Speed datar X km/j: input pengguna (speed awal waktu masih segar; fatigue menurunkannya)."
- **`climbSpeedKmh` (opsional):** speed khas di tanjakan acuan `CLIMB_REF_GRADE_PCT` (5%, patokan tanjakan sedang, bukan hasil fit). Engine mengubahnya jadi `climbPowerPct` = 100 × tenaga untuk menahan speed itu di 5% ÷ tenaga datar (`basePowerFromSettings` setelah speed datar dan massa diterapkan), dibulatkan ke bilangan bulat. Speed tanjakan harus 3–30 km/j (`ClimbSpeedKmhSchema`) dan lebih kecil dari speed datar yang dipakai. Kalau hasil tenaganya di luar 50–200%, dilempar `ZodError` (tidak dipotong diam-diam), misalnya "Speed tanjakan X km/j nggak cocok dengan speed datar Y km/j (butuh tenaga Z% dari datar; batas 50–200%)." `climbSpeedFromSettings(settings, gradePct?)` adalah kebalikannya: speed tunak (km/j, 1 desimal, tanpa fatigue) di tanjakan itu, untuk prefill di UI. `climbSpeedBounds(input)` mengembalikan rentang inklusif (kelipatan 0,1 km/j) yang akan diterima `beginnerPreset` untuk input itu (mengabaikan `input.climbSpeedKmh`); kalau tidak ada nilai yang valid, dilempar `ZodError`. Kalau diisi, confidence `"perkiraan kasar"`.
- **`stopRateFromTotalHours` / `totalHoursFromStopRate`:** helper untuk UI (engine di sini tidak tahu rutenya) yang mengubah total jam istirahat di luar tidur ↔ menit per 100 km (dibulatkan). Jarak harus lebih dari 0 km, jam ≥ 0, dan keduanya harus angka biasa (bukan NaN/Infinity). Hasil ratenya divalidasi dengan `PlannerSettingsSchema.stopMinPer100Km` (0–600); kalau kelewatan (misalnya 6 j di rute 50 km = 720) dilempar `ZodError`, tidak dipotong.

**Finish di ride B (581 km, aktual 57j41)**, base scenario. Angka dari `presets-fit.ts`:

| Level | tidur-malam | gas-terus | sering-berhenti |
|---|---|---|---|
| santai (24→23,4 km/h) | 53,3 j | 45,3 j | 65,4 j |
| sedang (24 km/h) | 52,2 j | 44,1 j | 63,9 j |
| kencang (26,2 km/h) | 48,6 j | 40,1 j | 59,1 j |

Catatan:
- Sedang/tidur-malam di ride ini −9,6% dari aktual. Ini in-sample, karena ride B ikut dalam kalibrasi.
- Jarak santai vs sedang cuma +2%, karena ekor lambat PBP terpotong batas waktu.
- Gas-terus jauh lebih cepat karena tidurnya cuma 1 × 3 jam. Angka itu bergantung pada placeholder 180 mnt.

**Durasi tidur (`sleepHours`) di ride B, level sedang (aktual 57j41):**

| sleepHours | tidur-malam | gas-terus |
|---|---|---|
| (default) | 52,2 j (2 tidur, 12,0 j; dikalibrasi) | 44,1 j (1 × 3 j) |
| 1,5 j | 43,6 j (2 × 1,5 j) | 42,6 j (1 × 1,5 j) |
| 3 j | 46,5 j (2 × 3 j) | 44,1 j (1 × 3 j) |
| 4,5 j | 49,4 j (2 × 4,5 j) | 45,7 j (1 × 4,5 j) |
| 6 j | 52,2 j (2 × 6 j) | 47,3 j (1 × 6 j) |

Di ride ini default tidur-malam kebetulan sama dengan pilihan 6 j, karena jendela 23:00–bangun 05:00 juga ±6 jam; itu bukan identitas umum. Default gas-terus sama dengan 3 j karena placeholder-nya 180 mnt. Semua baris `sleepHours` adalah perkiraan kasar.

**Batasan, harus dibaca:**
- Empat ride itu masih bukti yang lemah.
- D (hilly, banyak stop: 184 mnt/100 km) jauh dari tiga ride lain. Akibatnya stop D di-underestimate (elapsed −21%) dan A di-overestimate saat D ikut fit. Model stop masih "rata-rata per km", belum tergantung medan atau jenis event.
- Fatigue tercampur dengan malam, panas, angin, dan medan.
- Bawaan belum diketahui (dianggap 0).
- Max speed 30 adalah nilai terendah yang dicoba di grid.
- Ascent dari engine (smoothing 500 m) lebih rendah dari ascent perangkat (A: 1.255 vs 1.899 m; D: 2.073 vs 2.925 m).
- Ride diasumsikan di zona `Asia/Jakarta` (`--tz`).
- Semua angka tetap bisa diubah di form.
