# BUSINESS REQUIREMENT DOCUMENT
## Universal Clinic Management System (UCMS)

**Version 1.3** | Global Product Specification | 23 Oktober 2026

Deployment: **Cloud multi-tenant** (dioperasikan Syntechmi) • Market: Global (country-agnostic)
• Target: Klinik rawat jalan

Edition: Free Core + Paid Add-ons • Language: English • Platform: Web (internet)

---

### Document Control

| Item | Description |
|---|---|
| Document | Business Requirement Document — Universal Clinic Management System |
| Version | **1.3 — edisi cloud multi-tenant** (menggantikan v1.2) |
| Date | 23 Oktober 2026 |
| Distribution model | **Software as a Service.** Klinik mendaftar sendiri di web; Syntechmi memasang, mengoperasikan, dan memelihara |
| Support model | Panduan swalayan untuk konfigurasi dan pemakaian; dukungan berbayar opsional |
| Target market | Klinik rawat jalan di negara mana pun; satu site di Free Core, multi-cabang sebagai edisi berbayar |
| Country strategy | Country-agnostic. Tidak ada integrasi nasional; aturan lokal lewat konfigurasi generik yang diatur klinik |
| Language | English saja saat peluncuran; dibangun siap-terjemah |
| Platform | Aplikasi web yang dilayani dari infrastruktur cloud Syntechmi |
| Related documents | **Function List & Rencana Development UCMS** (register fungsi otoritatif) · ADR-001 Tech Stack Cloud · ADR-002 Frontend Vue/Nuxt/Vuetify · Rencana Phase 1 Revisi · Arah Design UI |
| Status | Draft — memerlukan tinjauan product owner, klinis, dan legal (ToS, DPA, perlindungan data, lisensi terminologi) |

### Revision History

| Version | Date | Summary of changes |
|---|---|---|
| 1.0 | 16 Okt 2026 | Spesifikasi awal: multi-tenant SaaS, country-configurable, belum ada negara peluncuran. |
| 1.1 | 16 Okt 2026 | Distribusi gratis self-hosted; Indonesia-first dengan SATUSEHAT, add-on BPJS, dan Indonesia Country Pack. |
| 1.2 | 16 Okt 2026 | Produk global country-agnostic. SATUSEHAT, BPJS, dan Country Pack dihapus; lokalisasi generik; English-only; Integration API generik. |
| **1.3** | **23 Okt 2026** | **Kembali ke cloud multi-tenant.** Seluruh §5.10 distribusi self-hosted gugur (12 requirement); 11 fungsi cloud baru; 19 requirement berubah isinya. BR-025 dibalik — Syntechmi kini pemroses data. Tujuh NFR diganti. Stack: Node.js 26 + NestJS + PostgreSQL 18 RLS + Vue/Nuxt/Vuetify (ADR-001, ADR-002). Rencana rilis dan gerbang penerimaan ditulis ulang. |
| 1.3 (pembaruan) | 26 Okt 2026 | Keputusan PO dicatat di §15.2: **OD-05** (ICD-10 WHO 2019 + ICD-10-CM dibundel), **OD-21** (arah 02 Patient Shell + gerbang alergi), **OD-14 sementara** (VPS development: lewat IP dulu, lalu domain lewat Traefik), lisensi dibebaskan sementara. §4.7 dan UC-06: code set dipilih, bukan dimuat. **Ekspor data penuh (`FR-PLT-015`) ditahan sementara** (fitur dimatikan); wajib aktif kembali sebelum rilis publik (BR-026, §13.3). |
| 1.3 (pembaruan) | 16 Nov 2026 | Atas permintaan PO ditambahkan kelompok **Orders & Diagnostic Results** (`FR-ORD-001…008`, §5.14 register fungsi): order lab/radiologi, status order, hasil terstruktur dengan nilai rujukan dan flag abnormal (LOINC), hasil eksternal (PDF) dan penandaan "sudah dibaca". Register fungsi menjadi **152**; prioritas P1 dan Fase 3 adalah usulan (keputusan terbuka **OD-22**, §15.2; catatan di §15.1). Aturan bisnis dan skenario penerimaan untuk kelompok ini belum ditulis. |

---

## Apa yang Berubah di v1.3

| Area | v1.2 | v1.3 |
|---|---|---|
| Model deployment | Self-hosted; klinik memasang di servernya | **Cloud multi-tenant**, dioperasikan Syntechmi |
| Distribusi | Unduh installer dari portal | **Pendaftaran mandiri di web**, tenant diprovisioning otomatis |
| Lokasi data | Server klinik | Infrastruktur cloud Syntechmi |
| Posisi Syntechmi | Tidak punya akses ke data klinik (BR-025) | **Pemroses data**, diatur DPA berversi |
| Operasi luring | Seluruh fungsi inti jalan tanpa internet | **Tidak ada**, kecuali OD-15 memilih PWA baca-saja |
| Backup & restore | Tanggung jawab klinik, ke NAS/drive | **Tanggung jawab Syntechmi**, backup terkelola + PITR |
| Update | Paket bertanda tangan, dijadwalkan admin klinik | **Continuous deployment**, tanpa downtime, rollback otomatis |
| Lisensi | Kunci lisensi + masa tenggang luring | **Entitlement sebagai atribut tenant** di basis data |
| Isolasi data | Tidak ada konsep — satu klinik, satu server | **Row Level Security** di database; gerbang G-1 dan G-2 |
| Backend | Go + Gin, satu biner | **Node.js 26 LTS + TypeScript + NestJS** (ADR-001) |
| Frontend | React + TypeScript | **Vue 3 + Nuxt + Vuetify**, basis theme Sneat (ADR-002) |
| Biaya menjalankan | Ditanggung klinik | **Ditanggung Syntechmi, tumbuh tanpa gerbang pendapatan** |
| Risiko terburuk | Kehilangan data di satu klinik | **Kebocoran rekam medis antar-klinik** |

---

## Daftar Isi

1. Ringkasan Eksekutif
2. Business Case, Model Bisnis, dan Go-to-Market
3. Pemangku Kepentingan, Aktor, dan Peran
4. Alur Proses Bisnis
5. Spesifikasi Kebutuhan Fungsional
6. Use Case
7. Katalog Aturan Bisnis
8. Alur Pengecualian dan Penanganan Kesalahan
9. Arsitektur Sistem (Cloud Multi-tenant)
10. Kebutuhan Non-fungsional
11. Technology Stack
12. Prioritisasi MVP dan Rencana Rilis
13. Skenario Penerimaan dan Gerbang Rilis
14. Risiko Proyek dan Bisnis
15. Asumsi dan Keputusan Terbuka
16. Rekomendasi Akhir

Lampiran A — Glosarium · Lampiran B — Requirement yang Gugur · Lampiran C — Hubungan dengan SRS Klinik KIA

---

## 1. Ringkasan Eksekutif

UCMS adalah sistem berbasis web untuk klinik rawat jalan di negara mana pun. Cakupannya
pendaftaran pasien, janji temu dan antrean, encounter klinis dan rekam medis elektronik,
diagnosis dan prosedur, resep dan dispensing, tagihan dengan dukungan payer, serta pelaporan.

UCMS **gratis**. Klinik mendaftar sendiri lewat web dan langsung bisa dipakai — tidak ada yang
diunduh, tidak ada yang dipasang, tidak ada server yang harus disediakan. **Syntechmi
mengoperasikan infrastrukturnya**, termasuk backup, pemulihan, pembaruan, dan keamanan.

UCMS **tidak** mencakup integrasi dengan platform kesehatan nasional atau skema asuransi
nasional mana pun. Kebutuhan hukum dan regulasi lokal dipenuhi lewat konfigurasi generik —
jenis identitas, correction window, periode retensi, field wajib, aturan pajak, penegakan lisensi
praktisi — yang diatur setiap klinik sesuai yurisdiksinya. Integration API generik memungkinkan
mitra membangun konektor lokal bila sebuah pasar membutuhkannya.

### 1.1 Prinsip Design Produk

| Prinsip | Catatan v1.3 |
|---|---|
| **Gratis dan terkelola** | Free Core gratis tanpa batas waktu; klinik tidak perlu server, staf IT, atau prosedur backup |
| **Country-agnostic** | Tidak ada integrasi nasional atau aturan negara yang tertanam di kode |
| **Mulai dalam hitungan menit** | Admin klinik tanpa latar belakang IT mendaftar, mengonfigurasi, dan melayani pasien pertama di hari yang sama |
| **Isolasi tenant adalah syarat mutlak** | *Baru di v1.3.* Satu bug isolasi berarti rekam medis satu klinik terbaca klinik lain. Seluruh arsitektur dibangun untuk mencegahnya, dan dua gerbang rilis tidak dapat dinegosiasikan |
| **Kontrol siap-kepatuhan** | Audit trail, rekam berversi, consent, retensi, kontrol akses, dan ekspor data terpasang |
| **Alur klinis lebih dulu** | Dokumentasi klinis adalah pusat setiap encounter |
| **Aman secara bawaan** | Bawaan konservatif, menghadap internet publik dengan pengerasan penuh |
| **Data terbuka** | Klinik dapat mengekspor seluruh datanya dalam format terbuka kapan saja; lisensi tidak pernah mengunci data |
| **Modular dan dapat diperluas** | Add-on berbayar diaktifkan lewat entitlement tenant; mitra memperluas lewat Integration API |
| **English first, siap terjemah** | Seluruh teks antarmuka tereksternalisasi |

> **Yang hilang dari v1.2:** prinsip *"Local-first — pekerjaan klinis dan kasir berjalan di LAN
> klinik tanpa internet"* dan *"Mudah dipasang dan dijalankan"*. Keduanya adalah prinsip
> distribusi, dan distribusi berubah. Penggantinya adalah isolasi tenant dan mulai dalam hitungan
> menit. **Hilangnya local-first adalah kemunduran nyata**, bukan sekadar perubahan kata — lihat
> §14 dan OD-15.

### 1.2 Sasaran Bisnis

| ID | Sasaran | Pengukuran | Target |
|---|---|---|---|
| BO-01 | Adopsi di klinik kecil dan menengah | **Tenant terdaftar; tenant aktif mingguan** | Ditetapkan di Fase 0 |
| BO-02 | Cepat memberi nilai | % tenant yang memfinalisasi encounter pertama dalam 7 hari sejak mendaftar | Baseline di pilot |
| BO-03 | Jangkauan global | Jumlah negara dengan tenant aktif | Ditetapkan di Fase 0 |
| BO-04 | Mengurangi administrasi manual | Waktu pendaftaran/check-in; waktu penutupan kasir | Baseline di pilot |
| BO-05 | Meningkatkan mutu dokumentasi | % encounter yang difinalisasi dengan konten wajib lengkap | Baseline di pilot |
| BO-06 | **Menjaga biaya per tenant** | **Biaya infrastruktur per tenant per bulan**; permintaan dukungan per tenant | **Ambang ditetapkan di OD-16** |
| BO-07 | Membangun jalur pendapatan | Konversi add-on; klinik terhubung jaringan payer; transaksi payer | Ditetapkan setelah pilot |

> **BO-06 berubah sifat.** Di v1.2 ini soal beban dukungan. Di cloud ini adalah **batasan
> arsitektural utama**: setiap tenant adalah biaya berulang tanpa gerbang pendapatan.

### 1.3 Batas Cakupan

**Di dalam cakupan — Free Core (MVP)**

- Platform multi-tenant dengan isolasi database, pendaftaran mandiri, dan provisioning tenant
- Manajemen pasien dengan jenis identitas konfigurabel dan pendaftaran payer; janji temu, walk-in, antrean
- EMR: keluhan utama, vital sign, riwayat, pemeriksaan, diagnosis berkode, prosedur, rencana terapi, tindak lanjut, sign-off, amendemen
- Resep dengan katalog obat yang dikelola klinik; stok farmasi dan dispensing dasar
- Katalog layanan dan tarif; pajak konfigurabel; tagihan dengan pemecahan payer/penjamin; pencatatan pembayaran; kuitansi; void/refund; penutupan kasir
- Pengguna, peran, dan audit trail; parameter lokalisasi dan regulasi; dasbor operasional dan laporan inti
- Impor data dan ekspor data penuh
- Dokumentasi English: panduan konfigurasi, pengguna per peran, administrator

**Add-on berbayar — pasca-MVP**

- Payer connector: cek kelayakan dan pengajuan klaim cashless ke asuransi swasta dan TPA
- Edisi multi-cabang dengan pelaporan terkonsolidasi
- Pengingat WhatsApp/SMS/surel; analitik lanjutan
- Dukungan prioritas, implementasi, migrasi data, dan pelatihan

**Di luar cakupan**

- Integrasi dengan platform kesehatan nasional, skema asuransi nasional, atau sistem pelaporan pemerintah mana pun, dan country pack regulasi, yang dibangun Syntechmi
- Manajemen rawat inap rumah sakit; kamar operasi; PACS; payroll; ERP/akuntansi penuh; diagnosis atau peresepan otonom
- **Edisi self-hosted.** Bila sebuah pasar menuntutnya, itu produk tersendiri dengan biaya rilis tersendiri, bukan varian konfigurasi

> **Yang pindah dari add-on berbayar ke inti:** managed backup (`FR-PLT-018`) kini wajib, bukan
> opsional — di cloud, backup adalah tanggung jawab Syntechmi. Lihat §2.3.

---

## 2. Business Case, Model Bisnis, dan Go-to-Market

### 2.1 Masalah dan Peluang

- Banyak klinik kecil di dunia masih berjalan di atas kertas, spreadsheet, atau perangkat lunak
  desktop lama. Penghalang utamanya biaya dan kerumitan IT.
- SaaS klinik berlangganan menuntut biaya berulang yang tidak cocok untuk banyak klinik kecil.
  **Sistem cloud yang gratis menghapus kedua penghalang sekaligus** — tanpa biaya dan tanpa
  server yang harus dirawat.
- EMR gratis dan open-source yang ada umumnya kuat tetapi rumit dipasang dan dikonfigurasi tanpa
  staf IT. **Di v1.3 keunggulannya bergeser**: bukan lagi "lebih mudah dipasang", melainkan
  **"tidak perlu dipasang sama sekali"**.
- Diferensiasi Syntechmi ada di sisi payer: pemrosesan klaim, IDP/OCR, dan analitik klaim.
  Basis terpasang yang besar dan menghasilkan data encounter dan tagihan terstruktur adalah
  fondasi jaringan payer dengan asuransi swasta dan TPA.

> **Penghalang baru yang tidak ada di v1.2.** Klinik di daerah dengan koneksi internet tidak
> stabil kini **tidak dapat bekerja sama sekali** saat koneksi putus, sementara edisi self-hosted
> tetap berjalan. Ini bukan ketidaknyamanan melainkan risiko klinis: alergi dan riwayat pasien
> tidak terbaca tepat saat dibutuhkan. OD-15 menentukan seberapa jauh ini dimitigasi.

### 2.2 Segmen Sasaran

| Segmen | Profil | Edisi | Waktu |
|---|---|---|---|
| Primer — klinik rawat jalan independen, satu site | 1–5 praktisi, praktik umum; pasien bayar sendiri dan asuransi swasta; **koneksi internet andal** | Free Core | Peluncuran |
| Sekunder — grup dan jaringan klinik | Beberapa cabang, manajemen dan pelaporan terpusat | Edisi multi-cabang (berbayar) | Pasca-MVP |
| Tersier — klinik spesialis | Gigi, kebidanan, fisioterapi, dan alur spesialis lain | Free Core + modul spesialis | Nanti |

> **Syarat baru pada segmen primer: koneksi internet andal.** Fase 0 harus memilih pasar
> prioritas dengan mempertimbangkan ini, bukan hanya mempertimbangkan apakah integrasi nasional
> wajib.

### 2.3 Edisi dan Monetisasi

| Aliran | Deskripsi | Siapa yang bayar | Waktu |
|---|---|---|---|
| Free Core | Seluruh fungsi di §1.3, satu site, tanpa batas waktu | — | Peluncuran |
| Paid add-ons | Multi-cabang, payer connector, analitik lanjutan | Klinik | Pasca-MVP |
| Jaringan payer | Kelayakan, klaim cashless, dan status klaim antara klinik dan asuransi/TPA swasta | Asuransi/TPA | Strategis |
| Layanan | Implementasi, migrasi data, pelatihan, dukungan prioritas | Klinik | Peluncuran (opsional) |
| Ekosistem mitra | Mitra tersertifikasi membangun konektor dan layanan lokal di atas Integration API | Mitra | Nanti |

> **Dua aliran pendapatan hilang alasannya.** Di v1.2, *managed cloud backup* dan *remote access*
> dijual sebagai add-on karena keduanya sulit di self-hosted. Di cloud, backup menjadi kewajiban
> Syntechmi dan remote access adalah produknya itu sendiri. Keduanya dihapus dari daftar
> monetisasi. *Pengingat pasien* juga menjadi jauh lebih murah disediakan, sehingga harganya
> perlu ditinjau ulang.
>
> **Satu aliran menjadi jauh lebih murah dibangun.** *Multi-cabang* hampir gratis di cloud karena
> `site_id` sudah ada di model data sejak BR-002. Ini mengubah urutan prioritas add-on pasca-rilis.

### 2.4 Masalah Ekonomi yang Harus Dijawab Sebelum Peluncuran

Kombinasi **cloud + gratis penuh + global** adalah kombinasi tersulit yang mungkin dipilih:
setiap klinik adalah biaya infrastruktur berulang, dan tidak ada gerbang pembayaran yang
menyaring siapa pun.

| Pertanyaan | Status |
|---|---|
| Berapa biaya infrastruktur per tenant per bulan? | Model ADR-001 memperkirakan **~$1,1–2,6 pada 1.000 klinik**. Hipotesis sampai metering (`FR-CLD-010`) membuktikannya |
| Berapa batas atas yang dapat ditanggung Syntechmi? | **OD-16 — belum diputuskan.** Tanpa angka ini tidak ada ambang untuk dipantau |
| Apa yang terjadi bila sebuah tenant melampauinya? | **Belum diputuskan.** Opsi: batas penggunaan wajar, penurunan layanan, atau konversi ke berbayar |
| Bagaimana pendaftaran massal dicegah? | `FR-CLD-007` di Fase 1 — rate limiting, deteksi pola, penyaringan surel sekali pakai |

> Ini bukan pertanyaan keuangan yang bisa ditunda. **Jawabannya menentukan arsitektur**:
> ambang biaya per tenant adalah yang memaksa multi-tenancy berbagi-segalanya alih-alih
> isolasi per-tenant, yang 10–30× lebih mahal.

### 2.5 Distribusi dan Model Dukungan

- **Pendaftaran mandiri di web:** surel, sandi, nama klinik, negara/zona waktu; verifikasi surel;
  penerimaan ToS dan DPA berversi; provisioning tenant otomatis.
- **Dokumentasi sebagai produk (English):** panduan konfigurasi dan onboarding, panduan pengguna
  per peran, panduan administrator, panduan impor data dengan templat, troubleshooting/FAQ,
  video tutorial. **Panduan instalasi gugur.**
- **Dukungan komunitas:** basis pengetahuan dan forum; tanpa service level untuk Free Core.
- **Dukungan berbayar dan mitra:** tingkatan dukungan berbayar dan mitra implementasi
  tersertifikasi untuk migrasi, konfigurasi lokal, dan pelatihan.

### 2.6 Posisi Kompetitif

Alternatif utama: EMR gratis/open-source mapan (OpenMRS, OpenEMR, Bahmni, GNU Health), SaaS
klinik berlangganan, dan perangkat lunak desktop lama.

Posisi v1.3: **gratis, siap dipakai dalam hitungan menit tanpa server dan tanpa staf IT,
diperbarui tanpa downtime, dan terhubung ke payer.**

> Dibanding v1.2, UCMS kehilangan satu pembeda ("tetap jalan tanpa internet") dan mendapat satu
> ("tidak perlu dipasang sama sekali"). Pemindaian kompetitor Fase 0 harus menguji apakah
> pertukaran ini menguntungkan **di pasar prioritas yang dipilih**, bukan secara umum.

### 2.7 Funnel Komersial dan KPI

> Kunjungan situs → Pendaftaran → Tenant terverifikasi → **Terkonfigurasi** (wizard selesai)
> → **Teraktivasi** (encounter pertama difinalisasi) → Tenant aktif mingguan
> → Konversi add-on → Transaksi jaringan payer

KPI kesehatan operasional: **biaya infrastruktur per tenant**, permintaan dukungan per tenant
aktif, tingkat keberhasilan backup, negara dengan tenant aktif, dan **rasio pendaftaran yang
tidak pernah terkonfigurasi** — indikator utama penyalahgunaan maupun gesekan onboarding.

### 2.8 Pendorong Biaya Layanan

- **Infrastruktur cloud per tenant** — pendorong terbesar dan satu-satunya yang tumbuh linier
  terhadap adopsi tanpa pendapatan penyeimbang
- Dokumentasi dan dukungan komunitas untuk basis pengguna gratis internasional
- Release engineering: **migrasi database yang mengenai seluruh tenant dalam satu peristiwa**
- Tanggapan keamanan: menambal dan mengomunikasikan kerentanan pada layanan yang dioperasikan Syntechmi
- Lisensi konten terminologi bila code set dibundel

### 2.9 Prinsip Data

- **Klinik adalah pengendali data (data controller)**; Syntechmi adalah **pemroses data
  (data processor)**, diatur DPA berversi yang diterima sebelum data pasien pertama dimasukkan.
- Syntechmi **memiliki akses teknis** ke infrastruktur tempat data berada. Akses oleh staf
  Syntechmi dibatasi, berbatas waktu, wajib beralasan, dan teraudit — mekanisme yang sama dengan
  break-glass klinis (BR-019).
- Syntechmi tidak menjual atau menggunakan ulang data pasien.
- Klinik dapat mengekspor seluruh datanya dalam format terbuka kapan saja (BR-026).
- Data menuju payer atau pihak ketiga hanya lewat konektor yang diaktifkan klinik.

> **Ini pembalikan dari v1.2.** BR-025 lama berbunyi *"Syntechmi tidak punya akses ke data
> klinik"*. Di cloud pernyataan itu tidak benar dan tidak boleh dipertahankan di dokumen mana pun,
> termasuk materi pemasaran. Lihat BR-025 versi baru di §7.

---

## 3. Pemangku Kepentingan, Aktor, dan Peran

Peran klinis dan administratif **tidak berubah** dari v1.2 (§3). Yang berubah hanya di sisi
Syntechmi:

| Peran | Perubahan di v1.3 |
|---|---|
| **Local System Administrator** | **Dihapus.** Tidak ada server klinik yang perlu diadministrasi. Tugas backup, update, dan keamanan pindah ke Syntechmi |
| **Platform Operations (Syntechmi)** | **Baru.** Mengoperasikan infrastruktur, deploy, backup, pemulihan, dan tanggapan insiden. Tidak punya akses bawaan ke konten klinis |
| **Clinic Administrator** | Bertambah: menerima ToS/DPA, mengelola entitlement tenant |
| **Implementation Partner** | Berkurang: tidak ada lagi pekerjaan instalasi; tersisa migrasi, konfigurasi lokal, pelatihan |

Matriks RBAC di v1.2 §3.1 **tetap berlaku**, dengan satu baris diubah:

| Kapabilitas | v1.2 | v1.3 |
|---|---|---|
| Install, update, backup, license | System Admin: Yes | **Baris dihapus** — bukan lagi kapabilitas pengguna klinik. Clinic Admin melihat status layanan saja |

Akses darurat (break-glass) tetap berbatas waktu, wajib beralasan, dan teraudit — kini berlaku
**juga untuk staf Syntechmi** yang perlu menyentuh data tenant untuk dukungan.

---

## 4. Alur Proses Bisnis

Alur §4.1 sampai §4.6 — perjalanan pasien, janji temu ke antrean, encounter klinis, dispensing
farmasi, tagihan dan pembayaran — **tidak berubah** dari v1.2. Yang berubah dua alur terakhir.

### 4.7 Alur Onboarding Tenant *(menggantikan "Instalasi dan Onboarding")*

> Kunjungi situs → Daftar (surel, sandi, nama klinik, negara/zona waktu)
>
> → Verifikasi surel (token sekali pakai berbatas waktu)
>
> → Terima **Terms of Service + Data Processing Agreement** (berversi, tercatat)
>
> → Provisioning tenant otomatis: organisasi, site, akun admin dengan paksa-ganti-sandi,
>   konfigurasi bawaan konservatif, starter content
>
> → Wizard langkah 1–4: akun · profil klinik · lokalisasi · parameter regulasi
>
> → Pilih code set bawaan yang dipakai (ICD-10 WHO / ICD-10-CM); impor data lama (opsional)
>
> → Praktisi, layanan, tarif, payer, jadwal → Buat pengguna → transaksi uji → go live

**Target: klinik dapat melayani pasien pertama di hari yang sama dengan pendaftaran.**
Provisioning bersifat atomik — berhasil seluruhnya atau tidak meninggalkan apa pun.

### 4.8 Alur Rilis Perangkat Lunak *(menggantikan "Pembaruan Perangkat Lunak")*

> Commit → CI: build, uji, pemindaian dependensi, kontainer bertanda tangan
>
> → **Harness uji dua tenant wajib hijau** — memblokir merge bila gagal
>
> → Deploy ke staging → uji migrasi terhadap data berbentuk produksi
>
> → Deploy produksi bergulir, tanpa downtime
>
> → Health check: database terjangkau, migrasi selesai
>
> → Lolos: layanan lanjut pada versi baru
>
> → Gagal: **rollback otomatis**, tanpa campur tangan manusia

**Perbedaan yang paling sering diremehkan.** Pada self-hosted, migrasi buruk mengenai satu klinik
yang kebetulan update lebih dulu, dan sisanya diselamatkan rilis perbaikan. Di cloud, migrasi
berjalan untuk **semua tenant dalam satu peristiwa**. Tidak ada klinik pertama yang menanggung
risiko atas nama yang lain. Karena itu setiap migrasi memakai pola **expand/contract maju-saja**
yang kompatibel-mundur terhadap versi aplikasi sebelumnya (BR-033).

---

## 5. Spesifikasi Kebutuhan Fungsional

**Register fungsi otoritatif ada di dokumen terpisah:
`Function-List-dan-Rencana-Development-UCMS.md` — 152 fungsi dengan prioritas, fase, dan status
cloud.**

Keputusan ini disengaja. Menyalin 152 requirement ke dalam dua dokumen menjamin keduanya akan
menyimpang; yang pertama berubah akan membuat yang kedua salah tanpa ada yang menyadarinya.
BRD memegang *mengapa* dan *dengan batasan apa*; register memegang *apa*.

### 5.1 Ringkasan

| | Jumlah |
|---|---|
| Requirement BRD v1.2 yang dibawa | **133** |
| — tetap berlaku apa adanya | 102 |
| — bertahan dengan isi yang bergeser | 19 |
| — **gugur** | **12** |
| Fungsi cloud baru (`FR-CLD-001…011`) | **11** |
| Fungsi tambahan atas permintaan PO, 16 Nov 2026 (`FR-ORD-001…008`) | **8** |
| **Total v1.3 (dengan pembaruan 16 Nov)** | **152** |

### 5.2 Kelompok Fungsi

| § | Kelompok | Jumlah | Fase utama |
|---|---|---|---|
| 5.1 | Patient Management | 13 | Fase 2 |
| 5.2 | Appointment & Queue | 13 | Fase 2 |
| 5.3 | Clinical / EMR | 18 | Fase 2 |
| 5.4 | Prescription | 9 | Fase 2 |
| 5.5 | Pharmacy & Stock | 11 | Fase 3 |
| 5.6 | Billing, Payer & Payment | 18 | Fase 3 |
| 5.7 | Organization, Admin & Reporting | 17 | Fase 1 & 3 |
| 5.8 | Localization & Regulatory | 7 | Fase 1 |
| 5.9 | Integration API | 4 | Fase 4 |
| 5.10 | Platform & Distribution | 20 | **12 gugur**, 8 bertahan |
| 5.12 | Notifications | 3 | Fase 2 & 3 |
| **5.13** | **Cloud Platform & Multi-tenancy** | **11** | **Fase 1 — seluruhnya** |
| 5.14 | Orders & Diagnostic Results | 8 | Fase 3 (usulan) |

### 5.3 Kelompok Baru — Cloud Platform & Multi-tenancy

Sebelas fungsi ini tidak ada di v1.2 dan seluruhnya dibangun di Fase 1.

| ID | Fungsi | Catatan |
|---|---|---|
| `FR-CLD-001` | Isolasi tenant dengan Row Level Security | Setiap tabel data klinik membawa `organization_id` dan `site_id`; RLS aktif dan dipaksa; peran aplikasi tanpa `SUPERUSER` dan tanpa `BYPASSRLS`. **Gerbang G-1** |
| `FR-CLD-002` | Middleware konteks tenant | `SET LOCAL app.tenant_id` di awal setiap transaksi eksplisit; `SET` tingkat sesi dilarang. **Gerbang G-2** |
| `FR-CLD-003` | Harness uji dua tenant di CI | Setiap endpoint diuji dari sudut pandang dua tenant; endpoint baru yang tidak terdaftar menggagalkan build |
| `FR-CLD-004` | Pendaftaran mandiri + verifikasi surel | **Gerbang G-3** — orang di luar tim mendaftar sampai terkonfigurasi tanpa bantuan |
| `FR-CLD-005` | Provisioning tenant atomik | Berhasil seluruhnya atau tidak meninggalkan apa pun; dapat diulang dengan aman setelah gagal |
| `FR-CLD-006` | Penerimaan ToS + DPA berversi | Wajib sebelum tenant selesai diprovisioning; tercatat dengan siapa, kapan, versi mana, dari IP mana |
| `FR-CLD-007` | Pencegahan penyalahgunaan pendaftaran | Rate limiting per IP dan blok jaringan, deteksi pendaftaran massal, penyaringan domain surel sekali pakai |
| `FR-CLD-008` | Deploy tanpa downtime + rollback otomatis | **Gerbang G-4** — nol permintaan gagal selama rilis; rollback dibuktikan pada kegagalan yang disengaja |
| `FR-CLD-009` | Migrasi expand/contract maju-saja | Kompatibel-mundur terhadap versi aplikasi sebelumnya; diuji terhadap data berbentuk produksi |
| `FR-CLD-010` | Metering biaya per tenant | **Gerbang G-9** — pengguna, penyimpanan, volume permintaan; dibandingkan terhadap ambang OD-16 |
| `FR-CLD-011` | PWA shell + cache luring baca-saja | **Kondisional pada OD-15.** Menutup risiko keselamatan: alergi dan riwayat tidak terbaca saat koneksi hilang |

### 5.4 Requirement yang Gugur

Dua belas requirement `FR-PLT` gugur seluruhnya. Daftar lengkap beserta penggantinya ada di
**Lampiran B**. Ringkasnya: installer, pemeriksa perangkat keras, updater bertanda tangan,
penjadwal backup, wizard restore, registrasi dan entitlement lisensi, masa tenggang luring,
auto-start, pemeriksaan sinkronisasi waktu, dan remote access.

### 5.5 Perubahan Paling Berdampak pada Requirement yang Bertahan

| ID | Perubahan | Mengapa penting |
|---|---|---|
| `FR-CLN-002` | Vital sign disimpan sebagai **deret waktu yang bisa di-query**, bukan kolom di baris encounter | Mengubahnya setelah ada data produksi adalah migrasi yang mengenai seluruh tenant sekaligus. Keputusan ini harus diambil di Fase 2, bukan sesudahnya |
| `FR-CLN-018` | Autosave draft wajib memakai cache di browser, bukan hanya simpan sisi server | Konsultasi yang terputus koneksi tidak boleh hilang |
| `FR-ADM-005` | Audit ditambah **log akses baca**; append-only ditegakkan trigger database | Inilah yang membedakan klinik yang dapat **membuktikan** tidak ada kebocoran dari yang hanya dapat berjanji |
| `FR-PLT-015` | Ekspor data penuh jauh lebih penting | Satu-satunya jaminan BR-026 bahwa data klinik tidak terkunci di infrastruktur Syntechmi |
| `FR-PLT-012` | Telemetri berubah sifat jadi metering dan observability | Syntechmi kini mengoperasikan platform; ini bukan lagi pengiriman sukarela dari mesin klinik |
| `FR-PAT-008` | Consent kini juga menyangkut Syntechmi sebagai pemroses | Bukan hanya consent antara pasien dan klinik |

---

## 6. Use Case

UC-01 sampai UC-05 — daftar pasien, janji temu dan check-in, konsultasi dan finalisasi encounter,
dispensing resep, tagihan dengan pemecahan payer — **tidak berubah** dari v1.2.

Tiga use case platform diganti:

### UC-06 — Mendaftarkan dan Mengonfigurasi Klinik *(menggantikan "Install and Set Up")*

*Aktor utama: Clinic Administrator | Prioritas: P0*

1. Admin mengunjungi situs dan mendaftar: surel, sandi, nama klinik, negara/zona waktu.
2. Sistem mengirim surel verifikasi dengan token sekali pakai berbatas waktu.
3. Admin memverifikasi dan menerima ToS serta DPA; penerimaan tercatat dengan versinya.
4. Sistem memprovisioning tenant secara atomik dan memaksa penggantian sandi pada login pertama.
5. Wizard memandu empat langkah: akun, profil klinik, lokalisasi, parameter regulasi.
6. Admin memilih code set bawaan yang dipakai (ICD-10 WHO / ICD-10-CM) dan opsional mengimpor data lama.
7. Admin mengonfigurasi praktisi, layanan, tarif, payer, jadwal, dan pengguna.

**Alur alternatif:** provisioning gagal di tengah jalan → tidak ada tenant setengah jadi yang
tertinggal, dan pendaftaran dapat diulang. Pendaftaran tidak terverifikasi → dibersihkan otomatis
setelah ambang waktu. Pola pendaftaran mencurigakan → ditahan untuk tinjauan manual, bukan
diblokir diam-diam.

**Kriteria penerimaan:** seluruh langkah diselesaikan hanya dengan panduan; tidak ada sandi
bawaan yang tersisa; organisasi berstatus terkonfigurasi dan siap melayani pasien.

### UC-07 — Merilis Versi Baru *(menggantikan "Update the System")*

*Aktor utama: Platform Operations (Syntechmi) | Prioritas: P0*

1. Perubahan lolos CI termasuk harness uji dua tenant.
2. Deploy ke staging; migrasi diuji terhadap data berbentuk produksi.
3. Deploy bergulir ke produksi tanpa downtime.
4. Health check memeriksa kesiapan nyata, bukan sekadar proses hidup.
5. Lolos: layanan lanjut. Gagal: rollback otomatis tanpa campur tangan manusia.

**Kriteria penerimaan:** nol permintaan gagal selama rilis, dibuktikan beban sintetis yang
berjalan selama deploy; waktu rollback tercatat sebagai angka; klinik tidak melakukan apa pun
dan tidak perlu diberi tahu kecuali ada perubahan yang terlihat.

### UC-08 — Memulihkan Setelah Kegagalan *(menggantikan "Back Up and Restore")*

*Aktor utama: Platform Operations (Syntechmi) | Prioritas: P0*

1. Backup otomatis terjadwal, terenkripsi, tersimpan terpisah dari database utama.
2. Point-in-time recovery aktif.
3. Latihan restore dijalankan ke lingkungan terpisah dan datanya diverifikasi.
4. **Restore satu tenant tanpa mengganggu tenant lain** diuji — permintaan ini pasti datang.

**Kriteria penerimaan:** RPO dan RTO tercatat sebagai **angka nyata dari latihan**, bukan sebagai
target; prosedur terdokumentasi cukup rinci untuk dijalankan orang yang tidak membangunnya.

> **Pergeseran tanggung jawab yang mudah terlewat.** Di v1.2, admin klinik memulihkan dari
> backup-nya sendiri. Di v1.3, klinik **tidak punya cara lain** mendapatkan datanya kembali
> selain Syntechmi. Itu mengubah UC-08 dari fitur produk menjadi kewajiban kontraktual.

---

## 7. Katalog Aturan Bisnis

BR-001 sampai BR-024 dan BR-029 **tetap berlaku tanpa perubahan**. Yang berubah dan yang baru:

### Berubah

| ID | v1.2 | v1.3 |
|---|---|---|
| **BR-025** | *Syntechmi tidak punya akses ke data klinik; telemetri opt-in dan tidak memuat data pribadi.* | **Syntechmi adalah pemroses data dengan akses teknis ke infrastruktur tempat data klinik berada.** Akses staf Syntechmi ke data tenant dibatasi, berbatas waktu, wajib beralasan, dan teraudit. Syntechmi tidak menjual atau menggunakan ulang data pasien. Log operasional tidak memuat data klinis atau identitas pasien. |
| **BR-027** | *Setiap update didahului backup yang berhasil; update yang gagal di-rollback.* | Setiap rilis didahului **uji migrasi terhadap data berbentuk produksi**; rilis yang gagal health check di-rollback otomatis. Backup berjalan terjadwal, terlepas dari siklus rilis. |
| **BR-028** | *Modul berbayar hanya jalan dengan lisensi valid; perusakan menonaktifkan modul tanpa memengaruhi data.* | Modul berbayar dikendalikan **entitlement pada record tenant**, diperiksa sisi server. Tidak ada kunci lisensi yang dapat dirusak di sisi klien. |

### Baru

| ID | Aturan Bisnis | Penegakan |
|---|---|---|
| **BR-030** | Setiap kueri data klinik berjalan di dalam transaksi eksplisit dengan konteks tenant ditetapkan lewat `SET LOCAL`. Konteks tingkat sesi dilarang. | Lapisan akses data + lint rule |
| **BR-031** | Row Level Security aktif dan dipaksa pada seluruh tabel data klinik. Peran aplikasi tidak memiliki `SUPERUSER` maupun `BYPASSRLS`. | Database; diuji terhadap `pg_roles` |
| **BR-032** | Kueri tanpa konteks tenant mengembalikan **nol baris**, tidak pernah seluruh baris. | Policy RLS |
| **BR-033** | Migrasi database bersifat maju-saja dan kompatibel-mundur terhadap versi aplikasi sebelumnya. | Pola expand/contract + uji CI |
| **BR-034** | Pemrosesan data pasien oleh Syntechmi diatur DPA berversi yang diterima sebelum data pasien pertama dimasukkan. | Provisioning tenant memblokir tanpa penerimaan |
| **BR-035** | Kegagalan layanan opsional milik satu tenant tidak boleh memengaruhi tenant lain. | Isolasi sumber daya + kuota per tenant |

### 7.1 Status Siklus Hidup

Tidak berubah dari v1.2 §7.1 — appointment, encounter, prescription, invoice, payment attempt,
dan outbound message.

---

## 8. Alur Pengecualian

EX-001 sampai EX-015 dan EX-022 sampai EX-024 **tetap berlaku**. Yang berubah:

| ID | v1.2 | v1.3 |
|---|---|---|
| EX-016 | Kegagalan restore | Tetap, tetapi penanganannya pindah ke Platform Operations |
| EX-017 | Internet atau layanan eksternal opsional tidak tersedia | **Berubah mendasar.** Internet bukan lagi opsional. Bila koneksi klinik putus, aplikasi tidak dapat dipakai kecuali OD-15 memilih PWA baca-saja |
| EX-018 | Kegagalan update | Rollback otomatis di sisi Syntechmi; klinik tidak melakukan apa pun |
| EX-019 | Target backup tidak tersedia | Jadi alert operasional Syntechmi, bukan alert klinik |
| EX-020 | Layanan lisensi tidak terjangkau | **Gugur** — tidak ada mode luring yang perlu masa tenggang |
| EX-021 | Jam server melenceng | **Gugur** — dikelola penyedia cloud |

### Baru

| ID | Skenario | Perilaku yang diharapkan |
|---|---|---|
| **EX-025** | Konteks tenant hilang pada sebuah permintaan | Tolak permintaan; kembalikan nol baris; catat sebagai peristiwa keamanan. **Tidak pernah** mengasumsikan tenant bawaan |
| **EX-026** | Pendaftaran massal terdeteksi | Tahan tenant untuk tinjauan manual; beri tahu System Admin; jangan blokir diam-diam |
| **EX-027** | Satu tenant melampaui ambang biaya OD-16 | Alert operasional; kebijakan penanganannya **belum diputuskan** (§2.4) |
| **EX-028** | Migrasi gagal di produksi | Rollback otomatis; tidak ada tenant yang tertinggal di skema separuh jalan |
| **EX-029** | Koneksi internet klinik putus saat konsultasi | Draft tersimpan di browser dan dipulihkan; penulisan diblokir dengan pesan jujur, bukan gagal diam-diam |

---

## 9. Arsitektur Sistem (Cloud Multi-tenant)

**Rekomendasi: modular monolith multi-tenant berbagi-segalanya**, satu basis data dengan Row
Level Security, dijalankan sebagai kontainer di infrastruktur cloud Syntechmi.

Isolasi per-tenant (satu database atau satu instance per klinik) ditolak karena **10–30× lebih
mahal per tenant**, dan biaya per tenant adalah batasan utama produk gratis (§2.4).

### 9.1 Arsitektur Deployment

> INTERNET
>
> Peramban (PC / tablet) --HTTPS--> Load balancer
>
> → Aplikasi UCMS (kontainer OCI, beberapa replika)
>   ├── Web UI (Vue 3 + Nuxt + Vuetify, PWA)
>   ├── REST API + modul domain (NestJS di atas adapter Fastify)
>   └── Pekerja latar (antrean PostgreSQL: ekspor, alert, pesan keluar)
>
> → PostgreSQL 18 — **satu basis data, RLS per tenant**, backup terkelola + PITR
>
> → Object storage S3-compatible — lampiran dan dokumen, terenkripsi
>
> → Observability terpusat — log terstruktur, metrik, alert, metering per tenant
>
> KELUAR (opsional, diaktifkan klinik)
> → Payer connector · Integration API / webhooks · penyedia pengingat

### 9.2 Komponen Arsitektur

| Komponen | Tanggung jawab | Pendekatan |
|---|---|---|
| Web frontend | Antarmuka seluruh peran klinik | Vue 3 + Nuxt + Vuetify, basis theme Sneat (ADR-002); PWA; string tereksternalisasi |
| Backend API | Aturan bisnis, validasi, alur kerja, akses data | NestJS modular monolith di atas Node.js 26 LTS |
| **Konteks tenant** | Menegakkan isolasi pada setiap permintaan | Middleware `SET LOCAL` di awal setiap transaksi (BR-030) |
| Database | Data klinis dan finansial transaksional | PostgreSQL 18, RLS dipaksa, migrasi expand/contract |
| Pemrosesan pekerjaan | Ekspor, alert, pesan keluar | Antrean berbasis PostgreSQL (tanpa Redis) |
| Penyimpanan berkas | Lampiran dan dokumen | Object storage S3-compatible, terenkripsi, ber-scope tenant |
| Konfigurasi | Parameter lokalisasi dan regulasi, code set | Layanan konfigurasi berversi dengan tanggal berlaku |
| Integrasi | Payer connector, Integration API, webhooks | Adapter terisolasi dari modul domain |
| Audit | Jejak perubahan **dan akses baca** | Record append-only, partisi bulanan, ditegakkan trigger |
| Platform | Deploy, migrasi, backup, metering, entitlement | Pipeline CI/CD dan layanan operasional Syntechmi |
| Observability | Kesehatan layanan dan biaya per tenant | Log terstruktur, metrik, alert, halaman status |

### 9.3 Modul Logis

Sebelas modul v1.2 **tetap**, dengan satu diganti:

1. Identity & Access · 2. Organization & Configuration · 3. Patient · 4. Scheduling ·
5. Clinical · 6. Prescription & Pharmacy · 7. Billing & Payer · 8. Integration ·
9. Reporting · 10. Audit & Notification · **11. Cloud Platform** *(menggantikan "Platform")* —
tenancy, provisioning, deploy, metering, entitlement.

### 9.4 Kepemilikan Data dan Isolasi

- Seluruh data tenant berada di infrastruktur Syntechmi. **Syntechmi adalah pemroses** (BR-025).
- Setiap record membawa `organization_id` dan `site_id`; RLS aktif dan **dipaksa** pada setiap
  tabel data klinik (BR-031).
- Peran aplikasi dibuat tanpa `SUPERUSER` dan tanpa `BYPASSRLS` — keduanya membatalkan seluruh
  kebijakan RLS tanpa pesan kesalahan apa pun.
- Kueri tanpa konteks tenant mengembalikan **nol baris** (BR-032).
- Database, object storage, dan kredensial terenkripsi saat diam.

> **Jebakan teknis yang harus diketahui sejak hari pertama.** Dengan connection pooler dalam mode
> transaksi, `SET LOCAL` di dalam transaksi aman karena koneksi server terikat pada transaksi itu.
> `SET` tingkat **sesi tidak aman** — koneksi dapat berpindah tenant di tengah jalan, dan itu
> adalah kebocoran. Aturannya tanpa pengecualian: setiap kueri berjalan di dalam transaksi
> eksplisit, konteks tenant selalu `SET LOCAL`.

### 9.5 Model Data Logis

Tidak berubah dari v1.2 §9.5, dengan tambahan:

| Entitas | Catatan |
|---|---|
| Tenant / TenantEntitlement | Menggantikan License / Entitlement. Modul berbayar adalah atribut record tenant |
| TenantUsage | Metering harian: pengguna aktif, penyimpanan, volume permintaan (`FR-CLD-010`) |
| AgreementAcceptance | Penerimaan ToS dan DPA: siapa, kapan, versi, alamat IP (`FR-CLD-006`) |
| AuditEvent | Ditambah peristiwa **akses baca**; partisi bulanan sejak migrasi pertama |

### 9.6 Lingkungan

Dev, staging, dan produksi, seluruhnya dideskripsikan sebagai kode. Produksi adalah salinan
staging, bukan tafsiran ulang.

---

## 10. Kebutuhan Non-fungsional

| ID | Area | v1.3 | Perubahan |
|---|---|---|---|
| NFR-001 | Performance | 95% operasi umum merespons dalam 2 detik pada beban yang disepakati | tetap |
| **NFR-002** | **Availability** | **Target ketersediaan layanan ditetapkan sebagai SLO yang dipublikasikan dan dipantau.** Ketersediaan kini tanggung jawab Syntechmi, bukan infrastruktur klinik | **diganti** |
| **NFR-003** | **Operasi luring** | **Bergantung OD-15.** Opsi A: tidak ada operasi luring. Opsi B: PWA baca-saja — riwayat dan alergi terbaca, penulisan diblokir. Opsi C: baca-tulis dengan antrean — fase tersendiri | **diganti** |
| **NFR-004** | **Onboarding** | Klinik baru mendaftar, mengonfigurasi, dan melayani pasien pertama **di hari yang sama**, hanya dengan panduan | **menggantikan Installability** |
| **NFR-005** | **Upgradeability** | **Nol downtime.** Rilis tanpa permintaan gagal; rollback otomatis pada kegagalan health check | **diganti** |
| NFR-006 | Security | TLS, enkripsi saat diam, bawaan aman, otorisasi sisi server, hashing sandi kuat, perlindungan OWASP Top 10, pemindaian dependensi, tambalan kerentanan kritis dalam jangka yang dipublikasikan | diperkuat — kini menghadap internet publik |
| **NFR-007** | **Privacy** | Kontrol generik yang mendukung undang-undang perlindungan data umum; **klinik sebagai pengendali, Syntechmi sebagai pemroses di bawah DPA**; akses staf Syntechmi teraudit | **diubah** |
| NFR-008 | Auditability | Perubahan klinis dan finansial penting **dan akses baca** dapat ditelusuri | diperkuat |
| NFR-009 | Data integrity | Transaksi kritis atomik dan aman terhadap permintaan ganda | tetap |
| **NFR-010** | **Recovery** | **RPO dan RTO ditetapkan dan dibuktikan lewat latihan restore berkala**, dicatat sebagai angka nyata. Restore satu tenant tanpa mengganggu tenant lain | **diubah — tanggung jawab pindah ke Syntechmi** |
| NFR-011 | Compatibility | Chrome, Edge, Firefox (terbaru dan dua sebelumnya); layar 1366×768 dan tablet 10 inci | tetap; matriks OS server gugur |
| NFR-012 | Localization | English saat peluncuran; tidak ada bahasa, locale, zona waktu, mata uang, atau pajak yang tertanam; **uji pseudo-locale di CI** | tetap |
| NFR-013 | Observability | **Log terstruktur terpusat, metrik, alert, halaman status, metering per tenant.** Log tidak memuat data klinis atau identitas pasien | **diperluas** |
| NFR-014 | Accessibility | Target WCAG 2.2 AA | tetap |
| NFR-015 | Maintainability | Batas modular, uji otomatis termasuk uji migrasi lintas versi, versioning API | tetap |
| NFR-016 | Data portability | Ekspor penuh dalam format terbuka terdokumentasi kapan saja | **lebih penting** — satu-satunya jaminan BR-026 |
| **NFR-017** | **Biaya per tenant** | **Biaya infrastruktur per tenant per bulan tetap di bawah ambang OD-16**, diukur dan dipantau | **menggantikan Resource footprint** |
| NFR-018 | Usability | Tugas inti dapat dipelajari dengan ≤2 jam pelatihan per peran | tetap |
| **NFR-019** | **Isolasi tenant** | **Nol baris milik tenant lain terbaca pada endpoint mana pun.** Diuji otomatis di setiap build | **baru** |

Sebelum rilis publik: threat modeling, pemindaian kerentanan, dan **penetration test terhadap
aplikasi yang menghadap internet dan layanan cloud Syntechmi**. Slot pentester dipesan di Fase 1.

---

## 11. Technology Stack

Ditetapkan **ADR-001** (backend dan data) dan **ADR-002** (frontend). Tabel di bawah bersifat
mengikat, bukan saran — berbeda dari v1.2 §11 yang berjudul *"Suggested Technology"* dan karena
itu tidak pernah punya pemilik keputusan.

| Lapisan | Teknologi | Catatan |
|---|---|---|
| Frontend | **Vue 3 + Nuxt + Vuetify** | Basis theme Sneat (MIT), palet klinis UCMS. PWA |
| Backend | **Node.js 26 LTS + TypeScript + NestJS** | Adapter Fastify; modular monolith; REST API |
| Database | **PostgreSQL 18** | Satu basis data, RLS per tenant, migrasi expand/contract |
| Antrean pekerjaan | graphile-worker / pg-boss | Berbasis PostgreSQL; tanpa Redis |
| Penyimpanan berkas | Object storage S3-compatible | Terenkripsi, ber-scope tenant |
| Autentikasi | Akun lokal, **argon2id**; TOTP MFA wajib untuk Clinic Admin dan System Admin | OIDC opsional nanti |
| Pengemasan | Kontainer OCI bertanda tangan | Deploy menolak image tanpa tanda tangan sah |
| Deployment | Bergulir, tanpa downtime, rollback otomatis | Infrastruktur sebagai kode |
| Dokumentasi API | OpenAPI | Dasar Integration API dan add-on |
| CI/CD | Build, uji, pemindaian dependensi, **harness uji dua tenant wajib hijau**, kontainer bertanda tangan | Memblokir merge |
| Pengujian | Unit, integrasi, E2E, **isolasi tenant**, migrasi maju dan rollback, backup-restore, pseudo-locale, keamanan | — |

> **Versi yang dipakai harus diperiksa sebelum Fase 1.** Template Sneat berjalan di atas Vuetify
> 3.7.5 dan Nuxt 3.14. Dukungan aktif Vuetify 3 **berakhir 27 Juli 2026** dan dukungan
> keamanannya habis **27 Juli 2027** — di tengah peta jalan ini. Kenaikan ke Vuetify 4.3 dan
> Nuxt 4.6 sudah diuji dan terukur (ADR-002 OD-20): satu baris konfigurasi untuk Nuxt, lima
> perbaikan SCSS untuk Vuetify, lalu dua pekerjaan CSS tersisa.

Hindari Kubernetes multi-cluster, microservices, platform event streaming, atau beberapa basis
data sebelum ada bukti kebutuhannya.

---

## 12. Prioritisasi MVP dan Rencana Rilis

| Fase | Periode | Fungsi | Cakupan | Gerbang |
|---|---|---|---|---|
| **Fase 0** — Keputusan & fondasi | 2 – 20 Nov 2026 | 0 | Tutup OD-13…OD-16, OD-19, OD-20; spike infrastruktur; rekrut klinik pilot | Keenam keputusan tertutup; satu lingkungan dev berjalan |
| **Fase 1** — Platform Foundation | 23 Nov – 23 Des 2026 | **27** | Isolasi tenant, auth/RBAC, audit, konfigurasi dan lokalisasi, pendaftaran mandiri, provisioning, deploy, metering | **G-1 … G-9** |
| **Fase 2** — Patient & Clinical | 4 Jan – 12 Feb 2027 | **46** | Pasien, janji temu dan antrean, encounter, diagnosis, prosedur, resep | Perjalanan pendaftaran sampai sign-off utuh |
| **Fase 3** — Pharmacy, Billing & Reporting | Feb – Mar 2027 | **52** (44 + 8 usulan) | Stok dan dispensing, katalog layanan, pajak, pemecahan payer, pembayaran, dasbor, laporan, impor/ekspor; order dan hasil penunjang (usulan, §5.14 register) | Tagihan, pajak, piutang, dan stok benar dan dapat ditelusuri |
| **Fase 4** — Dokumentasi, QA, Pilot, Rilis | Mar – Apr 2027 | **2** | Integration API; dokumentasi; penetration test; uji beban; pilot | Gerbang rilis §13.1 |
| **Fase 5+** — Add-on | pasca-rilis | **13** | Payer connector, multi-cabang, pengingat, webhooks, FHIR, bahasa tambahan | — |

### 12.1 Penilaian Jujur tentang Beban

| Fase | Fungsi | Hari kerja | Fungsi/hari | Penilaian |
|---|---|---|---|---|
| Fase 1 | 27 | **23** | 1,2 | Kapasitas backend **sudah terlampaui 10%** sebelum mulai; frontend 100% terpakai dengan satu orang |
| Fase 2 | 46 | ±30 | 1,5 | Padat; **belum pernah diestimasi per fungsi** |
| Fase 3 | 52 (44 + 8 usulan) | ±30 | 1,7 | Billing dan stok paling mudah salah secara diam-diam; bila usulan order & hasil penunjang diterima, Fase 3 menjadi yang terpadat |
| Fase 4 | 2 | ±20 | 0,1 | Bukan soal fungsi — dokumentasi, pentest, pilot |

Angka "fungsi per hari" bukan estimasi melainkan pemeriksaan kewarasan. Yang ditunjukkannya satu
hal: **Fase 2 dan 3 membawa beban yang belum pernah diestimasi sama sekali, sementara Fase 1
sudah diestimasi dan ternyata sudah melebihi kapasitas.** Pola itu biasanya berakhir dengan fase
yang mundur, bukan dengan tim yang mengejar.

### 12.2 Urutan Backlog MVP

1. **Platform cloud:** isolasi tenant, auth/RBAC, audit, konfigurasi dan lokalisasi, pendaftaran
   mandiri, provisioning, deploy dan migrasi, metering.
2. **Operasi pasien:** pendaftaran, janji temu, antrean, encounter, diagnosis/prosedur, resep.
3. **Farmasi dan pendapatan:** stok, dispensing, katalog layanan, tarif, pajak, pemecahan payer,
   pembayaran, penutupan.
4. **Rilis:** dasbor dan laporan, impor/ekspor data, dokumentasi, uji keamanan, pilot, peluncuran.

---

## 13. Skenario Penerimaan dan Gerbang Rilis

### 13.1 Gerbang Fase 1 — G-1 sampai G-9

Gerbang v1.2 — *"clean install, update, rollback and backup-restore pass on test hardware"* —
tidak lagi berlaku. Sembilan kriteria berikut menggantikannya, dan **UAT-015 sampai UAT-019
ditandai tidak berlaku**.

| # | Kriteria | Cara dibuktikan |
|---|---|---|
| **G-1** | **Isolasi tenant terbukti** | Uji otomatis dua tenant pada **setiap** endpoint; nol baris milik tenant lain terbaca. Wajib hijau di CI, bukan dijalankan sekali · ⛔ **tidak dapat dinegosiasikan** |
| **G-2** | **Konteks tenant hilang = gagal tertutup** | Kueri tanpa `app.tenant_id` mengembalikan **nol baris**, bukan seluruh baris · ⛔ **tidak dapat dinegosiasikan** |
| **G-3** | Pendaftaran mandiri berhasil | Orang di luar tim mendaftar, memverifikasi surel, dan mencapai status terkonfigurasi **tanpa bantuan** |
| **G-4** | Deploy tanpa downtime | Rilis ke produksi dengan migrasi, tanpa permintaan gagal; rollback otomatis terbukti pada kegagalan yang disengaja |
| **G-5** | Pemulihan terbukti | Latihan restore selesai, RPO dan RTO tercatat sebagai angka nyata |
| **G-6** | Audit lengkap dan kebal | Create, update, dan **akses baca** tercatat dengan pelaku, waktu, nilai lama dan baru; tidak ada peran yang dapat mengubahnya |
| **G-7** | Tidak ada string ter-hardcode | Uji pseudo-locale hijau di CI |
| **G-8** | Tidak ada temuan keamanan kritis | Pemindaian otomatis bersih; rate limiting pada auth dan pendaftaran terverifikasi |
| **G-9** | Biaya per tenant terukur | Metering memancarkan data; dasbor internal menunjukkan biaya per tenant |

**Bila G-1 atau G-2 gagal, Fase 2 tidak dimulai.** Buffer akhir tahun dipakai untuk
memperbaikinya, bukan untuk menambah fitur.

### 13.2 Skenario UAT

UAT-001 sampai UAT-014 dan UAT-020 sampai UAT-025 dari v1.2 **tetap berlaku**, dengan dua catatan:
UAT-020 (telemetri) kini menguji bahwa **log operasional** tidak memuat data pasien, dan UAT-019
(lisensi kedaluwarsa) diganti UAT-028 di bawah.

| ID | v1.2 | Status v1.3 |
|---|---|---|
| UAT-015 | Internet mati 2 jam saat jam klinik | **Diganti UAT-026** |
| UAT-016 | Instalasi baru oleh staf klinik pilot | **Diganti UAT-027** |
| UAT-017 | Update dengan kegagalan disimulasikan | **Diganti G-4** |
| UAT-018 | Backup dan restore | **Diganti G-5** |
| UAT-019 | Lisensi berbayar kedaluwarsa | **Diganti UAT-028** |

### Skenario Baru

| ID | Skenario | Hasil yang diharapkan |
|---|---|---|
| **UAT-026** | Koneksi internet klinik putus saat konsultasi | Draft tersimpan dan dipulihkan; penulisan diblokir dengan pesan jujur. Bila OD-15 = opsi B, riwayat dan alergi tetap terbaca |
| **UAT-027** | Klinik pilot mendaftar sendiri dan go-live | Selesai hanya dengan panduan, di hari yang sama; tidak ada sandi bawaan tersisa |
| **UAT-028** | Entitlement add-on dicabut | Free Core dan ekspor data tidak terpengaruh; hanya transaksi baru modul berbayar yang berhenti (BR-026) |
| **UAT-029** | Dua tenant, data serupa, seluruh endpoint | Nol baris silang; penolakan tercatat di audit |
| **UAT-030** | Pendaftaran massal dari satu sumber | Ditahan untuk tinjauan; metrik laju memicu alert |
| **UAT-031** | Restore satu tenant | Data tenant itu pulih; tenant lain tidak terganggu sama sekali |

### 13.3 Gerbang Rilis Publik

- Seluruh alur P0 lolos UAT
- **G-1 dan G-2 hijau di CI, bukan sekali jalan**
- Tidak ada cacat keamanan kritis atau tinggi yang belum terselesaikan
- **Penetration test** terhadap aplikasi publik dan layanan cloud selesai, temuan kritis ditutup
- Minimal satu klinik pilot mendaftar sendiri dan go-live hanya dengan panduan
- **ToS, pemberitahuan privasi, dan DPA** ditinjau untuk distribusi internasional dan diterbitkan
- Lisensi code set yang dibundel sudah bersih — **ICD-10 WHO butuh lisensi WHO sebelum rilis publik komersial** (OD-05)
- **Ekspor data penuh (`FR-PLT-015`) aktif kembali** — sejak 26 Okt fitur ini ditahan (BR-026)
- Set dokumentasi English lengkap; kanal dukungan komunitas aktif
- **RPO dan RTO tercatat sebagai angka nyata**, dan dipublikasikan kepada klinik

---

## 14. Risiko Proyek dan Bisnis

Risiko v1.2 yang **tetap berlaku**: integrasi nasional wajib di sebagian negara; peluncuran
English-only; kompetitor open-source kuat; lisensi terminologi; CDS sebagai perangkat medis;
hukum perlindungan data yang beragam; beban dukungan pengguna gratis; konversi rendah ke
berbayar; tanggung jawab hukum; ketidakcocokan alur klinis antar negara; scope creep.

Risiko v1.2 yang **gugur**: klinik tidak melakukan update; keberagaman perangkat keras dan OS
klinik; pembajakan modul berbayar.

### Risiko Baru dan Diperberat

| Risiko | Dampak | Mitigasi |
|---|---|---|
| **Kebocoran data antar-tenant** | **Terburuk yang mungkin terjadi.** Rekam medis satu klinik terbaca klinik lain; kemungkinan mengakhiri produk | WS-1 dikerjakan pertama; RLS di database bukan di aplikasi; uji dua tenant di setiap build; gagal tertutup bila konteks hilang; G-1 dan G-2 tidak dapat dinegosiasikan |
| **Migrasi mengenai semua tenant serentak** | Tidak ada klinik pertama yang menanggung risiko atas nama yang lain | Pola expand/contract maju-saja; uji terhadap data berbentuk produksi; rollback terbukti (BR-033) |
| **Biaya tumbuh tanpa gerbang pendapatan** | Adopsi yang berhasil menjadi beban finansial | Metering per tenant (`FR-CLD-010`); ambang OD-16; multi-tenancy berbagi-segalanya; anti-penyalahgunaan pendaftaran |
| **Kehilangan operasi luring adalah risiko klinis** | Alergi dan riwayat tidak terbaca saat koneksi hilang — bukan sekadar ketidaknyamanan | OD-15; PWA baca-saja (`FR-CLD-011`) sebagai mitigasi minimum |
| **Syntechmi kini pemroses data** | Paparan hukum yang sebelumnya tidak ada sama sekali | DPA berversi sebelum pasien pertama; akses staf teraudit; tinjauan legal di Fase 0 |
| **Pemadaman tunggal memengaruhi seluruh klinik** | Di self-hosted, kegagalan bersifat lokal | SLO dipublikasikan; halaman status; prosedur insiden; latihan restore berkala |
| **Terkunci pada satu penyedia cloud** | Biaya berpindah tinggi | Komponen portabel: PostgreSQL, S3-compatible, kontainer OCI; tanpa layanan terkelola khas satu penyedia di jalur kritis |
| **Vuetify 3 mendekati akhir dukungan** | Memulai produk baru di atas pustaka yang jendela keamanannya tinggal sembilan bulan | OD-20 — naik ke Vuetify 4 dan Nuxt 4 **sebelum** Fase 1, saat template masih kosong |
| **Kompetensi tim adalah React** | Kurva belajar Vue nyata | Waktu belajar dianggarkan, bukan diasumsikan; theme dipisahkan sebagai token agar tidak terikat pustaka |

---

## 15. Asumsi dan Keputusan Terbuka

### 15.1 Asumsi

- UCMS menyasar klinik rawat jalan di negara mana pun; segmen primer klinik independen satu site
  **dengan koneksi internet andal**
- Tidak ada integrasi nasional atau country pack yang dibangun Syntechmi
- **Syntechmi memasang, mengoperasikan, dan memelihara infrastruktur**; klinik tidak menyediakan
  perangkat keras apa pun
- Pembayaran dicatat manual di MVP; integrasi payment gateway nanti
- Integrasi sistem laboratorium, portal pasien, dan payer connector bukan bagian Free Core MVP. **Catatan 16 Nov 2026:** PO meminta order dan hasil penunjang (`FR-ORD-001…008`) masuk register; apakah itu bagian Free Core atau add-on, serta prioritas dan fasenya, belum diputuskan (OD-22; usulan P1, Fase 3). Lingkup §1.3 belum diubah

### 15.2 Keputusan yang Dibutuhkan Sebelum Baseline Development

| ID | Keputusan | Mengapa penting | Status |
|---|---|---|---|
| OD-01 | Model lisensi: freeware dengan ToS vs open-core | Kepercayaan, komunitas, risiko fork | Terbuka. **Sementara (PO, 26 Okt): UCMS berjalan tanpa lisensi apa pun** — tidak ada kunci lisensi; entitlement tenant hanya dicatat, belum menggerbangi fitur |
| ~~OD-02~~ | ~~Matriks OS dan perangkat keras yang didukung~~ | — | **Dihapus** — tidak ada perangkat keras klinik di cloud |
| OD-03 | Harga dan mata uang harga untuk add-on, layanan, jaringan payer | Model pendapatan | Terbuka |
| OD-04 | Pasar prioritas dan negara pilot | Desain pilot, rekrutmen mitra, cakupan tinjauan legal. **Kini juga: keandalan internet** | Terbuka |
| OD-05 | Code set dibundel vs diimpor klinik, dan lisensinya | Pengalaman siap-pakai vs paparan hukum | **Diputuskan (PO, 26 Okt):** dibundel — **ICD-10 WHO 2019** dan **ICD-10-CM April 2026** (diagnosis) sebagai satu katalog sistem bersama, baca-saja; klinik memilih yang dipakai (bawaan: ICD-10 WHO); impor code set sendiri tetap bisa. Lisensi dibebaskan dahulu untuk development dan pilot; **lisensi WHO wajib sebelum rilis publik komersial** (§13.3). ICD-10-CM domain publik. Tanpa code set tindakan bawaan |
| OD-06 | Field pendaftaran dan consent saat mendaftar | Kualitas lead vs gesekan; kepatuhan perlindungan data | Terbuka |
| OD-07 | Program mitra dan model akses Integration API | Skala instalasi, konektor lokal, dukungan | Terbuka |
| OD-08 | Asuransi/TPA pertama untuk jaringan payer | Jalur pendapatan strategis | Terbuka |
| OD-09 | Prompt consent telemetri dan bawaannya | Pengukuran vs kepercayaan. **Berubah sifat** — kini metering operasional | Terbuka |
| OD-10 | Nilai bawaan parameter regulasi | Perilaku aman siap-pakai lintas yurisdiksi | **Diusulkan**: correction window 0 jam, retensi tak terbatas, penegakan lisensi mati. **Penegakan lisensi praktisi mati — dikonfirmasi PO 26 Okt** (lisensi praktisi opsional) |
| OD-11 | Hukum dan yurisdiksi yang mengatur ToS **dan DPA** | Keberlakuan hukum internasional. **Diperberat** — kini ada DPA | Terbuka |
| OD-12 | Nama produk/merek untuk distribusi internasional | Pemasaran dan pemeriksaan merek dagang | Terbuka |
| **OD-13** | **Ratifikasi ADR-001 (stack dan arsitektur cloud)** | Memblokir **seluruh** pekerjaan backend | Jatuh tempo 20 Nov |
| **OD-14** | **Penyedia cloud dan region awal** | Tidak ada tempat men-deploy apa pun | Jatuh tempo 20 Nov. **Sementara (PO, 25–26 Okt):** VPS development di cloud lokal, PostgreSQL di server yang sama; diakses lewat IP dulu, lalu domain sendiri lewat Traefik |
| **OD-15** | **Strategi luring: terima batasan / PWA baca-saja / PWA baca-tulis** | Menentukan `FR-CLD-011` dan NFR-003; selisih ±1 minggu frontend. **Opsi C berarti P1 butuh enam minggu** | Jatuh tempo 20 Nov |
| **OD-16** | **Batas biaya maksimum per klinik per bulan** | Ambang untuk `FR-CLD-010` dan NFR-017; tanpa angka ini metering tidak punya acuan | Jatuh tempo 20 Nov |
| **OD-17** | **Kebijakan saat tenant melampaui ambang biaya** | Batas penggunaan wajar, penurunan layanan, atau konversi ke berbayar | **Baru di v1.3** |
| **OD-18** | **SLO ketersediaan yang dipublikasikan** | NFR-002; menentukan arsitektur redundansi dan biayanya | **Baru di v1.3** |
| **OD-19** | **Nitro atau NestJS untuk API** (ADR-002) | Memblokir WS-1. Dua proses yang membuka transaksi ke database yang sama menggandakan tempat BR-030 bisa dilanggar | Jatuh tempo 20 Nov |
| **OD-20** | **Kapan naik ke Vuetify 4 + Nuxt 4** | **Sudah diuji** (ADR-002): 1 baris Nuxt, 5 perbaikan SCSS Vuetify, 2 pekerjaan CSS tersisa | Rekomendasi: sebelum Fase 1 |
| **OD-21** | **Arah struktur layar klinis** | Empat arah navigasi dan tiga usulan prinsip sudah dibuat. `FR-CLN-002` deret waktu adalah prasyarat dua di antaranya | **Diputuskan (PO, 26 Okt): arah 02 Patient Shell + gerbang pengakuan alergi dari arah 03** (`Arah-Design-UI-UCMS.md`) |
| **OD-22** | **Order & hasil penunjang (`FR-ORD-001…008`): Free Core atau add-on, prioritas, fase; cara menyimpan PDF hasil eksternal; apakah kode LOINC dibundel atau dimasukkan klinik** | Menentukan lingkup §1.3, beban Fase 3 (§12.1), kebutuhan penyimpanan berkas (§9.2) dan eksposur lisensi terminologi (ketentuan LOINC/Regenstrief belum ditelaah). Aturan bisnis dan skenario penerimaan kelompok ini belum ditulis | **Baru (16 Nov 2026)**; usulan P1, Fase 3. **Catatan 16 Nov:** PO meminta dikerjakan lebih dulu; dibangun dengan jawaban sementara (PDF di database klinik ≤ 5 MB, LOINC dari daftar Universal Lab Orders yang dibundel (17 Nov; file resmi LOINC, atribusi di `NOTICE.md`) atau diketik klinik, tanpa izin terpisah) — lihat register fungsi §5.14 |

---

## 16. Rekomendasi Akhir

Bangun UCMS sebagai **sistem klinik cloud multi-tenant, gratis, dan country-agnostic**, dengan
lima hal yang tidak boleh dikompromikan:

1. **Isolasi tenant adalah produknya.** Bukan fitur, bukan kebutuhan non-fungsional. Satu
   kebocoran rekam medis antar-klinik mengakhiri produk ini sebelum sempat punya pengguna. Itu
   sebabnya G-1 dan G-2 tidak dapat dinegosiasikan, dan itu sebabnya WS-1 dikerjakan lebih dulu
   daripada apa pun.

2. **Biaya per tenant adalah batasan arsitektural, bukan catatan keuangan.** Cloud + gratis +
   global berarti adopsi yang berhasil adalah beban finansial yang tumbuh linier. Ambang OD-16
   harus ada sebelum kode pertama ditulis, karena ambang itulah yang memaksa multi-tenancy
   berbagi-segalanya.

3. **Generik mengalahkan lokal.** Setiap aturan spesifik negara tetap berupa parameter
   konfigurabel; tidak ada integrasi nasional di peta jalan.

4. **Hilangnya operasi luring adalah kemunduran klinis, bukan sekadar perubahan arsitektur.**
   OD-15 harus diputuskan dengan sadar dan jujur, bukan dibiarkan terjadi karena cloud.

5. **BRD ini memegang mengapa; register fungsi memegang apa.** Jangan salin 152 requirement ke
   dua dokumen — keduanya akan menyimpang, dan yang pertama berubah akan membuat yang kedua
   salah tanpa ada yang menyadarinya.

**Artefak berikutnya:** ToS, DPA dan pemberitahuan privasi (legal, Fase 0) · desain database
fisik dengan kebijakan RLS · spesifikasi API · rencana uji isolasi tenant · outline dokumentasi.
~~Keputusan OD-21 arah struktur layar klinis~~ — diputuskan 26 Okt (§15.2).

---

## Lampiran A — Glosarium

Glosarium v1.2 tetap berlaku, dengan perubahan dan tambahan:

| Istilah | Definisi |
|---|---|
| **Tenant** | Satu organisasi klinik di dalam instalasi bersama. Menggantikan "installation" |
| **Isolasi tenant** | Jaminan bahwa data satu tenant tidak dapat terbaca tenant lain, ditegakkan di database lewat Row Level Security |
| **RLS** | Row Level Security — kebijakan PostgreSQL yang menyaring baris berdasarkan konteks sesi |
| **Pengendali data / Pemroses data** | Klinik adalah pengendali; **Syntechmi adalah pemroses** |
| **DPA** | Data Processing Agreement antara klinik dan Syntechmi |
| **Expand/contract** | Pola migrasi: tambah kolom → tulis ganda → backfill → baca baru → hapus lama, masing-masing rilis terpisah |
| ~~Self-hosted~~ | **Tidak berlaku lagi** |
| ~~EULA~~ | Diganti **Terms of Service** |

## Lampiran B — Requirement yang Gugur

| Gugur | Pengganti |
|---|---|
| `FR-PLT-001` Installer | Tidak ada yang dipasang di klinik |
| `FR-PLT-002` System requirements check | Tidak ada perangkat keras klinik untuk diperiksa |
| `FR-PLT-005` Signed updates | `FR-CLD-008` continuous deployment dengan kontainer bertanda tangan |
| `FR-PLT-006` Safe update with rollback | `FR-CLD-008` deploy tanpa downtime + rollback otomatis |
| `FR-PLT-007` Backup scheduler | `FR-PLT-018` backup terkelola + PITR, tanggung jawab Syntechmi |
| `FR-PLT-008` Restore and restore test | UC-08; RPO/RTO sebagai angka nyata (G-5) |
| `FR-PLT-009` License registration | `FR-CLD-004` pendaftaran mandiri |
| `FR-PLT-010` Module entitlement | Entitlement sebagai atribut record tenant (BR-028) |
| `FR-PLT-011` License grace and non-lock | Tidak ada mode luring yang perlu masa tenggang |
| `FR-PLT-016` Auto-start and recovery | Urusan orkestrator kontainer |
| `FR-PLT-017` Time synchronization check | Jam server dikelola penyedia cloud |
| `FR-PLT-019` Remote access | Seluruh produk kini diakses jarak jauh |

## Lampiran C — Hubungan dengan SRS Klinik KIA

SRS Klinik KIA v1.1 menjelaskan sistem klinik KIA khusus Indonesia yang kebutuhan intinya mencakup
integrasi SATUSEHAT dan BPJS serta regulasi Indonesia. Karena UCMS tidak mencakup integrasi
nasional, SRS KIA **bukan** vertical pack UCMS dan tetap inisiatif terpisah.

**Inisiatif KIA dihentikan pada 20 Oktober 2026.** Kemungkinan pemakaian ulang di kemudian hari:
alur kesehatan ibu dan anak yang generik — episode perawatan, kurva pertumbuhan, jadwal imunisasi
sebagai data konfigurabel — dapat menjadi modul spesialis UCMS yang country-agnostic, tanpa
integrasi Indonesianya.
