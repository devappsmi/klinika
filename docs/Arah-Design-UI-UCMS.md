# Arah Design UI — Layar Encounter UCMS

| | |
|---|---|
| **Dasar** | ADR-001 (cloud, Node/TS, PWA) · ADR-002 (frontend Vue/Nuxt/Vuetify) · Rencana Phase 1 Revisi · UCMS Interface Prototype modul 4 |
| **Kanvas** | Encounter / konsultasi — layar tersibuk di UCMS (FR-CLN-001…018) |
| **Status** | **Diputuskan — OD-21** (PO Firman, 26 Okt 2026): arah **02 Patient Shell** sebagai dasar + **gerbang pengakuan alergi** dari arah 03 |
| **Artefak** | Halaman perbandingan interaktif, empat arah, mode terang & gelap |
| **Tanggal** | 21 Okt 2026 · diputuskan 26 Okt 2026 |

---

## 0. Keputusan OD-21

**Arah 02 Patient Shell, dengan gerbang pengakuan alergi dari arah 03** — persis rekomendasi §3.
Arah ini sudah dipakai sejak irisan MVP klinis (24 Okt) sebagai keputusan sementara; kini resmi.

| Elemen | Sudah dibangun | Di mana |
|---|---|---|
| Rail navigasi yang menyusut saat pasien dibuka | Ya; tooltip saat menyusut, label saat diperlebar (tombol menu) | `layouts/default.vue` |
| Header pasien dengan pil alergi permanen | Ya; di rekam pasien dan di layar kunjungan | `PatientHeader.vue`, `AllergyPill.vue` |
| **Gerbang pengakuan alergi** | Ya: konsultasi terkunci sampai dokter mengakui alergi, atau mencatat jawaban pasien bila belum pernah ditanya; siapa dan kapan dicatat di kunjungan (`POST /v1/encounters/:id/allergies-reviewed`) | `AllergyGate.vue` |
| Peringatan keras di resep dan penyerahan obat | Ya, ditegakkan server: tanda tangan resep dan penyerahan wajib meninjau alergi; alasan wajib bila alergi cocok atau belum pernah ditanya | `prescriptions.ts`, `dispensing.ts` |
| Turun ke 1024 px tanpa tata letak kedua | Ya; diuji di setiap irisan, juga dengan pseudo-locale | uji browser |

Gerbang konsultasi saat ini ditegakkan di layar; di server yang ditegakkan adalah peninjauan
alergi saat tanda tangan resep dan penyerahan obat. Bila tanda tangan kunjungan juga harus
mensyaratkan pengakuan alergi di server, itu perubahan kecil tersendiri.

Yang tetap terbuka ada di §5. Frontend kini Vue/Nuxt/Vuetify (ADR-002), bukan React; nama
tiket di §4 mengikuti backlog lama.

---

## 1. Mengapa Encounter yang dipakai sebagai kanvas

Encounter memuat identitas pasien, vital sign, catatan SOAP, diagnosis berkode, resep, dan
sign-off praktisi — dalam satu sesi, sering di bawah tekanan waktu. Design yang berhasil di
layar ini akan berhasil di dua belas modul lainnya; yang gagal di sini akan gagal di mana pun.

Keempat arah memakai **data klinis yang identik** (Marcus Webb, 47, MRN-004182, alergi
penisilin berat, ENC-029441, BP 148/92 di atas target untuk I10) sehingga yang dibandingkan
benar-benar hanya design, bukan isi.

---

## 2. Empat arah

| | Pendirian navigasi | Bahasa visual | Penanganan alergi |
|---|---|---|---|
| **01 Workstation** | Sidebar penuh 186 px, 13 modul berlabel, selalu terlihat. Nol klik untuk pindah modul | Padat, tipe kecil, garis rambut, grid vital lima kolom. Biru baja, IBM Plex Sans/Mono | Palang merah penuh di bawah identitas, tidak dapat ditutup |
| **02 Patient Shell** | Rail ikon 54 px; begitu pasien dibuka, muncul navigasi sekunder milik pasien (Overview, Encounter, Medications, Results, History) | Kartu bersudut lembut, netral hangat, aksen teal, ruang lebih longgar. Source Sans 3 | Pil merah permanen di header pasien, ikut ke semua tab pasien |
| **03 Guided Flow** | Tanpa chrome. Alur enam langkah: Identitas → Keluhan & vital → Pemeriksaan → Diagnosis → Rencana & resep → Sign-off | Satu kolom 580 px, serif Lora untuk judul langkah, aksen akromatik sehingga hijau/kuning/merah hanya berarti semantik | **Gerbang pengakuan** — langkah berikutnya terkunci sebelum alergi diakui |
| **04 Split Record** | Tab modul di atas, layar dibelah permanen: kiri rekam baca-saja, kanan pekerjaan aktif | Dua nada permukaan, garis pembagi tegas, mono untuk kode & ID, aksen plum. Barlow | Blok merah di puncak panel rekam, tidak ikut tergeser saat panel kerja discroll |

### Lebar minimum

`01` 1280 px · `02` 1024 px · `03` **390 px** · `04` 1100 px

---

## 3. Rekomendasi

**Arah 02 Patient Shell sebagai dasar, dengan gerbang alergi dari arah 03.**

Alasannya bukan estetika melainkan tiga keputusan yang sudah diambil:

1. **Country-agnostic dan gratis penuh** — penggunanya tidak dapat diasumsikan terlatih, sehingga
   kepadatan arah 01 menjadi beban, bukan keuntungan.
2. **Berbasis cloud** — perangkatnya tidak dapat diasumsikan desktop lebar. Arah 01 dan 04
   masing-masing butuh 1280 px dan 1100 px.
3. **PWA luring (WS-9) ada di rencana P1** — tata letak harus turun ke tablet tanpa desain kedua.
   Hanya arah 02 dan 03 yang memenuhi ini.

Arah 04 paling benar secara klinis — riwayat dan catatan baru terbaca bersamaan — tetapi paling
mahal: dua panel dengan scroll independen plus tata letak tumpuk untuk layar sempit. Kapasitas
frontend di Phase 1 sudah terpakai 100% (lihat `Backlog-P1-ClickUp.md` §4), jadi arah termahal
adalah arah yang paling mungkin tidak selesai.

### Satu elemen yang sebaiknya diambil apa pun pilihan arahnya

**Gerbang pengakuan alergi dari arah 03.** Pil merah di header sudah baik, tetapi pil dapat
diabaikan; gerbang tidak. Ini satu-satunya elemen di keempat arah yang kegagalannya membahayakan
pasien, bukan sekadar memperlambat staf.

---

## 4. Konsekuensi arah 02 (kini berlaku)

| Hal | Dampak |
|---|---|
| Tiket `86ez01hnw` (kerangka React, W1) | Sistem desain dibangun dengan netral hangat + aksen teal, kartu bersudut lembut, dan rail ikon sejak awal |
| Tiket `86ez01hpu` (WS-9 PWA, kondisional OD-15) | Lebih murah — arah 02 sudah turun ke tablet lanskap tanpa tata letak kedua |
| Rail ikon tanpa label | Perlu tooltip **dan** label saat rail diperlebar; staf baru tidak menemukan ikon tanpa salah satunya |
| Gerbang alergi | Tiket baru di P2 modul Encounter, bukan di P1 — tetapi keputusannya diambil sekarang supaya kerangka komponen menyiapkan tempatnya |

---

## 5. Yang belum diputuskan

- **Warna merek.** Aksen teal pada arah 02 adalah usulan, bukan merek Syntechmi. Bila ada
  palet merek, aksen diganti dan sisa sistem tetap berlaku.
- **Kepadatan sebagai setelan.** Belum dieksplorasi. Klinik ramai mungkin ingin versi padat dari
  arah yang sama — ini dapat menjadi preferensi pengguna, bukan arah design terpisah.
- **Layar lain.** Keempat arah baru diuji pada Encounter. Billing/kasir dan Pharmacy punya
  tuntutan tabel yang berbeda dan sebaiknya diuji sebelum arah dikunci.
