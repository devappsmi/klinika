# Fase 1 Kickoff — Kode WS-1 + WS-2 + WS-3 + WS-5 (+ viewer audit WS-4, kontainer WS-6) + irisan MVP Fase 2 (klinis, kasir & billing, janji temu, farmasi, penjamin & asuransi, dasbor & laporan, pelengkap P0, code set bawaan, ekspor dimatikan + VPS lewat Traefik, daftar tanpa konfirmasi e-mail)

| | |
|---|---|
| **Tanggal** | 24 Okt 2026: WS-1 pagi, WS-2 siang, WS-3 sore, WS-5 petang; staf platform, viewer audit, dan kontainer bertanda tangan malam; **irisan MVP klinis** larut malam · 25 Okt pagi: **irisan kasir & billing**, lalu **janji temu & jadwal dokter**, lalu **farmasi & stok** · 25 Okt sore: **penjamin & asuransi**, lalu **dasbor & laporan inti** · 25 Okt petang: **pelengkap P0** (consent, template dokumen, impor master data, ekspor data penuh), lalu **kit server development** (OD-14 sementara) · 26 Okt pagi: **code set bawaan** (OD-05), lisensi dibebaskan, **OD-21 resmi** · 26 Okt siang: **ekspor data penuh dimatikan**, **VPS: IP dulu, lalu domain lewat Traefik** · 26 Okt sore: **daftar klinik tanpa konfirmasi e-mail** (server development) |
| **Dasar** | BRD v1.3 · Rencana Phase 1 (Revisi) · ADR-001 · ADR-002 · Arah-Design-UI · Function List · tiket ClickUp P1 |
| **Lokasi kode** | `D:\SOURCE CODE\UCMS`, **376 berkas**. Isi PC diverifikasi **identik** dengan workspace lewat SHA-256 seluruh berkas (26 Okt sore; daftar tanpa e-mail: 16 berkas berubah dalam dua paket; sebelum tiap penimpaan, seluruh 376 berkas PC dicek masih sama dengan daftar sebelumnya; tidak ada berkas lebih/kurang). Daftar checksum: `_incoming\SHA256SUMS-noverify2.txt`. Paket VPS: `_incoming\ucms-deploy-20261026c.tar.gz` |
| **Status uji** | API **1637 uji, semua hijau** (1406 + 4 uji `MFA=off` (4 Nov) + 17 uji `TENANCY` (14 Nov) + 18 uji reset password admin (15 Nov: 13 khusus + 5 sapuan harness) + 8 uji administrator semua izin (15 Nov) + 16 uji resep tambahan (16 Nov: 11 khusus + 5 sapuan harness) + 21 uji daftar kunjungan (16 Nov: 11 khusus + 10 sapuan harness) + 122 uji order & hasil penunjang (16 Nov: 36 khusus + 1 ekspor + 85 sapuan harness) + 12 uji LOINC (17 Nov: 7 khusus + 5 sapuan harness) + 13 uji katalog contoh (17 Nov: 8 khusus + 5 sapuan harness); 4 uji format IDR yang sempat merah diperbaiki di PR #5 (7 Nov)) (28 berkas: 23 pendaftaran termasuk 5 uji daftar tanpa e-mail, 5 ekspor penuh termasuk keadaan *off*, 12 code set bawaan, 9 uji impor + 8 uji unit pembaca berkas, 4 ekspor penuh, 7 consent, 5 template dokumen, 31 laporan, 23 penjamin, 37 farmasi, 24 janji temu, 31 billing, 36 aturan klinis); uji klinis + code set, laporan, billing, ekspor, dan impor (153) juga hijau dengan server `TZ=UTC` dan sesi PostgreSQL `America/Los_Angeles` · web **212/212** (G-7 + uji sumbu grafik & periode) · typecheck API **dan** web **0 error** · tenant-rules bersih · alur browser klinis **23/23**, kasir **25/25**, janji temu **15/15**, farmasi **26/26**, penjamin **34/34**, dasbor & laporan **22/22**, pelengkap P0 **23/23**, code set bawaan **19/19**, VPS lewat IP **4/4**, VPS di belakang Traefik v3.5 **11/11**, daftar tanpa e-mail **7/7**, 0 error konsol |
| **Gerbang** | **G-1, G-2 hijau** (kini 259 route: 66 klinis, 27 billing, 15 janji temu, 15 farmasi, 19 penjamin, 4 dasbor & laporan, 13 pelengkap P0, 17 order & hasil penunjang + 1 pencarian LOINC + 1 katalog contoh; 259 route seluruhnya) · **G-3 dibangun** (sesi manusia belum) · **G-6 sebagian** (akses baca data klinis tercatat; ringkasan volume dan endpoint belum, lihat `hp5` di §4) · **G-7 hijau** · G-8 sebagian |

> **Koreksi atas laporan sebelumnya.**
> 1. Versi dokumen ini sebelumnya (dan komentar di tiket `hnv`) menyebut "CI `pnpm typecheck` root merah". Itu tidak tepat: CI waktu itu **hanya** menjalankan typecheck API. Typecheck web memang merah, tetapi hanya terlihat saat dijalankan lokal. Kini CI menjalankan keduanya, 0 error. Komentar di `hnv` sudah dikoreksi.
> 2. `hp5` (log akses baca) sebelumnya ditulis "complete". Setelah dicek per AC di tiket, **belum**: endpoint belum disimpan, pencatatan belum di satu lapisan, dan baca berulang belum diringkas. Status di ClickUp kini *in progress*.

---

## 0zd. Tombol *Load sample tests* di *Tests & labs* — 17 Nov

**Permintaan PO (Firman, 17 Nov):** setelah dialog *Order tests* terlihat kosong di klinik yang katalognya belum diisi, dan saya menawarkan dua perbaikan: "ya, tambahkan tombol Load sample tests".

Keputusan yang saya ambil dan bisa diubah:
- **Satu daftar contoh, satu jalur:** `POST /v1/diagnostic-tests/samples` (`config.manage`) menambahkan katalog contoh dari `clinical/orders/sample-catalog.ts` (15 pemeriksaan lab dan radiologi dengan parameter, rentang dewasa yang indikatif, kode LOINC; bila diminta, 2 lab rekanan fiktif) **hanya yang belum ada**. Skrip seed demo tidak lagi menyimpan salinan datanya sendiri: langkahnya memanggil rute yang sama (`--dry-run` memakai `?dryRun=true`; server tanpa rute itu dilewati). Uji kode LOINC kini memeriksa daftar di API.
- **Yang sudah ada dibiarkan apa adanya:** pemeriksaan dibandingkan menurut kode **atau nama**, tanpa membedakan huruf besar-kecil, termasuk yang sudah dimatikan; jadi yang sudah diubah atau dimatikan klinik tidak disentuh atau dihidupkan lagi, dan yang ditulis klinik sendiri dengan kode lain tidak digandakan.
- **Satu transaksi, aman untuk dua klik serentak** (`ON CONFLICT DO NOTHING` pada indeks unik; yang kalah melewati). `?dryRun=true` hanya menghitung, tanpa menulis apa pun (juga tanpa audit). Jawabannya `{ dryRun, tests: { created, existing }, labs: { created, existing } }`.
- **Audit:** tiap baris yang ditambahkan dicatat seperti buatan tangan (`diagnostic_test.created`, `partner_lab.created`, `metadata.sample = true`) ditambah satu `diagnostic_catalog.samples_loaded` bila klik itu menambah sesuatu. Tidak ada tanda "contoh" di barisnya dan belum ada tombol matikan-massal; yang ditambahkan dicari lewat jejak audit.
- **UI:** tombol di header dan di keadaan kosong; dialog konfirmasi yang lebih dulu meminta rencana dari server ("15 tests will be added (0 are there already)"); **centang lab rekanan mati secara bawaan** (nama fiktif harus dipilih sadar); **peringatan** bahwa ini contoh, bukan acuan klinis (rentang dewasa tunggal dalam satuan konvensional; periksa untuk pasien dan satuan lab; hasil menyimpan flag-nya dan belum bisa dikoreksi); dialog tidak bisa ditutup saat memuat. Dialog *Order tests* yang katalognya kosong memberi tautan ke halaman itu bagi yang berhak; daftar pilihan order kini menampilkan kode pemeriksaan.
- **Pemeriksaan contoh langsung bisa dipesan** (aktif). Alternatif yang lebih aman (dimuat dalam keadaan mati sampai ditinjau) membuat tombol ini tidak berguna untuk mencoba; keputusan PO bila Bapak ingin itu.
- Tanpa migrasi, tanpa flag lingkungan.

### Yang dibangun
| Area | Isi |
|---|---|
| **API** | `sample-catalog.ts` (data), `DiagnosticCatalogService.loadSamples` + rute `POST /v1/diagnostic-tests/samples`; satu entri registry (sapuan memakai `dryRun` supaya tidak mengisi klinik uji). |
| **Web** | `pages/settings/diagnostics.vue` (tombol, dialog, keadaan kosong), `components/clinical/OrdersPanel.vue` (tautan di dialog kosong, kode di daftar pilihan), teks i18n (+ pseudo-locale). |
| **Skrip** | `scripts/seed-master-data.mjs` memanggil rute; `data.mjs` tanpa data pemeriksaan. |
| **Uji** | `test/clinical/sample-catalog.spec.ts` (8 uji): izin dan validasi; dry-run tanpa tulis; lab hanya bila diminta dan tidak ganda; isi (parameter, rentang, LOINC, dokter melihatnya); yang diubah atau dimatikan klinik dibiarkan; audit; pemeriksaan serupa menurut nama tidak digandakan dan dua klik serentak menambah sekali; terisolasi antarklinik dan langsung bisa dipesan dengan flag mengikuti rentang. Sapuan harness: +1 route × 5. |

### Cek
- API **1637/1637 uji** (1624 + 13), suite penuh pada kode final; typecheck API dan web 0 error TS; tenant-rules bersih; web 212/212; pseudo `--check` terkini.
- Browser (server dev lokal, **klinik baru yang katalognya kosong** dibuat lewat API platform): dialog *Order tests* kosong dengan tautan, halaman dengan tombol di keadaan kosong, dialog dengan rencana, memuat (15 pemeriksaan dan 2 lab), baris muncul, klik kedua "Nothing to add" (tombol mati), dialog order berisi 15 pilihan; 0 error konsol. Pseudo-locale 1024 px dan 390 px tanpa overflow (dijalankan sebelum perbaikan review; alur 1280 px diulang sesudahnya).

### Review independen
Subagent baru (tanpa kesimpulan saya; hanya membaca dan menalar): **API sehat** (idempoten, dry-run tidak menulis, balapan dua permintaan serentak tanpa deadlock, rollback termasuk audit, 4xx bukan 500, izin dan isolasi tenant). Temuan:
1. **Rentang contoh langsung bisa dipesan dan flag-nya tersimpan permanen** (menengah; mis. Hb 12 sampai 17 menandai pria dengan 12,5 "normal"; glukosa mmol/L terhadap rentang mg/dL ditandai rendah): peringatan kini kotak peringatan yang menyebut satuan, jenis kelamin dan usia, dan bahwa flag tersimpan dan belum bisa dikoreksi. *Belum:* memuat dalam keadaan mati (keputusan PO di atas).
2. **Lab rekanan fiktif ikut bawaan** (rendah): kini mati secara bawaan; label tidak lagi memuat angka 2.
3. **Pemeriksaan serupa dengan kode lain digandakan** (rendah): kini dibandingkan juga menurut nama; daftar pilihan order menampilkan kode.
4. **Dialog bisa ditutup saat memuat, dan tidak ada ulang bila rencana gagal** (rendah): dialog tak bisa ditutup saat memuat; tombol ulang di peringatan galat; wilayah `aria-live` untuk rencana.
5. **Penelusuran: baris tidak bertanda contoh; ringkasan ditulis juga saat tidak ada yang ditambah** (rendah): ringkasan hanya bila ada yang ditambahkan. Tanda pada baris dan tombol matikan-massal tidak dibuat.
6. **Skrip: pesan 404 menyesatkan untuk server yang punya order tetapi belum punya rute** (rendah): pesan diperbaiki.
7. **Dokumen:** referensi lama ke `data.mjs` di status log §0zb adalah teks historis; catatan di bawah.
8. **Kecil, dicatat:** daftar pemeriksaan dan lab berhenti di 500 baris tanpa halaman (perilaku lama); klinik dengan lebih dari 500 pemeriksaan mungkin tidak melihat contoh yang baru ditambah.
- **Diperiksa pemeriksa dan baik:** semua yang tertulis di atas pada API dan web (guard urutan jawaban rencana, tombol Muat hanya bila ada rencana dan ada yang ditambah, kunci i18n ada semua).

### Belum termasuk
- Memuat contoh dalam keadaan mati atau meminta konfirmasi bahwa rentangnya sudah ditinjau; tanda "contoh" di baris dan tombol matikan-massal.
- Rentang menurut jenis kelamin dan usia, serta satuan per klinik.
- Catatan: di §0zb, kalimat "Data seed: `DIAGNOSTIC_TESTS`/`PARTNER_LABS` di `data.mjs`" kini historis: daftar itu pindah ke `apps/api/src/clinical/orders/sample-catalog.ts`.

---

## 0zc. Daftar LOINC Universal Lab Orders dibundel + pencarian di *Tests & labs* — 17 Nov

**Permintaan PO (Firman, 17 Nov):** "apakah bisa mendapatkan tabel resmi LOINC dan dimasukkan sebagai data seed?" Jawaban saya: bisa, tetapi unduhan butuh akun loinc.org dan penerimaan lisensi (dan `loinc.org` tidak terjangkau dari sesi cloud ini). Firman mengunduh dan mengirim file **LOINC Universal Lab Orders Value Set** (1.519 kode order lab yang umum, kolom `LOINC_NUM`, `LONG_COMMON_NAME`, `ORDER_OBS`; tanpa satuan dan tanpa radiologi) bersama ReadMe-nya. Itu bukan seluruh tabel LOINC.

Keputusan yang saya ambil dan bisa diubah:
- **Dibundel sebagai set kode jenis ketiga** (`kind: lab_order`, `loinc_lab_orders@2026-11`, migrasi `0018`), lewat pemuat set kode yang sama dengan ICD-10 (idempoten, file yang sudah dirilis tidak pernah ditulis ulang, unduhan baru = versi baru). Berkas dibuat dari CSV oleh `scripts/build-loinc-lab-orders.mjs` (nama tidak diubah, diurutkan, hasilnya selalu sama; CSV mentah **tidak** dimasukkan ke repositori).
- **Bukan set pengodean:** pilihan `clinical.bundled_code_sets` hanya menerima kunci ICD-10, dan halaman *Code sets* hanya mendaftar set diagnosis dan prosedur. Set LOINC tidak muncul di pencarian diagnosis.
- **Label versi `2026-11` = bulan unduhan.** File tidak memuat nomor rilis LOINC; kalau Bapak menyebut nomor rilisnya, saya pasang di nama set dan dokumen.
- **Pencarian:** `GET /v1/loinc/lab-orders?q=` (maks. 50 baris; `config.manage` atau `clinical.read`): kode persis dulu, lalu kode berawalan, lalu nama berawalan, lalu nama pendek; setiap kata harus cocok; `%`, `_`, `\` adalah huruf biasa; satu huruf atau NUL: 400. Tanpa `q`: hanya set dan pemberitahuan lisensinya. **Tidak dicatat di audit** (data referensi bersama, tanpa baris klinik).
- **Kolom LOINC di *Tests & labs*** (untuk tiap pemeriksaan dan tiap parameter): saran saat mengetik, kode tetap boleh diketik bebas; kode yang tidak ada di daftar diberi peringatan, bukan ditolak; memilih saran mengisi nama bila masih kosong. **Kode radiologi tidak diperiksa** (bukan bagian file ini). Di kolom parameter yang sempit petunjuknya singkat, karena kode *hasil* yang benar memang bisa tidak ada di daftar *order*.
- **Pemberitahuan hak cipta LOINC** (teks di `manifest.json`, `licence`): tampil di halaman dan di dalam dialog pemeriksaan, ikut tiap jawaban pencarian, dan ada di `NOTICE.md` baru. **Redaksinya dari ingatan saya tentang halaman lisensi dan belum bisa dicocokkan** (`loinc.org` tidak terjangkau dari sini); **tahun "1995-2026" seharusnya tahun rilis LOINC file itu**, bukan tahun unduhan. Perlu diperiksa Bapak sebelum rilis publik (OD-22). Lisensi LOINC sendiri belum saya baca; syarat meneruskan ketentuannya ke pengguna akhir belum diperiksa.
- **Data seed diselaraskan dengan file resmi:** semua kode LOINC pemeriksaan dan parameter lab di seed kini kode dari set ini, diperiksa oleh uji. Yang tidak ada di set diganti padanan resminya (hematokrit `20570-8`, HbA1c `17856-6`, LDL `2089-1`) atau dikosongkan (protein dan leukosit esterase dipstik). **Harganya:** padanan resmi itu spesifik metode (hematokrit hitung, HbA1c HPLC); kode hasil yang lazim (`4544-3`, `4548-4`, `13457-7`) tidak ada di daftar *order* dan karena itu tidak dipakai. Kode radiologi (`36643-5`, `24558-9`, `11525-3`) tetap, dan satu-satunya yang diperiksa tangan.

### Yang dibangun
| Area | Isi |
|---|---|
| **Data** | `apps/api/db/codesets/loinc-lab-orders-2026-11.tsv.gz` (1.519 kode, 21 KB), entri di `manifest.json`, `scripts/build-loinc-lab-orders.mjs`, `NOTICE.md`. |
| **Migrasi** | `0018_lab_order_code_set.sql`: CHECK jenis set bertambah `lab_order` (hanya menambah nilai). Pemuat dan skema memakai kunci dan jenis baru; `CODING_SET_KEYS` memisahkan set pengodean dari set lain. |
| **API** | `clinical/orders/loinc.ts` + satu entri registry; daftar set bawaan dibatasi ke diagnosis dan prosedur. |
| **Web** | `components/clinical/LoincField.vue` (saran, pemeriksaan kode, petunjuk), `pages/settings/diagnostics.vue`, teks i18n (+ pseudo-locale). |
| **Uji** | `test/clinical/loinc.spec.ts` (7 uji): isi file apa adanya (nama resmi, nama berkoma), dimuat sebagai jenis tersendiri dan tak bisa dipilih untuk pengodean, pencarian (kode, kata, urutan, batas), teks yang diketik adalah teks, izin, **kode lab seed semuanya ada di set** (radiologi: tepat tiga kode di luar set), skrip build (urut, kutip dan koma, menolak berkas yang bukan LOINC); `bundled-codes.spec.ts` disesuaikan (3 set). Sapuan harness: +1 route × 5. |

### Cek
- API **1624/1624 uji** (1612 + 12), suite penuh pada kode final; typecheck API dan web 0 error TS; tenant-rules bersih; web 212/212; pseudo `--check` terkini.
- Browser (server dev lokal): pencarian "hemoglobin blood" memberi 9 saran; memilih `718-7` mengisi kode dan nama; kode 99999-9 diberi peringatan "not in the bundled list"; parameter "platelets" mengisi kode dan nama; radiologi diberi catatan tidak diperiksa; tidak ada galat merah saat mengetik nama; pemberitahuan LOINC di halaman dan di dialog; 0 error konsol. Pseudo-locale 1024 px dan 390 px tanpa overflow (dijalankan sebelum perbaikan review; alur 1280 px diulang sesudahnya). Safari/Firefox belum.

### Review independen
Subagent baru (tanpa kesimpulan saya; hanya membaca dan menalar): pemuat, migrasi, isolasi, SQL pencarian, dan kebocoran ke pengodean dinilai sehat; tidak ada cacat yang memblokir. Temuan dan tindakannya:
1. **Galat merah saat mengetik nama** (benar): validasi kini hanya saat kolom ditinggalkan, pesan "pick a suggestion, or type a code like 2345-7".
2. **Petunjuk "tidak ada di daftar" menyesatkan untuk parameter, dan seed dibengkokkan mengikuti daftar order** (benar sebagian): petunjuk parameter kini singkat. **Seed tetap memakai kode yang terverifikasi** (keputusan di atas) dan harganya dicatat; uji tetap mewajibkan keanggotaan di set. Bila Bapak lebih suka kode hasil lazim (`4544-3`, `4548-4`, `13457-7`), uji perlu daftar pengecualian bernama.
3. **Pemberitahuan lisensi hanya di halaman, bukan di dialog; teks manifest tanpa kalimat merek dagang** (benar): ditambahkan di dialog dan di manifest (sama dengan `NOTICE.md`; diuji). *Belum:* mencocokkan redaksi dan tahun dengan sumber resmi.
4. **Saran basi setelah kolom dikosongkan, dan saran lab tertinggal saat kategori jadi radiologi** (benar): diperbaiki.
5. **Banyak permintaan cek kode; hint salah bila set belum dimuat** (benar): hasil cek di-cache per kode selama halaman terbuka; tanpa hint bila set tidak ada di server.
6. **`picked` tak pernah direset; baris parameter berkunci indeks** (benar): diperbaiki (kunci per baris).
7. **Setelah `rollback.sh` image lama mendaftar set LOINC di halaman Code sets dan memberi 400 bila dinyalakan** (benar, kosmetik, dari celah CLD-009 yang sudah tercatat): dicatat, tidak diubah.
8. **Komentar lama "tabel LOINC tidak dibundel"**: diperbarui.
- **Diperiksa pemeriksa dan baik:** invarian pemuat (idempotensi, `current`, indeks per set, kunci advisory), skema manifest, nama CHECK di migrasi 0018, tidak ada kebocoran ke pencarian diagnosis, favorit, dan pengodean, SQL terparameter dan pelolosan `LIKE`, biaya pencarian pada 1.519 baris, berkas 1.519 baris unik terurut ASCII, tiap kode lab seed ada di berkas.

### Belum termasuk
- **Seluruh tabel LOINC** (hasil observasi, kelas klinis, satuan umum) dan **kode radiologi** (file LOINC/RSNA Radiology Playbook lain); satuan contoh tidak ikut karena file ini tidak memuatnya.
- Pencocokan redaksi pemberitahuan dan tahun hak cipta dengan halaman lisensi resmi; nomor rilis LOINC.
- `NOTICE.md` tidak ikut ke dalam image API (manifest ikut, dan teks yang sama dilayani API).

---

## 0zb. Katalog pemeriksaan contoh di skrip seed — 16 Nov

**Permintaan PO (Firman, 16 Nov):** setelah mencoba dialog *Order tests* pada klinik yang katalognya masih kosong, "tambahkan pemeriksaan contoh ke skrip seed". PR #21 (order & hasil penunjang) sudah di-merge ke `main`; branch sesi dimulai ulang dari `main` (nama sama, riwayat baru di atas merge itu).

Keputusan yang saya ambil dan bisa diubah:
- **15 pemeriksaan dan 2 lab rekanan fiktif** (`scripts/seed-master-data/data.mjs`: `DIAGNOSTIC_TESTS`, `PARTNER_LABS`): darah lengkap (5 parameter), hemoglobin, gula darah puasa dan sewaktu, HbA1c, profil lipid, asam urat, fungsi ginjal (BUN dan kreatinin), fungsi hati (SGOT/SGPT), urin rutin (pH berangka; protein, glukosa, leukosit esterase dengan rujukan teks "negative"), tes kehamilan urin; radiologi: foto toraks (2 posisi), USG abdomen, USG obstetri, foto panoramik gigi. Radiologi tanpa parameter (hasil berupa temuan tertulis); fungsi ginjal, fungsi hati, dan foto panoramik sengaja tanpa kode LOINC tingkat pemeriksaan (hanya sebagian parameter dari panelnya, atau tidak ada kode yang saya yakini).
- **Rentang rujukan: satu rentang dewasa per parameter**, indikatif saja (katalog belum mengenal usia dan jenis kelamin). **Kode LOINC saya ketik dari ingatan**; satu peninjau independen memeriksanya (di bawah). *Diperbarui 17 Nov (§0zc):* kode lab kini dicocokkan dengan file resmi LOINC Universal Lab Orders; hanya kode radiologi yang tetap diperiksa tangan.
- **Lewat API seperti bagian skrip lain** (tidak ada impor untuk katalog ini; tanpa SQL), sebagai langkah "8b" sebelum pasien. Dijalankan ulang aman (kode pemeriksaan dan nama lab dibandingkan tanpa membedakan huruf besar-kecil), mendukung `--dry-run`, dan dilewati dengan pesan bila server belum punya order penunjang (404).
- Tanpa perubahan aplikasi, migrasi, atau uji API; tidak ada flag baru.

### Cek
- Data diperiksa bentuknya terhadap skema API secara luring (kode unik, LOINC ≤ 7 angka, rentang bawah ≤ atas, satuan ≤ 30 huruf), lalu dijalankan pada klinik demo lokal: `--dry-run` melaporkan 15 + 2, putaran nyata membuat 15 + 2, putaran ulang membuat 0 (sudah ada 15 + 2). Katalog tampil lewat API (17 pemeriksaan di klinik lokal: 15 dari skrip + 2 sisa uji browser).
- Klinik demo lokal berbasis USD, jadi diuji dengan `--any-currency` (hanya basis data dev di sandbox).

### Review independen
Subagent baru memeriksa data dan logika skrip (membaca, memvalidasi bentuk data secara luring terhadap skema API, mensimulasikan langkah seed dengan tiruan; tanpa server dan tanpa basis data): tidak ada yang akan ditolak API, `--dry-run` tidak menulis apa pun, putaran ulang membuat 0, perbandingan kode dan nama tidak peka huruf besar-kecil seperti indeks unik API, 404 melewati langkah sedangkan galat lain tetap berhenti. Temuan dan tindakannya:
1. **Kode LOINC protein urin salah properti** (`2888-6` kuantitatif, padahal dipstik dengan rujukan "negative"): diganti `20454-5` (kehadiran, dipstik) seperti parameter saudaranya.
2. **Tes ginjal bernama "urea" tetapi mengukur BUN** (laboratorium Indonesia melaporkan *ureum*, rentang berbeda): dinamai BUN apa adanya. *Belum:* parameter ureum (`3091-6`, sekitar 15 sampai 43 mg/dL), yang lazim di Indonesia.
3. **Kode panel fungsi hati (`24325-3`) melebihi isi tes** (hanya SGOT dan SGPT): kode dilepas, sejalan dengan fungsi ginjal. Darah lengkap dan urin rutin tetap memakai kode panel (juga sebagian dari panelnya, namanya sama dengan panel; diterima).
4. **Rentang asam urat memakai rentang pria** (3,5 sampai 7,2): dilebarkan menjadi 2,6 sampai 7,2 supaya wanita tidak ditandai rendah.
5. Kecil, diperbaiki: satuan `10*3/uL` diganti `10^3/µL` (terbaca di layar); nama lab "Mitra Medika" mirip nama rumah sakit sungguhan, diganti nama yang jelas fiktif; foto toraks dinamai sesuai kodenya (2 posisi); satu baris `--help` ganda di teks bantuan (sudah ada sebelumnya).
- **Dicatat tanpa diubah:** kode pemeriksaan seed berbeda dari kode layanan penagihan untuk beberapa (kosmetik, order tidak merujuk layanan); langkah ini membaca paling banyak 500 pemeriksaan (klinik demo jauh di bawahnya); pemeriksaan dicocokkan menurut kode saja (nama sama dengan kode lain membuat entri kedua).
- **Kode LOINC yang kurang pasti** menurut peninjau dan saya: `36643-5` (foto toraks 2 posisi), `11525-3` (USG panggul dan janin), `2106-3` (hCG urin). Ketiganya tetap, dengan catatan di atas bahwa klinik harus mencocokkan dengan tabel LOINC.

### Belum termasuk
- Pesanan, hasil, atau pasien contoh yang sudah punya order; rentang menurut usia dan jenis kelamin; tabel LOINC bawaan.

---

## 0za. Order & hasil penunjang (`FR-ORD-001…008`) — 16 Nov

**Permintaan PO (Firman, 16 Nov):** "Kerjakan untuk fungsi fungsi yg ini dahulu", dengan daftar `FR-ORD-001…008` yang ditambahkan ke register di §0z: order lab dan radiologi dari kunjungan; katalog pemeriksaan dengan kode LOINC; tujuan order internal atau lab rekanan; status order (dipesan sampai hasil tersedia atau dibatalkan); hasil terstruktur dengan satuan dan nilai rujukan; flag abnormal terhadap nilai rujukan; unggah PDF hasil eksternal yang ditautkan ke order; dokter menandai hasil "sudah dibaca" (siapa dan kapan tercatat). Ini fitur pertama yang dibangun dari kelompok `ORD`; pertanyaan terbuka OD-22 dijawab **sementara** (di bawah) supaya pekerjaan bisa jalan.

Keputusan yang saya ambil dan bisa diubah:
- **Satu order = satu pemeriksaan.** Memesan beberapa pemeriksaan sekaligus (maks. 20) membuat beberapa order bernomor `ORD-000001`, per klinik. Nama, kode, kategori, dan kode LOINC **disalin** ke order, jadi katalog yang berubah tidak menulis ulang order lama; pemeriksaan dan lab rekanan dimatikan, tidak dihapus.
- **Tanpa izin baru.** Memesan, memulai, mengisi hasil, melampirkan PDF, membatalkan, dan menandai sudah dibaca memakai `clinical.write` (dokter, administrator); melihat memakai `clinical.read`; katalog dan lab rekanan `config.manage`. Alasan: izin baru butuh migrasi untuk setiap klinik yang sudah ada (aturan 12) dan "siapa yang boleh memesan atau membaca hasil" masih keputusan terbuka. **Akibatnya:** perawat (hanya `clinical.write_authorized_sections`) tidak bisa memesan, dan petugas lab internal akan butuh `clinical.write`, izin yang luas.
- **Boleh dipesan** dari kunjungan berjalan atau sudah ditandatangani (finalized, amended), bukan draf triase, ditutup, atau batal; dijaga database juga. **Kunjungan dengan order yang masih terbuka tidak bisa dibatalkan** (`ENCOUNTER_HAS_ORDERS`), dan **yang sudah punya hasil tidak bisa dibatalkan sama sekali** (`ENCOUNTER_HAS_RESULTS`; ditandatangani saja), karena hasil tidak bisa ditarik.
- **Status:** `ordered → in_progress → resulted`, atau `cancelled` dari dua status terbuka dengan alasan (minimal 3 huruf). Tombol *Start* boleh dilewati (dipesan langsung ke hasil). Order *resulted* atau *cancelled* terkunci.
- **Flag dihitung server, bukan dikirim klien.** Angka terhadap rentangnya: `low`, `high`, `normal` (batas itu sendiri normal; rentang satu sisi boleh). Teks, atau angka tanpa rentang: `abnormal` atau `normal` **hanya bila pelapor menyatakannya**, selain itu **tanpa flag**. Rentang menang atas pernyataan klien. Database menolak angka di luar rentang yang ditandai normal atau tanpa flag.
- **Satu rentang rujukan per parameter** (angka bawah/atas atau teks), disalin ke baris hasil saat dicatat. Tanpa rentang menurut usia atau jenis kelamin.
- **Kode LOINC diketik klinik; tabel LOINC tidak dibundel** (ketentuan lisensi Regenstrief belum ditelaah; ikut OD-22). Bentuk kode divalidasi (`2345-7`; sampai 7 angka sebelum tanda hubung. *Catatan:* panjang itu dari ingatan saya tentang dokumentasi LOINC, belum saya cocokkan dengan sumber resmi).
- **PDF disimpan di database klinik** (`bytea`) supaya ikut isolasi tenant (RLS) dan cadangan, tanpa penyimpanan berkas baru: maks. 5 MB (API **dan** CHECK database), harus diawali `%PDF-`, sampai 10 per order, file yang sama (SHA-256) sekali per order. Unduhan selalu lampiran dengan `nosniff` dan CSP `sandbox`. Tanpa pemindai malware.
- **Hasil dan laporan tidak diubah atau dihapus** (tanpa hak UPDATE/DELETE, pemicu `append_only`). **Laporan tidak bisa ditambah setelah hasil ditandai sudah dibaca** (dokter membaca hasil sebagaimana adanya). "Sudah dibaca" berlaku untuk **semua** hasil, internal maupun eksternal, sekali, dengan siapa dan kapan.
- **Menu:** *Test orders* di bilah atas setelah *Visits*; *Tests & labs* di menu *Clinic*. Bilah atas membungkus ke baris kedua pada 1280 px (sudah begitu sebelumnya; tidak ada yang terpotong).
- **Audit:** semua perubahan; membuka order, daftar order, order sebuah kunjungan, dan mengunduh laporan tercatat sebagai *read* (daftar mencatat jumlah dan filter, **tidak pernah teks pencarian**). **Nilai hasil, teks, alasan, dan isi file tidak masuk jejak audit** (hanya nama file, ukuran, SHA-256), dan pembaca audit tanpa akses klinis (manajer) melihat baris `order.*` tersamar seperti baris klinis lain.
- **Ekspor penuh** (masih `DATA_EXPORT=off`) ikut memuat enam tabel baru; laporan PDF keluar sebagai teks hex, dibaca satu baris per putaran supaya memori terjaga.
- **Tidak dicakup** (tidak diminta): penagihan dari order, peringatan hasil abnormal ke dokter, integrasi otomatis dengan lab, izin terpisah, pengingat hasil yang lama belum dibaca, dan **alur koreksi hasil** (lihat "Belum termasuk").

### Yang dibangun
| Area | Isi |
|---|---|
| **Migrasi** | `0017_orders_and_results.sql`: `diagnostic_test`, `diagnostic_test_analyte`, `partner_lab`, `diagnostic_order`, `diagnostic_result`, `diagnostic_attachment` (semua RLS, FK komposit `(organization_id, id)`, tanpa hak DELETE; hasil dan lampiran juga tanpa UPDATE). Pemicu: urutan status order (hanya transisi sah, siapa dan kapan wajib, "resulted" butuh baris hasil atau laporan, hasil terkunci kecuali tanda sudah dibaca sekali), hasil hanya untuk order terbuka dan parameter pemeriksaannya, lampiran maks. 10 untuk order yang tidak batal dan belum dibaca (baris order dikunci), pesanan hanya untuk kunjungan yang menerima order dengan pasien dan lokasi yang sama. CHECK: rentang, angka di luar rentang harus berflag, PDF `%PDF-` dan ≤ 5 MB. |
| **API** | `clinical/orders/orders.ts` (`OrdersService`: pesan, daftar per kunjungan, daftar kerja, detail, mulai, hasil, batal, tandai dibaca, unggah dan unduh PDF) dan `clinical/orders/diagnostic-catalog.ts` (katalog, parameter, lab rekanan); 17 route baru di registry (`GET/POST/PATCH diagnostic-tests`, `partner-labs`, `/encounters/:id/orders`, `/orders…`); `visibleSiteIds` di `clinical-common.ts`; penjaga `ENCOUNTER_HAS_ORDERS` dan `ENCOUNTER_HAS_RESULTS` di pembatalan kunjungan; skema Drizzle `db/schema-diagnostics.ts`; baris `order.*` tersamar di penampil audit; ekspor penuh membaca tabel berkolom biner satu per satu. |
| **Web** | `pages/orders/index.vue` (daftar kerja: cari, status, kategori, belum dibaca di atas, filter di alamat), `pages/settings/diagnostics.vue` (katalog dan lab rekanan), `components/clinical/OrdersPanel.vue` (panel di kunjungan + dialog *Order tests*), `components/clinical/OrderDetail.vue` (linimasa, hasil dengan flag berikon, isian hasil, PDF, batal dengan alasan, *Mark as read*), `composables/useOrders.ts`, menu, teks i18n (+ pseudo-locale), pesan galat per kode. |
| **Uji** | `test/clinical/orders.spec.ts` (36 uji): fungsi `flagFor` (batas, satu sisi); katalog (LOINC, rentang terbalik, kode ganda, ubah parameter, nonaktif, lab rekanan, NUL); pesan (satu per pemeriksaan, snapshot, tujuan, kunjungan batal, tes dan lab klinik lain, izin); langkah dan hasil (flag menurut rentang, temuan bebas tanpa flag, hasil cacat, order terkunci, jumlah yang benar); sudah dibaca; PDF (tersimpan apa adanya, nama file dibersihkan, bukan PDF/kosong/terlalu besar, duplikat, batas 10, setelah dibaca); audit tanpa isi, penyamaran untuk manajer; daftar kerja; **aturan database lewat SQL mentah** (tak ada UPDATE/DELETE, order terkunci, langkah wajib siapa-kapan, flag, PDF, RLS tanpa tenant). Sapuan harness: 17 route × 5 uji; seed order di harness; satu uji ekspor penuh. |
| **Dokumen** | README (baris keputusan), `Proses-Bisnis-UCMS.md` §7 (alur) dan §15, register fungsi §5.14, BRD OD-22, `CLAUDE.md` (migrasi 0017, jumlah uji). |

### Cek
- API: **1612/1612 uji** (1490 + 122), suite penuh pada kode final; area klinis juga hijau dengan proses `TZ=UTC` dan sesi PostgreSQL `America/Los_Angeles`; typecheck API dan web 0 error TS; tenant-rules bersih; web 211/211; pseudo `--check` terkini. Pada satu putaran suite penuh sebelumnya uji lama *two admins disabling each other at the same moment* (staf platform) gagal sekali (`[200, 401]` bukan `[200, 409]`), lolos 3 kali bila dijalankan sendiri dan lolos pada putaran akhir; balapan waktu uji itu bukan dari perubahan ini.
- **Uji mutasi** (aturan dilemahkan, uji harus gagal, lalu dipulihkan): (1) batas bawah rentang dibuat eksklusif: 2 uji gagal (`flagFor`, flag per batas); (2) penjaga pembatalan kunjungan dengan order dibuang: 1 uji gagal.
- Browser (server dev lokal, klinik demo, `MFA=off`): alur lengkap 1280 px: katalog (rentang terbalik memblokir simpan), pesan dua pemeriksaan ke lab rekanan, panel di kunjungan, mulai, isi hasil, lampirkan PDF (nilai yang diketik bertahan), flag *Low* berikon, unduh, tandai sudah dibaca, batal dengan alasan (alasan 2 huruf ditolak), daftar kerja dengan filter dan alamat; 0 error konsol, tanpa overflow. Pseudo-locale pada 1024 px dan bahasa Inggris pada 390 px (daftar kerja, katalog dan dialognya, panel, dialog pesan, detail): tanpa overflow dan tanpa error; semua teks UI lewat i18n. Dua pemeriksaan terakhir dilakukan sebelum perbaikan review; alur 1280 px diulang sesudahnya. Safari/Firefox belum dicek.

### Review independen
Subagent baru meninjau seluruh berkas yang diubah (tanpa kesimpulan saya; hanya membaca dan menalar, tanpa menjalankan uji): isolasi tenant, lingkup lokasi, mesin status dan penguncian, jalur PDF, audit, dan validasi masukan dinilai sehat. **13 temuan**:
1. **Temuan bebas (mis. kesan radiologi) tersimpan "normal" bila kotak *Abnormal* tidak dicentang** (tinggi, benar): hasil terkunci sehingga salah klinis tak bisa dibetulkan. Kini kotak yang tidak dicentang tidak mengirim apa pun dan baris tanpa flag; uji API dan browser (isi permintaan diperiksa).
2. **Penampil audit tidak menyamarkan baris `order.*`** untuk pembaca tanpa akses klinis (benar): nama pemeriksaan, alasan batal, dan nama file bisa terlihat manajer, dan bacaan klinisi tidak tercatat. Kini disamarkan dan dihitung; uji dengan peran manajer.
3. **Ekspor penuh membaca 2000 baris berisi PDF sekaligus** (benar, belum terjangkau karena `DATA_EXPORT=off`): kini satu baris per putaran bila ada kolom biner; deskripsi tabel dan catatan hex ditambahkan; uji ekspor. *Belum:* tiap PDF sebagai berkas terpisah di dalam ZIP (kini hex di CSV/JSONL, dua kali ukuran).
4. **Hasil yang sudah dicatat tidak bisa dikoreksi atau ditandai salah input** (benar): **tidak diubah, dicatat sebagai batasan** (lihat "Belum termasuk").
5. **CHECK flag meloloskan angka di luar rentang tanpa flag** (NULL, benar secara logika SQL; uji dengan SQL mentah): migrasi 0017 diperbaiki (belum pernah dirilis; basis dev direset dan dimigrasi ulang), pemicu lampiran kini mengunci baris order.
6. **Laporan bisa ditambah setelah hasil ditandai dibaca** (benar): kini ditolak di API dan database.
7. **Panel order bisa menampilkan order kunjungan sebelumnya** (benar): kini dikosongkan dan dijaga urutan jawaban.
8. **Nilai yang diketik hilang saat *Start* atau lampiran** (benar): kini bertahan.
9. **NUL di kolom teks memberi 500** (benar): kini 400 (kode `22021` dipetakan di penjaga galat bersama, jadi berlaku juga untuk fitur klinis lain).
10. **Pesan "batalkan order dulu" tidak bisa dituruti untuk hasil** (benar): kini dua kode, order terbuka dan hasil.
11. **Jawaban *Start*/*Cancel*/hasil memuat hitungan nol** (benar): kini hitungan sebenarnya.
12. **Pola LOINC maks. 5 angka** (tidak terverifikasi oleh peninjau): dilonggarkan ke 7; lihat catatan di atas.
13. **Kecil.** Diperbaiki: pencarian pemeriksaan juga menurut kode; UUID huruf besar diterima. **Dicatat tanpa diubah:** daftar pemeriksaan terpotong di 500; permintaan pesan yang terkirim dua kali membuat dua order (tombol web dijaga, API tanpa kunci idempotensi); PDF dengan sampah sebelum `%PDF-` di awal berkas ditolak; tanpa pemindai malware.
- **Diperiksa pemeriksa dan baik:** RLS dan hak akses, lingkup lokasi di setiap jalur, mesin status dan kunci baris (tanpa deadlock yang terlihat), balapan batal kunjungan lawan order baru, perhitungan flag di batas dan presisi, snapshot, jalur PDF (header, nama file, tipe, ukuran, tidak pernah dirender sebagai halaman), audit tanpa isi, kunci teks i18n.

### Belum termasuk
- **Alur koreksi hasil** (temuan 4): hasil dan laporan terkunci; angka yang salah ketik atau hasil di order yang keliru tidak bisa diperbaiki, hanya diberi catatan di luar sistem. Usulan irisan berikutnya: status *entered in error* yang menggantikan baris tanpa menghapusnya, mirip koreksi kunjungan. Butuh keputusan PO.
- Penagihan dari order; izin terpisah untuk pemesan dan pembaca hasil; peringatan hasil abnormal ke dokter; pengingat hasil lama belum dibaca; integrasi otomatis dengan sistem lab; nilai rujukan menurut usia dan jenis kelamin; tabel LOINC bawaan (tinjauan lisensi); PDF sebagai berkas terpisah di ekspor penuh; kunci idempotensi untuk permintaan pesan; pemindai malware untuk PDF.
- Tidak ada perubahan deployment: migrasi `0017` berjalan di `deploy.sh`, tanpa flag lingkungan baru.

---

## 0z. Fungsi baru: Order & hasil penunjang — register 144 → 152 — 16 Nov

**Permintaan PO (Firman, 16 Nov):** menambahkan fitur *Order & hasil penunjang* ke function list: order lab/radiologi (internal atau lab rekanan), status order, hasil terstruktur dengan nilai rujukan dan flag abnormal (kode LOINC); hasil eksternal: upload PDF yang ditautkan ke order, lalu dokter menandai "sudah dibaca". **Hanya dokumen: tidak ada kode, uji, atau migrasi.** Dokumen status "Status Development UCMS vs BRD v1.3" (artefak claude.ai) sudah memuat tambahan yang sama.

Keputusan yang saya ambil dan bisa diubah:
- **Delapan fungsi `FR-ORD-001…008`** dalam kelompok baru `ORD` (register §5.14): order lab dan radiologi, katalog pemeriksaan berkode LOINC, tujuan order (internal atau lab rekanan), status order, hasil terstruktur dengan nilai rujukan, flag abnormal, upload PDF hasil eksternal, dan penandaan "sudah dibaca" oleh dokter. Pemecahan dan catatannya usulan saya; yang langsung dari permintaan PO ditandai (PO), selebihnya (asumsi).
- **Prioritas P1 dan Fase 3 adalah usulan.** Fase 3 menjadi 52 fungsi (1,7 per hari kerja) dan, bila usulan diterima, fase terpadat. Dicatat sebagai keputusan terbuka **OD-22** di BRD §15.2.
- **BRD v1.3 tidak dinaikkan versi.** Baris "1.3 (pembaruan) 16 Nov" di Revision History, angka 152 di §5 dan §5.1/§5.2, Fase 3 di §12 dan §12.1, catatan di §15.1, dan OD-22. BRD memang hanya menunjuk register (§5), jadi persyaratannya tidak disalin; aturan bisnis dan skenario penerimaan kelompok ini **belum ditulis**. Lingkup §1.3 tidak diubah.
- **Tidak dicakup** (tidak ada dalam permintaan): penagihan dari order, peran dan izin pemesan atau pembaca hasil, peringatan hasil abnormal ke dokter, integrasi otomatis dengan sistem lab.

### Yang diubah
| Dokumen | Isi |
|---|---|
| `Function-List-dan-Rencana-Development-UCMS.md` | Header (total 152, 8 tambahan), §3 (tambahan PO), **§5.14**, §6 (Fase 3: 52), §7 (beban) |
| `BRD-UCMS-v1.3.md` | Revision History, §5 (152), §5.1, §5.2, §12, §12.1, §15.1, **OD-22**, rule 5 di §15 |
| `CLAUDE.md` | §2: 152 fungsi |

### Cek
Hitungan dihitung ulang dari tabel register: 152 baris unik, 13 bagian (13, 13, 18, 9, 11, 18, 17, 7, 4, 20, 3, 11, 8), per fase 27 / 46 / 52 / 2 / 13 dan 12 gugur; ringkasan BRD §5.1 (133 + 11 + 8 = 152).

### Review independen
Subagent baru meninjau diff (hanya dokumen; membaca dan grep, tanpa menjalankan apa pun). Angka cocok di tiga dokumen dan tidak ada "144" yang tertinggal. Temuan, semuanya benar dan diperbaiki:
1. **BRD §15.1 masih menyatakan laboratorium bukan bagian Free Core MVP**: kini "integrasi sistem laboratorium", dengan catatan 16 Nov dan OD-22 (Free Core atau add-on belum diputuskan).
2. **"Paling padat" untuk Fase 2 tidak lagi benar** (Fase 3 menjadi 1,7): kalimat disesuaikan di register dan BRD.
3. **Klaim "FR-ORD-007 menunggu OD-14, sama dengan FR-PAT-010" hanya setengah terdukung**: BRD §9.2 memang merencanakan object storage, tetapi tidak ada dokumen yang menyebut penyimpanan berkas menunggu OD-14, dan di kode maupun VPS development belum ada penyimpanan berkas. Kalimat diganti dengan apa yang tercatat, dan caranya diputuskan di OD-22.
4. **Catatan fungsi memuat rincian yang tidak diminta tanpa tanda**: kini ditandai (PO) atau (asumsi); "dikirim ke lab rekanan" menjadi "dicatat ke" (tanpa integrasi); apakah penandaan "sudah dibaca" juga untuk hasil internal menjadi keputusan PO.
5. **"Lisensi LOINC" dibingkai sebagai pilihan**: kini butir terpisah (ketentuan Regenstrief belum ditelaah, ikut tinjauan legal "lisensi terminologi"), dan "LOINC dibundel atau dimasukkan klinik" masuk OD-22.
- Kecil, diperbaiki: catatan prioritas di §5 ("kecuali §5.14"), kutipan PO sebagai blockquote, catatan per fungsi sebagai daftar, "52 (44 + 8 usulan)" pada sel angka, CLAUDE.md menyebut 12 gugur dan 8 usulan.
- **Diperiksa pemeriksa dan baik:** semua hitungan, kutipan PO apa adanya, tidak ada klaim sudah dibangun atau disetujui, tabel dan penomoran (5.11 memang dilompati), celah penagihan yang disebut benar (kategori layanan `laboratory` dan `imaging` sudah ada di billing).

### Belum termasuk
- Aturan bisnis (BR) dan skenario penerimaan untuk Order & hasil penunjang.
- Keputusan OD-22 (Free Core atau add-on, prioritas, fase, penyimpanan PDF, LOINC dibundel atau tidak).
- Urutan backlog MVP di BRD §12.2 tidak diubah.

---

## 0y. Daftar kunjungan (menu *Visits*) — 16 Nov

**Permintaan PO (Firman, 16 Nov):** "tambahkan satu menu lagi untuk *view kunjungan pasien*, bisa mencari dan kunjungan per pasien atau per periode", dengan fungsi: (1) daftar pasien yang berkunjung, (2) cari data kunjungan, (3) lihat detail kunjungan termasuk status kunjungan. Dibangun di branch yang sama dengan §0x (resep tambahan), jadi satu PR memuat keduanya.

Keputusan yang saya ambil dan bisa diubah:
- **Siapa yang melihat menu:** pemegang `clinical.read` (dokter, perawat, administrator), **bukan** resepsionis, kasir, apoteker, atau manajer. Alasan: riwayat kunjungan memuat keluhan dan diagnosis, dan sampai sekarang resepsionis tidak melihat riwayat kunjungan (tab Visits di halaman pasien juga butuh `clinical.read`). Bila resepsionis atau manajer perlu melihatnya, itu keputusan Anda dan butuh varian tanpa keluhan/diagnosis; kini satu baris izin, tetapi isinya harus dipangkas dulu.
- **Satu kotak pencarian** untuk pasien (nama, MRN, identitas, telepon, tanggal lahir: **pencocokan yang sama dengan pencarian pasien**, kini dipakai bersama lewat `patientMatch`), dokter, keluhan, dan diagnosis. `%` dan `_` yang diketik adalah huruf biasa. Pencarian pasien yang lama ikut diperbaiki: `%` tidak lagi mencocokkan semua pasien dan teks berbentuk tanggal yang bukan tanggal nyata (mis. `2026-02-30`) tidak lagi membuat galat 500.
- **Periode:** Today, 7 hari (bawaan menu), 30 hari, bulan ini, semua, atau tanggal sendiri. **Hari dihitung menurut zona waktu lokasi kunjungan** (`app.site_timezone`), bukan zona server; "hari ini" pada pilihan cepat memakai jam lokasi bawaan. Dari halaman pasien (tautan *All visits of this patient*): semua kunjungan pasien itu.
- **Status:** enam status kunjungan yang ada sebagai pilihan ganda. **Per pasien:** filter dengan kapsul yang bisa dihapus.
- **Daftar** urut terbaru dulu, per halaman 10/25/50/100, ringkasan "Visits: N · Patients: M". Filter tersimpan di alamat halaman (tombol kembali dan tautan bagi berfungsi; menu *Visits* yang diklik lagi menyetel ulang filter; alamat yang salah kembali ke bawaan, halaman melampaui akhir ditampilkan sebagai halaman terakhir).
- **Detail (dialog)** memuat status dan **linimasa** (antrean masuk dan dipanggil, mulai konsultasi, tanda tangan, koreksi, adendum, ditutup/batal dengan alasannya), diagnosis, resep dengan status penyerahan obat (*To dispense*, sebagian, selesai), dan invoice dengan status bayar (hanya bila pengguna juga memegang `billing.invoice.read`). **Tanpa** catatan SOAP, tanda vital, alergi, teks adendum, baris resep; tombol *Open consultation record* membuka layar konsultasi. Keluhan utama dan diagnosis ikut tampil (juga tanggal lahir dan jenis kelamin pasien).
- **Hanya lokasi tempat pengguna bekerja** (akun semua-lokasi melihat semuanya); visit di lokasi lain: 404.
- **Menu:** *Visits* di bilah atas, setelah *Consultations*. Bilah atas dokter kini lebih sering turun ke baris kedua pada 1280 px (perilaku yang memang ada: tidak ada yang terpotong).
- **Audit:** membuka daftar dan detail tercatat (*read*). Daftar mencatat jumlah dan filter yang dipakai, **tidak pernah teks pencarian**; daftar satu pasien dicatat atas nama pasien itu (seperti tab Visits).
- **Tanpa migrasi.** Rencana awal menambah indeks; review menunjukkan indeks `encounter_started_idx (organization_id, site_id, started_at)` sudah ada (0012). Kueri memakai daftar lokasi eksplisit dan rentang kasar `started_at` di samping uji hari yang tepat. **Kinerja pada data besar belum diukur** (tanpa EXPLAIN); pencarian teks (kemiripan nama, diagnosis) tidak memakai indeks.

### Yang dibangun
| Area | Isi |
|---|---|
| **API** | `clinical/visits/visits.ts`: `GET /v1/visits` (`q`, `patientId`, `siteId`, `period` atau `from`/`to`, `status`, `page`, `pageSize`; jawaban memuat `total`, jumlah pasien berbeda, rentang hari yang dipakai, nama pasien bila difilter) dan `GET /v1/visits/:id` (`clinical.read`; invoice bila `billing.invoice.read`); `patients.service.ts`: `patientMatch` bersama, `%`/`_` literal, tanggal nyata saja; registry (+2 route) |
| **Web** | `pages/visits/index.vue` (pencarian, periode, status, pasien, tabel, penomoran halaman, filter di alamat), `components/clinical/VisitDetail.vue` (dialog), menu di `layouts/default.vue`, tautan di `pages/patients/[id].vue`, teks i18n (+ pseudo-locale) |
| **Uji** | `test/clinical/visits.spec.ts` (11 uji): daftar, hitungan, urutan; pencarian (nama, MRN, dokter, keluhan, diagnosis, karakter literal); per pasien (pasien tak dikenal atau milik klinik lain: 404); status; **periode menurut hari lokasi dengan zona `Pacific/Kiritimati`** (batas tengah malam, pilihan cepat, tanggal mengalahkan pilihan cepat, tanggal mustahil); halaman; izin per peran; **hanya lokasi pengguna**; audit tanpa teks pencarian; detail (linimasa, resep tambahan, invoice hanya untuk yang berhak, kunjungan batal dengan alasan, tanpa teks rekam medis); masukan aneh; sapuan registry (+10 uji untuk 2 route baru) |
| **Dokumen** | README (baris keputusan), `Proses-Bisnis-UCMS.md` §7 (alur dan aturan), `CLAUDE.md` (jumlah uji) |

### Cek
- API: **1490/1490 uji** (1469 + 11 uji baru + 10 uji sapuan route baru), suite penuh pada kode final; uji klinis juga hijau dengan proses `TZ=UTC` dan sesi PostgreSQL `America/Los_Angeles`; typecheck API dan web 0 error TS; tenant-rules bersih; pseudo `--check` bersih. Web: 207/207 uji.
- **Uji mutasi** (tiap aturan dilemahkan, uji yang relevan harus gagal, lalu dipulihkan): (1) batas lokasi dibuang, (2) invoice tampil tanpa `billing.invoice.read`, (3) uji hari menurut lokasi dibuang (hanya rentang kasar), (4) `%`/`_` jadi wildcard lagi, (5) audit tidak atas nama pasien, (6) batas tanggal bawah dibuang: **keenamnya tertangkap**.
- Browser (server dev lokal, klinik demo): daftar, pencarian MRN, periode, status, detail dengan linimasa, tombol ke rekam konsultasi, tautan dari halaman pasien; detail dengan invoice, resep (diserahkan sebagian, tambahan, batal) dan koreksi diperiksa lewat respons yang disimulasikan; tombol hapus di kotak cari, klik menu saat filter aktif, halaman melampaui akhir, alamat sampah, tanggal terbalik. 1280 px, **1024 px dalam pseudo-locale**, dan 390 px: tanpa overflow horizontal, 0 error konsol.

### Review independen
Subagent baru meninjau diff (tanpa kesimpulan saya; membaca kode dan menjalankan pemeriksaan statis, tidak menjalankan uji): tanpa kebocoran lintas klinik atau lintas lokasi, tanpa data tagihan untuk yang tak berhak, tanpa isi rekam medis; `patientMatch` identik dengan ekspresi lama. 2 cacat nyata dan beberapa temuan kecil, semuanya dicek terhadap kode:
1. **Tombol hapus (×) di kotak cari melempar galat** (benar): Vuetify mengisi `null`; kini aman. Galat yang sama ada di halaman pasien (`q.value.trim()`); **tidak diubah di sini**.
2. **Filter periode memindai seluruh riwayat dan indeks tidak terpakai** (benar): indeks yang saya tambahkan ternyata kembar dengan 0012 dan dihapus; kini daftar lokasi eksplisit dan rentang kasar `started_at` (tak ada zona lebih dari satu hari dari UTC) di samping uji hari yang tepat. Belum diukur.
3. **Audit tidak menyebut pasien yang dilihat** (benar): daftar satu pasien dicatat atas nama pasien itu.
4. **`%`/`_` jadi wildcard di bagian pasien dan teks berbentuk tanggal yang mustahil menghasilkan 500** (benar, juga di pencarian pasien lama): diperbaiki bersama, uji untuk kedua pencarian.
5. **Masukan lolos validasi tetapi ditolak PostgreSQL** (benar): tahun 0000, karakter NUL, status ganda; kini 400 atau diterima.
6. **Filter dan alamat bisa menyimpang** (benar): menu yang diklik saat filter aktif, halaman melampaui akhir, "Dates" kosong; kini filter mengikuti alamat dan sebaliknya.
7. **Galat umum untuk setiap kegagalan** (benar): kini lewat pemeta galat klinis; tanggal terbalik punya pesan sendiri.
8. **Satu permintaan tambahan saat filter diganti di halaman ≥ 2** (mungkin): penyetelan halaman dibuat sinkron.
- Kecil, diperbaiki: uji dengan pengguna per lokasi; respons terlambat mengisi dialog yang sudah ditutup; status "To dispense" tidak tampil; tombol mata tanpa nama pasien; "1 visits"; kapsul periode di layar sempit.
- Kecil, dicatat tanpa diubah: `total` dan baris diambil dalam dua pernyataan (bisa beda satu pada penulisan serentak); label zona waktu daftar memakai zona klinik sedangkan filter memakai zona tiap lokasi (beda hanya bila lokasi menimpa zona klinik); `today` pada pilihan cepat memakai lokasi bawaan; jenis kelamin dan tanggal lahir terlihat bagi peran khusus tanpa `patients.read`.
- **Diperiksa pemeriksa dan baik:** isolasi tenant dan lokasi, tanda kurung kondisi pencarian, hitungan dan urutan stabil, kolom tak terkualifikasi Drizzle tidak terjadi, jumlah kueri (~6 per daftar, ~12 per detail, tanpa N+1).

### Belum termasuk
- Varian tanpa keluhan/diagnosis untuk resepsionis atau manajer (keputusan Anda).
- Ekspor daftar (CSV/cetak) dan filter per dokter.
- Pengukuran kinerja pada data besar.
- Safari/Firefox belum dicek.

---

## 0x. Resep tambahan setelah tanda tangan + daftar kunjungan bertanda tangan — 16 Nov

**Permintaan PO (Firman, 16 Nov):** "setelah dokter selesai consultation dan bagaimana jika dokter mau rubah lihat lagi isi dari consultation dan ada obat yg terlewat untuk di resepkan", lalu, dengan tangkapan layar menu Consultations yang kosong: "jika dilihat di menu consultation masih kosong dan bangun *resep tambahan setelah tanda tangan*". **Koreksi atas jawaban saya sebelumnya:** saya mengatakan kunjungan yang sudah ditandatangani bisa dibuka dari menu Consultations. Itu tidak benar: menu itu hanya memuat kunjungan yang **masih terbuka**, jadi dokter tidak menemukannya di sana (jalan yang benar waktu itu: tab Visits di halaman pasien). Dua hal dibangun: (1) **resep tambahan** pada kunjungan yang sudah ditandatangani; (2) menu Consultations dapat menampilkan **kunjungan yang ditandatangani 7 hari terakhir**.

Keputusan PO: bangun "resep tambahan setelah tanda tangan" (bukan membuat kunjungan baru, dan bukan membuka kembali rekam medis yang sudah terkunci).

Keputusan yang saya ambil dan bisa diubah:
- **Resep tambahan = resep biasa yang bertanda `supplementary` dan beralasan, bukan perubahan rekam medis.** Rekam medis bertanda tangan tetap terkunci (versi, nomor versi, ringkasan kunjungan tidak berubah). Resep tambahan hidup sendiri di bawah kunjungan, dan **adendum otomatis** pada kunjungan menyebut nomor resep, alasan, dan obatnya. Alasan **10 sampai 500 karakter** (dihitung per karakter, sama dengan batasan database).
- **Siapa:** `prescriptions.create` (rute) **dan** `clinical.amend` (layanan; dicek lagi saat tanda tangan, karena adendum ditulis ke rekam bertanda tangan). Dokter lain boleh menulis resep tambahan sendiri di kunjungan yang sama; draf tetap milik penulisnya (BR-008). Perawat, resepsionis, kasir, apoteker: ditolak. Administrator memegang semua izin (PO 15 Nov), jadi boleh.
- **Status kunjungan yang menerima:** *finalized* dan *amended*. Kunjungan *closed*, terbuka, atau batal: tidak. **Tombol Close ditolak selama ada draf resep** (`ENCOUNTER_HAS_DRAFT_PRESCRIPTIONS`): draf pada kunjungan yang sudah ditutup tidak akan pernah bisa ditandatangani (temuan review 1).
- **Tanpa batas waktu setelah tanda tangan.** Kunjungan baru mencapai *closed* lewat tombol manual, jadi sebagian besar tetap *finalized*, dan resep tambahan bisa ditulis di kunjungan lama milik dokter lain; pengendalinya hanya alasan, adendum, dan jejak audit. **Ini keputusan kebijakan untuk Anda** (mis. batas 24 jam, atau hanya dokter penanggung jawab kunjungan).
- **Versi bertanda tangan tidak memuat resep tambahan** (`assemble(..., snapshot)`): koreksi tidak membekukan draf ke versi yang abadi, dan versi 1 dan 2 tetap sebanding (temuan review 2). Daftar langsung pada kunjungan memuatnya; ringkasan kunjungan memuat adendumnya.
- **Teks adendum otomatis berbahasa Inggris** dan disimpan sebagai isi rekam ("Supplementary prescription RX-… added after sign-off. Reason: …. Medications: …."; dipotong bila melebihi 4000 karakter). Pengguna dengan `clinical.amend`/`clinical.write` bisa menulis adendum biasa yang mirip; hanya `prescription_id` yang membedakan adendum otomatis.
- **Penagihan:** *as dispensed* (bawaan): obat yang diserahkan masuk draf invoice kunjungan, atau tagihan lanjutan bila invoice sudah final; `pendingDispense` kasir naik. *As prescribed*: draf invoice mengambilnya saat **Regenerate**; invoice yang **sudah final tidak dibuka kembali** (void lalu terbitkan ulang). Teks di dialog menyebut ini. Tidak ada peringatan otomatis di layar kasir.
- **Consultations:** pilihan *Open* (bawaan, tidak berubah) / *Signed, last 7 days* (*finalized*, *amended*, *closed*; terbaru dulu; maks. 200; "Only mine" tetap berlaku). Kunjungan yang lebih lama: tab Visits pasien. Daftar *Open* tetap tanpa batas.
- **Alergi dan lisensi:** sama dengan resep biasa (tinjau alergi wajib; alasan bila cocok atau alergi belum pernah ditanya; penegakan lisensi menurut pengaturan).

### Yang dibangun
| Area | Isi |
|---|---|
| **Migrasi** | `0016_supplementary_prescription.sql` (hanya *expand*): `prescription.supplementary` (default `false`) dan `supplementary_reason` dengan CHECK (alasan wajib 10–500 karakter bila bertanda, kosong bila tidak); `encounter_addendum.prescription_id` (FK komposit ke resep, **satu adendum per resep**); fungsi pemicu `prescription_guard` dan `encounter_addendum_guard` diganti: resep tambahan lahir dan ditandatangani **hanya** pada kunjungan *finalized/amended*, resep biasa tetap hanya pada kunjungan terbuka, bendera dan alasan tak bisa diubah, **tanda tangan ditolak database tanpa adendum yang menyebutnya**, adendum hanya boleh menyebut draf resep tambahan dari kunjungan yang sama. Image lama tetap jalan di skema baru. |
| **API** | `POST /v1/encounters/:id/supplementary-prescriptions` (`prescriptions.create` + `clinical.amend`); baris, tinjau alergi, tanda tangan, batal memakai rute resep yang ada (tanda tangan menulis adendum dalam transaksi yang sama; `bumpIfOpen`: kunjungan bertanda tangan tidak disentuh); tampilan kunjungan memuat `supplementary`/`supplementaryReason`; `GET /v1/encounters?status=open\|signed`; `close` menolak bila ada draf; versi bertanda tangan tanpa resep tambahan |
| **Web** | `PrescriptionPanel.vue`: tombol *Add prescription after sign-off*, dialog alasan (min. 10), chip *After sign-off* dan alasannya, penyuntingan draf pada kunjungan bertanda tangan; `pages/encounters/[id].vue`; `pages/encounters/index.vue`: pilihan *Open / Signed*; teks i18n (+ pseudo-locale) |
| **Uji** | `test/clinical/supplementary-prescription.spec.ts` (11 uji): alur penuh (tulis, ubah, tolak alergi tanpa adendum tersisa, tanda tangan, adendum, versi/row version/ringkasan tidak berubah, audit, batal); alasan dan status kunjungan; Close ditolak selama ada draf; koreksi tidak membekukan draf; izin dicek lagi saat tanda tangan dan tanda tangan ganda serentak menulis satu adendum; siapa boleh; **aturan database** (CHECK, status kunjungan, bendera tak berubah, tanda tangan tanpa adendum, adendum salah sasaran, satu adendum per resep, kunci setelah tanda tangan, tak bisa dihapus); farmasi, `pendingDispense`, baris di draf invoice; *as prescribed* (regenerate mengambilnya, invoice final tidak); daftar *Signed*; teks adendum; sapuan registry (+5 uji untuk 1 route baru) |
| **Dokumen** | README (baris keputusan), `Proses-Bisnis-UCMS.md` §7 dan §8, `CLAUDE.md` (migrasi 0001…0016, jumlah uji) |

### Cek
- API: **1469/1469 uji** (1453 + 11 uji baru + 5 uji sapuan route baru), suite penuh pada kode final; klinis, billing, farmasi (157 uji) juga hijau dengan proses `TZ=UTC` dan sesi PostgreSQL `America/Los_Angeles`; typecheck API dan web 0 error TS; tenant-rules bersih; pseudo `--check` bersih. Web: 205/205 uji.
- **Uji mutasi** (tiap aturan dilemahkan, uji yang relevan harus gagal, lalu dipulihkan): (1) database tidak lagi mewajibkan adendum, (2) layanan tidak meminta `clinical.amend` saat membuat, (3) tanda tangan tidak mengecek ulang `clinical.amend`, (4) versi hasil koreksi memuat resep tambahan, (5) `close` mengabaikan draf, (6) guard database membolehkan resep biasa pada kunjungan bertanda tangan: **keenamnya tertangkap**.
- Browser (server dev lokal, klinik demo; dokter menandatangani kunjungan lewat API, lalu lewat layar): Consultations → *Signed, last 7 days* → buka kunjungan → *Add prescription after sign-off* → tombol konfirmasi nonaktif tanpa alasan → draf → baris → dialog alergi dengan alasan → resep **Signed** + chip *After sign-off* + alasannya → adendum muncul di *Signed record*; API: status tetap *finalized*, 1 versi, 1 adendum. 1280 px dan **1024 px dalam pseudo-locale**: tanpa overflow horizontal, 0 error konsol. (Pergantian bahasa tidak bertahan setelah muat ulang halaman penuh: `detectBrowserLanguage: false`, perilaku lama.)

### Review independen
Subagent baru meninjau diff (tanpa kesimpulan saya; membaca kode dan menjalankan pemeriksaan statis, tidak menjalankan uji): tanpa celah lintas-tenant, tanpa jalan mengubah rekam bertanda tangan; perbandingan baris-demi-baris 0006 dengan 0016: tak ada proteksi lama yang hilang. 2 cacat nyata, beberapa temuan kecil. Semua dicek terhadap kode:
1. **`close` meninggalkan draf yang tak bisa ditandatangani lagi** (benar): kini ditolak selama ada draf (`ENCOUNTER_HAS_DRAFT_PRESCRIPTIONS`), uji ditulis ulang.
2. **Koreksi membekukan draf resep tambahan ke versi 2 yang abadi** (benar): versi bertanda tangan kini tidak memuat resep tambahan; uji baru.
3. **`clinical.amend` hanya dicek saat membuat** (benar sebagian): kini dicek lagi saat tanda tangan. Mengubah peran mengakhiri sesi pemegangnya, sehingga skenario "izin dicabut saat sesi masih hidup" lewat API sebenarnya menghasilkan 401; setelah masuk lagi: 403. Uji mencakup keduanya.
4. **Teks dialog keliru untuk mode *as prescribed*** (benar): teks diperbaiki; keterbatasan dicatat di atas dan di README.
5. **Tanpa batas waktu** (keputusan, bukan cacat): dicatat sebagai keputusan untuk Anda.
6. **Batas 200 ikut membatasi daftar *Open*** (benar, regresi kecil): batas hanya untuk daftar *Signed*.
- Kecil, diperbaiki: kode galat `ENCOUNTER_OPEN`, `ENCOUNTER_HAS_DRAFT_PRESCRIPTIONS`, `FORBIDDEN` kini punya teks i18n; panjang alasan dihitung per karakter (lima emoji tak lolos); label baris di daftar mengikuti baris, bukan pilihan.
- Kecil, dicatat tanpa diubah: tak ada indeks khusus untuk daftar *Signed* (cukup untuk sekarang); `prescription_item_guard` tidak melihat status kunjungan (hanya terjangkau lewat SQL mentah, dan tak menyentuh yang sudah ditandatangani); adendum yang menyebut draf tidak dipaksa diikuti tanda tangan di tingkat SQL mentah (API menulis keduanya dalam satu transaksi); uji *race* `close` dengan tanda tangan tidak ada (keduanya mengunci baris kunjungan yang sama).
- **Diperiksa pemeriksa dan baik:** tak ada query mentah, semua lewat `withTenant`; urutan kunci kunjungan → resep → pasien → adendum sama dengan alur biasa dan tidak berputar dengan billing atau penyerahan obat; image sebelumnya tetap bisa membaca dan membatalkan resep tambahan; ekspor penuh menemukan kolom dari katalog.

### Ditemukan di luar lingkup (tidak diubah di sini)
`PATCH /v1/roles/:id` dengan **hanya** `permissions` menghasilkan 500 untuk peran non-administrator (Drizzle: "No values to set"); layar Roles tampaknya selalu mengirim peran utuh. Saran tugas terpisah sudah dibuat.

### Belum termasuk
- Batas waktu atau pembatasan penulis resep tambahan (menunggu keputusan Anda).
- Peringatan di layar kasir untuk invoice final pada mode *as prescribed*.
- Penanda di tampilan adendum yang menyebut resepnya (kini hanya teks adendum).
- Safari/Firefox belum dicek.

---

## 0w. Administrator memegang semua izin semua peran — 15 Nov

**Permintaan PO (Firman, 15 Nov):** "rubah agar administrator bisa melakukan semua nya, semua fungsi di masing masing role administrator bisa lakukan". Ini **membalik** aturan awal (BRD §3.1, matriks RBAC): administrator menyiapkan klinik dan sengaja tidak memegang izin klinis, farmasi, atau kasir. Matriks RBAC di BRD v1.3 (Project "CLINIC") perlu Anda selaraskan; di repo, aturannya sekarang tercatat di sini, di README, dan di `Proses-Bisnis-UCMS.md`.

Keputusan yang saya ambil dan bisa diubah:
- **Templat = seluruh katalog, bukan daftar tulisan tangan.** `clinic_admin` di `permissions.ts` adalah `[...PERMISSIONS]` (47 izin): izin yang ditambahkan ke katalog kelak sampai ke administrator klinik baru dengan sendirinya. **Klinik yang sudah ada** mendapat izin yang kurang dari migrasi `0015_clinic_admin_all_permissions.sql` (aditif, idempoten, tidak mencabut apa pun, memakai cara 0004: FORCE RLS diangkat selama transaksi itu lalu dipulihkan). Izin baru berikutnya butuh migrasinya sendiri; aturan itu kini aturan 12 di `CLAUDE.md`, dan uji menjaga templatnya.
- **Yang tidak berubah:** MFA tetap wajib; batas sesi tetap 20 menit idle / 10 jam (dokter 60 menit / 14 jam: bila admin banyak bekerja sebagai klinisi, longgarkan di Roles); peran tetap bisa diedit (wajib mempertahankan `users.manage` dan `roles.manage`). Aturan anti-eskalasi saat memberi peran tetap membandingkan izin **administratif** saja; kini ia hanya menggigit untuk peran yang dibuat klinik sendiri.
- **Pembacaan nilai klinis lewat penampil audit kini tercatat (temuan review 2).** Dulu administrator hanya melihat nilai klinis disamarkan; kini ia memegang `clinical.read` dan nilainya terbuka, jadi `AuditService.search` mencatat `audit.clinical_viewed` (kategori *read*; jumlah baris dan filter, tanpa isinya) bila halaman yang dikirim memuat baris klinis dan pembacanya memegang `clinical.read`; ekspor CSV mencatat `clinicalRows` di `audit.exported`. Pembaca tanpa akses klinis (manajer) tetap menerima nilai disamarkan dan tidak menghasilkan catatan.
- **Home:** siapa pun yang melihat angka klinik (administrator, manajer) kini melihat antrean **klinik** pada ubin "Waiting", bukan "Waiting for me".

Dampak yang perlu Anda ketahui:
- **Administrator masuk daftar praktisi** (pilihan dokter di antrean dan janji temu), karena ia bisa menandatangani rekam medis (`clinical.finalize`). Tanpa lisensi sampai didaftarkan di Practitioners; bila penegakan lisensi praktisi diaktifkan (warn / block), administrator tanpa lisensi tidak bisa menandatangani.
- **Isi klinis tidak lagi disamarkan di audit untuk administrator** (ia memegang `clinical.read`); membaca isi klinis, termasuk lewat penampil audit, tercatat (kategori *read*). Pembaca tanpa akses klinis (mis. manajer) tetap melihat nilai disamarkan.
- **Refund:** bila administrator tidak menyebut kasir, uang keluar dari laci kasirnya sendiri (ia memegang `billing.closing`).
- **Pemisahan tugas lewat izin hilang untuk administrator, dan itu nyata:** satu akun kini bisa menerima pembayaran, menyetujui refund-nya, mengeluarkannya dari laci kasirnya sendiri dan menutup laci itu (tak ada batasan database antara pemberi izin dan pembayar); memulai akses darurat dan menjadi salah satu yang diberi tahu tentangnya, lalu menutup atau meninjaunya (di klinik dengan satu administrator tak ada orang lain yang meninjau); mengubah pengaturan kepatuhan (`config.manage`: penegakan lisensi, jendela koreksi), menandatangani, mengoreksi, dan membaca audit. Kontrol yang berbasis data tetap berlaku (rekam medis yang ditandatangani terkunci oleh database, ledger append-only, audit), tetapi **tanpa MFA** (`MFA=off` di server development) satu password kini mencapai semua itu; `MFA=on` jauh lebih penting sebelum klinik sungguhan (ditambahkan ke daftar CLAUDE.md).
- **Administrator juga bisa dipesan:** ia bisa membuat sesi jadwal untuk dirinya sendiri, sehingga muncul sebagai dokter yang bisa dipesan; pasien yang ditugaskan ke dia hanya terhitung di angka "Waiting for me"-nya. Tak ada cara menyembunyikannya selain mencabut `clinical.finalize` dari perannya.
- **Sesi 20 menit idle** (dokter 60 menit): administrator yang bekerja di ruang periksa akan sering diminta masuk lagi; longgarkan di Roles bila perlu (sesi memakai batas terkecil dari semua perannya).
- **Penyaringan untuk tidak benar-benar "semua fungsi":** `clinical.write` menang atas `clinical.write_authorized_sections`, sehingga administrator selalu memulai kunjungan sebagai praktisi dan tidak bisa membuka draf gaya perawat untuk dokter yang ditunjuk.
- **Kaitan dengan reset password oleh admin (§0v, PR #17, sudah di `main`):** risiko yang saya tandai di sana (administrator bisa menjadi user yang direset) tidak lagi menjadi beda hak untuk administrator, karena ia sudah memegang semua izin. Yang tersisa hanya pengelola user terdelegasi. Pemeriksaan eskalasi pada reset kini bisa diperketat ke **semua** izin (bukan hanya administratif) tanpa mematikan fiturnya untuk administrator; belum saya lakukan (slice kecil bila Anda mau).

### Yang dibangun
| Area | Isi |
|---|---|
| **Izin** | `apps/api/src/authz/permissions.ts`: templat `clinic_admin` = seluruh katalog; komentar `PRIVILEGED_PERMISSIONS` diperbarui |
| **Migrasi** | `0015_clinic_admin_all_permissions.sql`: tiap peran sistem `clinic_admin` di tiap klinik mendapat izin katalog yang belum dimilikinya; kedua tabel dikunci sekaligus dengan urutan yang sama dengan aplikasi (`role_permission`, lalu `role`) dan `lock_timeout` 15 detik; deskripsi lama peran yang tak pernah diubah klinik diganti dengan yang baru. **Tidak tercatat di audit klinik** (kebijakan RLS `audit_event` hanya `TO ucms_app`, jadi migrasi lintas klinik tak bisa menulisnya); jejaknya: berkas ini, `schema_migrations`, dan §0w |
| **Audit** | `audit.service.ts` / `audit-search.ts`: `audit.clinical_viewed` bila pembaca berizin klinis menerima baris klinis; `clinicalRows` pada `audit.exported`; komentar redaksi diperbarui |
| **Web** | `pages/index.vue`: ubin "Waiting" memakai antrean klinik bagi yang melihat angka klinik |
| **Uji** | `test/authz/admin-all-permissions.spec.ts` (8 uji: templat memuat seluruh katalog dan semua izin peran lain; **setiap izin katalog dicakup migrasi untuk klinik yang ada (izin baru tanpa migrasi membuat uji ini gagal)**; migrasi hanya menyebut izin katalog dan memuat deskripsi templat; sesi administrator klinik baru memegang 47 izin dan MFA tetap wajib; **tidak ada route yang menolak administrator** (izin, gerbang `PASSWORD_CHANGE_REQUIRED` / `MFA_ENROLLMENT_REQUIRED` / `LEGAL_ACCEPTANCE_REQUIRED`, atau URL pembangun yang salah; sapuan > 150 route); administrator mengerjakan pekerjaan peran lain **dengan menulis**: mendaftar, antre, ambil alih kunjungan, menulis dan **menandatanganinya**, **menyerahkan obat**, **menerima pembayaran dan me-refund dari laci sendiri**, laporan, dashboard dengan semua bagian, akses darurat; pembacaan audit klinis tercatat tanpa isinya; migrasi memulihkan **dua** klinik "lama" (semua izin di luar templat lama dicabut), tak mengurangi peran lain, FORCE RLS pulih, dijalankan dua kali sama hasilnya, deskripsi tulisan klinik sendiri tidak ditimpa). `test/support/legacy-admin.ts` menyimpan izin templat lama; `cross-tenant.spec.ts` memakainya agar sesi kasir, apoteker, dan praktisi tetap tersapu. **Enam uji lama diubah** karena menulis aturan lama atau terpengaruh olehnya, dan kini menjaga hal yang sama dengan pelaku yang tepat: refund (pemberi izin tanpa laci kasir lewat peran khusus), penyamaran audit (pembaca = manajer; administrator melihat nilainya), siapa yang bisa menandatangani, daftar praktisi, bagian dashboard, dan jalan kaki paginasi audit (dibatasi ke kategori `change`, karena halaman yang dibaca administrator kini menambah catatan baca miliknya sendiri) |
| **Dokumen** | README (baris keputusan; baris ekspor; lisensi: *warn* menandatangani dengan peringatan, hanya *block* butuh entri Practitioners), `Proses-Bisnis-UCMS.md` (baris peran, akses darurat), `CLAUDE.md` (aturan 12, nomor migrasi, `MFA=off` di daftar sebelum rilis) |

### Cek
- API: **1453/1453 uji** (1445 di `main` setelah PR #17 + 8), suite penuh dijalankan pada hasil penggabungan dengan `main`; billing, clinical, reports, dan authz juga lulus dengan proses UTC dan sesi PostgreSQL `America/Los_Angeles`; typecheck 0 error; `pnpm check:tenant-rules` bersih.
- **Uji mutasi:** (1) dengan daftar izin administrator yang lama dikembalikan, uji templat, sesi, sapuan route, dan pekerjaan peran gagal; (2) dengan satu izin ditambahkan ke katalog tanpa migrasi, uji "dicakup migrasi" gagal; (3) dengan pencatatan baca audit dimatikan, uji audit gagal; (4) dengan pembaruan deskripsi dirusak, uji migrasi gagal.
- Web: 205/205 uji, typecheck 0 error TS, pseudo-locale `--check`.
- Browser (server dev lokal, data seed; migrasi dijalankan pada database dev: kedua klinik demo 47 izin, FORCE RLS pulih, deskripsi baru): sebagai administrator klinik, menu memuat Consultations dan Pharmacy; layar pasien memuat semua tab dan tombol "Start consultation"; Pharmacy tidak lagi menolak; Home pada 1280 px dan 1024 px dan di pseudo-locale 1280 px tanpa overflow horizontal dan tanpa error konsol. **Pada 1280 px bar atas administrator membungkus ke dua baris** (9 pil + 2 menu), perilaku yang memang dirancang (tidak ada yang terpotong); tidak diubah.

### Review independen
Subagent baru meninjau diff (tanpa kesimpulan saya; membaca kode dan menjalankan pemeriksaan statis, tidak menjalankan uji API): tanpa masalah kritis; 2 cacat nyata, beberapa peringatan, nit. Semua diperiksa ulang terhadap kode:
1. **Tak ada yang memaksa "izin baru butuh migrasi"** (benar): uji "dicakup migrasi" kini gagal bila ada izin katalog yang tak disebut migrasi mana pun yang memberi ke `clinic_admin` (terbukti dengan uji mutasi). **Balapan yang disebut** (klinik yang dibuat oleh image API lama setelah 0015 selesai tetapi sebelum kontainer diganti tak ikut terisi) nyata untuk multi-tenant, tidak untuk VPS satu klinik; dicatat sebagai batasan.
2. **Membaca nilai klinis lewat penampil audit tak tercatat** (benar): kini tercatat (`audit.clinical_viewed`); komentar uji yang salah dibetulkan.
3. **Migrasi tidak tercatat di audit klinik dan bisa memberi ulang izin yang sengaja dicabut klinik** (benar, tidak bisa sepenuhnya diperbaiki): kebijakan RLS `audit_event` hanya `TO ucms_app`, jadi migrasi lintas klinik tak bisa menulisnya; izin yang pernah dicabut klinik memang kembali (keputusan PO: administrator memegang semua). Jejaknya ada di berkas migrasi, `schema_migrations`, dan §0w; dinyatakan di komentar migrasi.
4. **Pemisahan tugas runtuh jadi satu orang, dan uji disesuaikan alih-alih menjaga** (benar): dilaporkan sebagai akibat (lihat di atas), bukan hanya keputusan; uji refund kini menjaga aturan "kasir yang dituju" untuk pemberi izin tanpa laci.
5. **Administrator menjadi dokter yang bisa dipilih dan dipesan** (benar): dicatat; tidak ada cara menyembunyikan selain mencabut `clinical.finalize`.
6. **Menandatangani tanpa lisensi secara bawaan; README salah soal *warn*** (benar): dokumentasi dibetulkan (*off* tanpa entri; *warn* menandatangani dengan peringatan; hanya *block* butuh entri dan lisensi).
7. **Uji sebagian hampa atau berlebihan** (benar): kini ada penulisan nyata (tanda tangan kunjungan, penyerahan obat, pembayaran dan refund dari laci sendiri), sapuan route dengan jumlah minimum dan gerbang lain selain `FORBIDDEN`, pencabutan semua izin di luar templat lama pada **dua** klinik, pemeriksaan peran lain tak berkurang, `callerFor` memakai izin templat lama sehingga sesi kasir/apoteker/praktisi tetap tersapu, dan penutupan akses darurat sisa sapuan sebelum memulai yang baru.
8. **Sesi 20 menit untuk pekerjaan ruang periksa** (benar): dicatat sebagai akibat; tidak diubah.
9. **`MFA=off` di server development** (benar): ditambahkan ke daftar CLAUDE.md "sebelum rilis publik".
10. **Dokumen basi** (benar): README ekspor, Proses-Bisnis akses darurat, nomor migrasi di CLAUDE.md, komentar `permissions.ts` dan redaksi audit diperbarui; deskripsi peran di klinik lama diganti oleh migrasi bila tak pernah diubah klinik. BRD tetap perlu Anda selaraskan.
11. **Penguncian migrasi** (benar): `LOCK TABLE role_permission, role` sekali dengan urutan yang sama dengan aplikasi, plus `lock_timeout` 15 detik.
12. **Home untuk administrator** (benar sebagian): lima bagian dan kartu keuangan; "Waiting" kini antrean klinik; pemeriksaan browser pada 1280/1024 px dan pseudo-locale dilakukan (bar membungkus pada 1280 px); logika `stackTiles` tak punya uji (repo belum punya uji komponen). Beban dashboard: administrator menjalankan kelima bagian dalam satu transaksi tiap 60 detik; tidak diubah.
13. **"Semua fungsi" tidak literal untuk draf triase perawat** (benar): `clinical.write` menang; dicatat di atas.
- **Diperiksa pemeriksa dan baik:** daftar 47 izin pada migrasi identik dengan katalog; migrasi satu transaksi, idempoten, filter `is_system` + `key` cukup, menjangkau klinik berstatus apa pun; gerbang legal berbasis izin route; prioritas izin luas atas izin terbatas (`scopeOf`, `patients.get`, janji temu, kunjungan, bagian dashboard); anti-eskalasi, `assertNotLastAdmin`, `ADMIN_ROLE_MINIMUM`, `SELF_MODIFICATION` tak berubah; tak ada yang bergantung pada `roleKeys.includes('clinic_admin')` selain notifikasi break-glass dan `assertNotLastAdmin`; MFA tak berubah; penyediaan templat.

### Belum termasuk
- Penyelarasan BRD v1.3 §3.1 (dokumen Anda).
- Cara menyembunyikan administrator dari daftar praktisi (butuh pilihan di Practitioners atau mencabut `clinical.finalize` dari perannya).
- Pengisian ulang izin otomatis saat katalog bertambah (kini: satu migrasi per izin baru, dijaga uji); kebijakan RLS audit yang membolehkan migrasi menulis catatan per klinik.
- Safari/Firefox belum dicek.

---

## 0v. Admin mereset password user lain — 15 Nov

**Permintaan PO (Firman, 15 Nov):** "bagaimana cara administrator reset password nya user?" lalu "buat perubahan agar administrator bisa reset password user lain". Sebelumnya hanya user sendiri yang bisa (*Forgot your password?*); menu Users hanya punya Edit, Unlock, Reset two-factor, dan Sign out everywhere.

Keputusan yang saya ambil dan bisa diubah:
- **Password sementara, bukan tautan.** Seperti saat akun dibuat: password acak baru (CSPRNG dan format yang sama dengan `create`) tampil **sekali** di respons; admin menyerahkannya; user wajib memilih sendiri saat login berikutnya (`mustChangePassword`, alur yang sudah ada). Alasan: server development belum punya SMTP, jadi tautan lewat e-mail tidak bisa dipakai.
- **Efek satu transaksi:** hash baru dan `passwordChangedAt`; semua sesi user dicabut (`password_reset_by_admin`); **akses darurat (break-glass) yang masih terbuka ikut diakhiri**; kunci, penghitung gagal-login, dan **penghitung percobaan masuk per akun di memori** dibuka; token *forgot password* **dan tantangan dua-faktor** yang masih terbuka dimatikan (tak ada jalan masuk lama yang hidup lebih lama dari reset); e-mail pemberitahuan ke user (template baru `password_reset_by_admin`, **tanpa** passwordnya); audit `auth.password.reset_by_admin` (admin pelaku, jumlah sesi dicabut, akses darurat yang diakhiri, apakah akun terkunci, **peran user yang direset**). Password tidak pernah masuk audit maupun e-mail. Baris user **dikunci** (`FOR UPDATE`) pada reset, pada masuk, dan pada ganti password sendiri, sehingga ketiganya tidak saling menyelip.
- **Ditolak:** akun sendiri (403 `SELF_MODIFICATION`; pakai halaman akun), akun nonaktif (409 `USER_DISABLED`; aktifkan dulu), user klinik lain (404 lewat RLS), id tidak valid (400).
- **Anti-eskalasi, seperti memberi peran, dan sadar cakupan:** untuk tiap izin administratif (`PRIVILEGED_PERMISSIONS`) yang dipegang target lewat perannya, pelaku harus memegangnya **untuk cakupan yang sama atau lebih luas**: izin seluruh klinik hanya ditutup izin seluruh klinik pelaku; izin satu site ditutup izin seluruh klinik atau izin di site yang sama. Dibaca dari peran, bukan dari gabungan semua penugasan di sesi. Bila tidak: 403 `ESCALATION_BLOCKED` dan audit `authz.escalation_blocked`. Tanpa ini, pemegang peran "kelola user" saja bisa mereset password Clinic Administrator, dan manajer satu cabang bisa mengambil alih manajer pusat. Clinic Administrator memegang semua izin itu untuk seluruh klinik, jadi bisa mereset siapa pun selain dirinya.
- **MFA tidak ikut direset:** target tetap diminta kode TOTP bila MFA aktif; reset MFA tetap aksi terpisah.
- **Perlu keputusan Anda sebelum klinik sungguhan (temuan review 1):** siapa pun yang tahu password sementara bisa masuk sebagai user itu, lalu memilih password sendiri. Clinic Administrator sengaja **tidak** memegang izin klinis, jadi administrator bisa menjadi dokter lewat jalur ini, dan jejak audit mencatat tindakan sebagai dokter itu (didahului baris `auth.password.reset_by_admin` yang menyebut administratornya dan peran target). Anti-eskalasi di atas hanya membandingkan izin **administratif**; izin klinis/operasional tidak diperbandingkan, karena itu akan membuat administrator tak bisa mereset dokter atau perawat sama sekali. Mitigasi yang sudah ada: e-mail ke user, audit dengan peran target, sesi user dicabut. Pilihan bila ingin lebih ketat: (a) syarat pelaku memegang semua izin target (fitur praktis hanya berlaku untuk akun tanpa izin klinis), (b) izin tersendiri `users.reset_password` yang tidak diberikan ke semua admin, (c) mode tautan lewat e-mail tanpa admin pernah melihat kredensial (butuh SMTP). Di server development dibiarkan.
- **Tombol salin diperbaiki.** Di dialog password sementara tombol salin memakai `navigator.clipboard`, yang tidak ada di server HTTP biasa (server development): tombol itu diam-diam tidak berbuat apa-apa. Kini ada cadangan (area teks tersembunyi + `execCommand`) dan pesan "Copied." atau "Could not copy…" menyebut hasilnya.

### Yang dibangun
| Area | Isi |
|---|---|
| **API** | `POST /v1/users/:id/password/reset` (`users.manage`, `Cache-Control: no-store`, juga pada pembuatan akun) di `authz.controller.ts`; `UsersService.resetPassword` di `users.service.ts`; entri registry route (membangun permintaan ke user **klinik lain** dengan sengaja) |
| **E-mail** | template `password_reset_by_admin` (`i18n/en.ts`, `EMAIL_TEMPLATES`); kalimat penutup "hubungi manajer atau pemilik klinik" (bukan "Clinic Administrator", yang bisa pelakunya sendiri) |
| **Auth** | `auth.service.ts`: baris user dikunci pada `login` dan `changePassword` (`FOR UPDATE`); `users.service.ts`: `unlock` juga membuka penghitung percobaan per akun |
| **Web** | `pages/settings/users.vue`: item menu Reset password (nonaktif untuk akun sendiri dan akun nonaktif), dialog konfirmasi (penjaga kirim-ganda, galat tampil di dalam dialog), dialog password sementara dipakai bersama pembuatan akun dengan kalimat sendiri, tombol salin dengan cadangan |
| **i18n** | `users.resetPassword*`, `users.issuedResetBody`, `users.copied`, `users.copyFailed`, `users.errors.{resetEscalation,selfPassword,disabled}` (+ pseudo) |
| **Uji** | `test/auth/admin-password-reset.spec.ts`: 13 uji (password sementara memaksa ganti dan sesi serta password lama mati; tiap reset memberi password berbeda; audit (termasuk peran target), tabel `audit_event` dan `email_outbox` mentah, serta e-mail tanpa password; kunci dibuka dan tautan *forgot* lama mati (dengan kontrol positif); penghitung percobaan per akun tidak menolak user dengan 429 setelah reset atau unlock; user yang masih memakai password undangan dan tantangan dua-faktor yang menggantung; dua reset serentak dan reset yang berpapasan dengan ganti password sendiri; ditolak untuk diri sendiri / nonaktif / tak dikenal / klinik lain / id salah; perlu `users.manage`; pengelola user terdelegasi tidak bisa mereset admin; akses darurat berakhir; manajer satu site tidak bisa mereset manajer seluruh klinik; rekan dengan izin sama bisa direset dan user klinik lain tidak tersentuh) + 5 uji sapuan harness untuk route barunya. **Uji mutasi:** dengan empat perbaikan dimatikan (penghitung, tantangan dua-faktor, akses darurat, cakupan) tepat empat uji gagal |
| **Dokumen** | README (baris keputusan), `Proses-Bisnis-UCMS.md` (User & peran, Masuk & sesi), `Runbook-Deploy-VPS.md` (baris "User lupa password") |

### Cek
- API: **1445/1445 uji** (1427 + 18; suite penuh dijalankan ulang setelah perbaikan review), typecheck 0 error, `pnpm check:tenant-rules` bersih. Zona waktu tidak diulang: tidak ada kode berbasis waktu yang diubah.
- Web: 205/205 uji, typecheck 0 error TS, pseudo-locale `--check`.
- Browser (server dev lokal, data seed): admin klinik → Settings → Users → ⋮ → Reset password pada satu user → konfirmasi → password sementara tampil → salin dengan `navigator.clipboard` dihapus (meniru HTTP): "Copied." → chip *Temporary password* muncul di barisnya → user masuk dengan password sementara dan diarahkan ke halaman ganti password → password lama ditolak (401); tanpa error konsol.

### Review independen
Subagent baru meninjau diff (tanpa kesimpulan saya; membaca kode dan menjalankan pemeriksaan statis, tidak menjalankan uji API): tanpa masalah kritis; 2 cacat nyata, 5 peringatan, beberapa nit. Semua diperiksa ulang terhadap kode:
1. **Reset memberi pemegang `users.manage` identitas penuh user non-administratif** (benar; ini sifat fitur, bukan kesalahan kode): **tidak diubah; keputusan Anda**, lihat butir "Perlu keputusan Anda" di atas. Yang saya tambahkan: peran target di metadata audit, dan pencatatan akses darurat yang diakhiri. Reset MFA (yang sudah ada) juga tanpa pemeriksaan eskalasi; itu sudah begitu sebelum perubahan ini.
2. **Cakupan site diabaikan dalam perbandingan** (benar): diperbaiki untuk fitur ini (perbandingan per izin dan per site dari peran). **`assertCanGrant` (memberi peran) punya celah yang sama**, sudah ada sebelumnya; tidak diubah, dicatat di bawah.
3. **Tantangan dua-faktor yang menggantung selamat dari reset** (benar): token `mfa_challenge` kini ikut dimatikan; terbukti dengan uji. **Bagian kedua** (`mfa/enroll/confirm` mengganti TOTP yang sudah aktif tanpa password atau kode saat ini) sudah ada sebelumnya; tidak diubah, dicatat di bawah.
4. **Balapan masuk × reset** (benar; juga rehash oportunistik bisa menimpa reset): baris user dikunci (`FOR UPDATE`) pada masuk, reset, dan ganti password sendiri. Kunci itu **tidak bisa dibuktikan dengan uji deterministik**; uji konkurensi hanya uji asap (dua reset serentak menyisakan tepat satu password yang berlaku; ganti password sendiri berpapasan dengan reset tidak pernah menimpa password administrator).
5. **Dua reset serentak dan reset × ganti password sendiri** (benar): sama dengan butir 4.
6. **"Kunci dibuka" hanya mencakup kunci di database** (benar, terbukti): penghitung percobaan masuk per akun di memori (10 per 15 menit, menghitung semua percobaan) tidak pernah dibuka oleh unlock maupun reset; user yang baru diberi password sementara mendapat 429 hingga 15 menit. Kini keduanya membukanya; uji menggunakan 11 percobaan dan **gagal bila perbaikannya dimatikan** (uji mutasi).
7. **Uji tautan lama tanpa kontrol positif** (benar): kini memeriksa `RESET_TOKEN_INVALID` dan ada kontrol (user lain dengan alur yang sama berhasil, 204).
8. **Celah uji** (benar): ditambahkan tabel mentah `email_outbox` dan `audit_event`, rekan dengan izin sama, cakupan site, akses darurat, tantangan dua-faktor, password undangan, serentak, dan "klinik lain tidak tersentuh" (masuk dengan password lamanya); komentar dengan premis salah ("sesi menyimpan izin") dibuang.
9. **`Cache-Control: no-store`** (nit, benar): ditambahkan pada reset dan pembuatan akun.
10. **Password sementara** (nit): generator diekstrak ke satu fungsi; tanpa kedaluwarsa (dicatat; sama dengan akun baru); aturan panjang minimal hanya berlaku untuk password pilihan user.
11. **Akses darurat target tidak berakhir** (benar): kini diakhiri (`endedBy` = administrator), terbukti dengan uji.
12. **Kalimat e-mail melingkar dan §0v belum ada** (benar): kalimat diubah; §0v ini.
13. **Nit web** (benar): area teks cadangan di pojok kiri atas (tak menggulir halaman), fokus dikembalikan, teks dialog konfirmasi tidak mengosongkan diri saat menghilang. Tidak ada uji web untuk halaman ini (repo belum punya uji komponen); salinan cadangan diperiksa di browser dengan `navigator.clipboard` dihapus, bukan dengan uji otomatis.
- **Diperiksa pemeriksa dan baik:** pendaftaran route dan registry (permintaan sengaja menyebut user klinik lain), isolasi tenant (RLS), tidak ada kebocoran password di audit / outbox / log / galat / state web, transaksi tunggal dengan audit terlepas pada jalur ditolak, alur wajib-ganti-password mengurung sesi dan tidak membuat user terjebak, perbandingan per izin administratif, template e-mail, penjaga kirim-ganda di web.

### Belum termasuk
- Keputusan kebijakan di atas (admin bisa menjadi user itu) dan, bila diputuskan, salah satu opsinya.
- Celah yang **sudah ada sebelum perubahan ini** dan ditemukan review, belum diperbaiki: `assertCanGrant` mengabaikan cakupan site; `resetMfa` tanpa pemeriksaan eskalasi; `mfa/enroll/confirm` mengganti TOTP aktif tanpa re-autentikasi. Masing-masing slice kecil bila Anda mau.
- Admin tidak bisa melihat password itu lagi (hanya sekali); bila hilang, reset ulang. Password sementara tidak punya batas waktu (sama seperti akun baru).
- Staf platform punya mekanisme sendiri (konsol platform); tidak disentuh.
- Safari/Firefox belum dicek.

---

## 0u. Tampilan "Bento", arah E, diterapkan ke aplikasi — 14 Nov

**Keputusan PO (Firman, 14 Nov):** "berikan ide design UI lagi dan berikan 3 design UI lain untuk saya pilih", lalu "Saya pilih desain E, terapkan ke aplikasi". Mockup: kanvas artifak "UCMS UI Redesign – 3 New Directions" (E Bento, F Workspace, G Journey; dua layar masing-masing: Home dan Pasien). Menggantikan tampilan "Sky" (§0r).

Keputusan yang saya ambil dan bisa diubah:
- **Hanya tampilan, ditambah dua hal kecil.** Menu, alur, izin, dan API tidak berubah. Tambahan: (1) pintasan "New patient" di Home membuka dialog pendaftaran lewat `/patients?new=1` (hanya bila boleh `patients.write`); (2) pilihan bahasa pindah ke menu akun (dulu tombol EN / ⓟⓢ di top bar).
- **Navigasi atas menggantikan sidebar.** Di layar 1280 px ke atas: bar pil putih melayang dan menempel di atas; isinya merek, bagian harian sebagai pil (Home, Setup bila perlu, Patients, Appointments, Queue, Consultations, Pharmacy, Cashier, Reports; yang aktif berwarna navy), menu "Clinic" dan "Settings" (semua menu lain, difilter izin persis seperti sidebar lama), pencarian pasien (ikon yang membuka popover; Enter membuka daftar pasien), notifikasi, saklar terang/gelap, menu akun (akun, bahasa, keluar). Bar membungkus ke baris kedua, tidak memotong, bila bahasa yang lebih panjang (pseudo-locale) butuh tempat. Di bawah 1280 px daftar yang sama (berkelompok) ada di drawer. **Rail Patient Shell (OD-21) hilang** karena tidak ada lagi sidebar; band pasien dan tabnya tetap.
- **Pencarian pasien tidak lagi kolom yang selalu terlihat**: ia ikon yang membuka popover berisi kolom cari (sesuai mockup E). Mencari dari mana saja jadi dua langkah, bukan satu. Ini perubahan alur kecil yang ditemukan review; bisa dikembalikan menjadi kolom tetap di layar lebar bila Anda mau.
- **"Receivables" pindah ke menu "Clinic"** (di sidebar lama ia salah satu item Front desk): 9 pil + 2 menu sudah hampir tidak muat di 1440 px. Halaman dan izinnya sama.
- **Warna.** Navy `#0F1F3D` (merek), kuning bunga matahari `#FFD34E` (satu-satunya aksen terang), mint `#BFEBD7`, coral `#FFE1D9`, halaman `#F1F3F8`. Disesuaikan agar lolos AA: `error` `#A8201A` (mockup `#B42318`; label "allergy" tetap `#B42318`, putih di atasnya 6,6:1), `success` `#0A6136`, `clinical-alert` `#7A4500`. **Mode gelap:** merek menjadi kuning (navy hilang di latar navy); tile identitas pasien dan tile utama Home memakai navy yang lebih terang `#1B2D52`. Mode gelap tetap opt-in.
- **Font Manrope** (`@fontsource-variable/manrope`, tanpa CDN) menggantikan **DM Sans dan Inter** sekaligus: Manrope mencakup Latin, Latin Extended, Cyrillic, Greek, dan Vietnam, jadi cadangan Inter tak diperlukan lagi (kedua paket dilepas dari `package.json`).
- **Home hanya angka, tanpa nama pasien.** Daftar antrean di mockup (nama pasien) **tidak** dibuat: Home sengaja hanya menampilkan hitungan (tiap kartu membuka daftar kerjanya). Ubin besar navy = angka utama (kunjungan hari ini + batang 14 hari + lencana perubahan bagi peran yang melihat angka klinik; bila tidak, angka pertama peran itu: kunjungan saya / menunggu / perlu diserahkan / perlu ditagih); sampai tiga ubin berwarna di sampingnya = yang menunggu pemanggil (kuning, mint, putih; angka utama tidak diulang; "collected today" tampil sebagai uang); ubin koral "Needs attention" memuat hanya yang di atas nol (bagan belum ditandatangani, batch kedaluwarsa / hampir kedaluwarsa / stok rendah, tidak datang, saldo belum lunas), masing-masing dengan tautan ke daftar kerjanya, atau berkata bahwa tidak ada yang perlu perhatian. Dua kartu "hari ini" kecil (`MetricCard`) dibuang karena angkanya kini ada di ubin utama; komponennya dihapus.
- **Band pasien: dua ubin.** Ubin identitas navy (avatar kuning, nama, fakta sebagai pil, tombol layar itu) di samping ubin alergi. Ubin alergi **merah dan memuat tiap alergi aktif dengan tingkat keparahannya** + "Review before prescribing"; tiga keadaan lain tetap ubin tersendiri: tidak ada alergi diketahui (hijau muda), tidak ada yang aktif (putih), belum pernah ditanya (kuning). Keadaan selalu dinyatakan dengan kata dan ikon, tidak dengan warna saja; peran tanpa akses klinis tetap tanpa ubin. Komponen `AllergyPill` dihapus (diganti ubin). Tombol layar di dalam ubin navy (mis. "Book appointment", "Check in") menjadi garis putih; tombol utama menjadi kuning.
- Tab di luar band pasien (mis. Pharmacy) tetap bergaya garis bawah (sama seperti di §0r).

### Yang dibangun
| Area | Isi |
|---|---|
| **Tema** | `theme/ucms-theme.ts`: palet terang dan gelap Bento, token baru `highlight` / `on-highlight`, `sidebar` kini warna drawer, token `tone-*` dan klinis disesuaikan (semua lolos AA); `clinical-patient-band` kini navy (teks putih) |
| **Gaya global** | `assets/styles/main.scss`, `vuetify-settings.scss` (sudut 28 / 20 px), `plugins/vuetify.ts`, `nuxt.config.ts` (font, warna manifest PWA): kartu datar berbingkai tipis, tombol pil dengan label tebal, bar atas, pil navigasi, menu sebagai ubin, drawer, tab pil |
| **Shell** | `layouts/default.vue` (bar atas + drawer + menu akun), `layouts/auth.vue` (judul tebal), `components/BrandMark.vue` (cakram navy, plus kuning) |
| **Home** | `pages/index.vue` (baris sapaan, ubin utama, tumpukan ubin, ubin perhatian), `components/home/AttentionTile.vue` (baru), `KpiCard.vue` (sudut 28 px, angka 800), `DeltaBadge.vue` (varian `solid` di atas navy) |
| **Pasien** | `components/clinical/PatientHeader.vue` (dua ubin + tab pil di luar kartu); header faktur memakai kelas `patient-band` yang sama |
| **Lain-lain** | `pages/patients/index.vue` (`?new=1`); i18n `nav.language`, `home.openQueue`, `home.newPatient`, `home.hero.*`, `home.attention.*`, `clinical.allergy.reviewBeforePrescribing` (+ pseudo); kunci `home.hero.lead` dibuang |
| **Uji** | `test/theme-contrast.spec.ts` 58 uji (drawer, tinta di atas kuning, putih di atas band pasien, semua pasangan lain dari §0r tetap). Web 205/205 |

### Cek
- Web: 205/205 uji, typecheck 0 error TS (pesan `ERR_PACKAGE_PATH_NOT_EXPORTED` dari vue-router hanya peringatan), pseudo-locale `--check`, `pnpm check:tenant-rules` bersih. Suite API tidak dijalankan ulang: API tidak disentuh.
- Browser (API lokal dengan data seed `scripts/seed-master-data.mjs`; akun admin dan dokter), tanpa error konsol dan tanpa overflow horizontal di semua yang dijalankan. **Dilihat langsung di tangkapan layar:** Home admin (terang dan gelap 1440 px; terang 1024 dan 390 px; pseudo-locale 1280 px), Home dokter (gelap), pasien (terang dan gelap 1440 px, terang 390 px), konsultasi (terang), layar masuk, daftar pasien, farmasi, menu "Clinic", popover cari, drawer 1024 px, menu akun beserta pergantian ke pseudo-locale. **Setelah review, dibuktikan juga:** alur New patient sampai berkas pasien baru, peralihan bar/drawer di 1200 dan 1280 px, Home peran manajer, kasir dan farmasi. **Hanya dijalankan, tidak dilihat:** antrean, kasir, laporan, pengaturan bahasa, konsultasi gelap, pasien gelap 390 px. **Angka dashboard pada beberapa tangkapan Home (grafik, tiga ubin, ubin perhatian) disuntikkan di browser uji** lewat respons `/v1/dashboard` sintetis (server dev hanya berisi satu klinik tanpa aktivitas); ubin alergi merah ditangkap dengan alergi asli (dokter) dan dengan respons pasien sintetis.

### Review independen
Subagent baru meninjau diff (tanpa kesimpulan saya; membaca kode dan menjalankan uji, tidak membuka aplikasi): tanpa masalah kritis dan **tanpa kemunduran keselamatan pada ubin alergi**; 3 cacat nyata, 5 peringatan, beberapa nit. Semua diperiksa ulang terhadap kode:
1. **"New patient" dari Home tidak membuka berkas pasien baru setelah disimpan** (benar; pemeriksa mereproduksinya dengan vue-router): penutupan dialog memicu navigasi yang membuang parameter `new`, dan navigasi itu membatalkan navigasi ke berkas pasien. Diperbaiki: parameter dibuang segera saat halaman dibuka. **Dibuktikan di browser** (akun pendaftaran): Home → New patient → dialog terbuka, URL bersih → simpan → langsung di `/patients/<id>`.
2. **Peralihan bar/drawer terjadi di 1145 px, bukan 1280 px** (benar; `lg` Vuetify 4.3.0 = 1145): layout kini memakai ambang lebar sendiri 1280 px. Terukur: 1200 px = tombol menu (drawer), 1280 px = bar.
3. **Ubin utama dokter menampilkan jumlah kunjungan *dokter itu* dengan label umum "Visits today", dan "Waiting" memakai antrean seluruh klinik** (benar; skop campur): label kini "My visits today" / "Waiting for me" dan antrean milik dokter didahulukan. Kasir mendapat "Collected by me" (hasil dari temuan 9).
4. **Ubin koral berkata "Nothing needs attention" untuk peran yang tidak melihat datanya** (sebagian benar): ubin disembunyikan bila peran tidak punya satu pun bagian sumbernya (klinis, farmasi, front desk, kasir). Peran manajer ternyata punya bagian front desk, jadi tetap menampilkannya dan kalimat itu benar untuk cakupannya.
5. **Pencarian pasien jadi ikon + popover** (benar sebagai perubahan alur): tetap, sesuai mockup E; dicatat sebagai keputusan di atas.
6. **Cincin fokus lemah pada tombol Vuetify** (benar): cincin 2 px pada tombol bar; cincin kuning 3 px pada tombol dan chip di ubin identitas.
7. **Kartu lengket memakai `top: 88px` (untuk app bar lama 72 px)** (benar, 3 tempat: lokalisasi, regulasi, dokumen): kini `calc(var(--ucms-bar-h) + 16px)`. Batas yang diketahui: bila bar membungkus ke dua baris (bahasa panjang) kartu lengket tetap bisa tertutup sebagian.
8. **Nama aksesibel (nit, benar):** tautan merek bernama "UCMS, Home" (memuat teks yang terlihat); tombol avatar "Account menu: {nama}"; tombol menu punya `aria-expanded`; tiap tautan "Open" di ubin perhatian menyebut itemnya; Home punya `<h1>` tersembunyi selama data dimuat.
9. **Kode mati (nit, benar):** kunci i18n `dashboard.mini.*` dibuang; selektor sisa `:not(.ucms-topbar--page)` digabung; cabang `collectedTodayMinor` untuk kasir tidak pernah berlaku (API hanya mengirimnya ke peran yang juga mendapat `finance`) diganti "Collected by me".
10. **Nit ubin Home:** batang digambar walau hanya uang yang bergerak, tanpa kunjungan (benar; diperbaiki: batang hanya bila kunjungan bergerak); tautan `/queue` untuk peran tanpa izin antrean (benar; diperbaiki: tanpa tautan); lencana perubahan di atas navy sama-sama kuning untuk naik dan turun (tidak diubah: panah dan tanda +/− membawa arahnya). Saat verifikasi saya menemukan sendiri "average 0 per day" untuk 3 kunjungan dalam 14 hari: rata-rata kini satu desimal.
11. **Nit lama, bukan dari perubahan ini:** chip datar berwarna `on-*` putih di mode gelap (`clinical-amended`, `-queue-inservice`, `-vital-normal`, chip status konsultasi) hanya sekitar 2,4:1 — token dari §0r; **tidak diubah, dicatat sebagai batasan**. Chip "identity incomplete" dan "consent attention" gelap di atas ubin navy kehilangan bentuk (teksnya 13,8:1): kini diberi garis tepi.
- **Diperiksa pemeriksa dan baik:** urutan keputusan keadaan alergi sama dengan pil lama (tiap alergi aktif tampil dengan keparahan, tak ada informasi yang hilang, `allergy-pill` test id tetap); setiap item menu lama tepat satu tempat (pil bar, menu Clinic, menu Settings, atau menu akun) dan drawer tetap memuat semua grup; semua pasangan kontras baru lulus; logika Home untuk semua templat peran tanpa duplikasi atau crash dan tanpa nama pasien; header faktur, slot aksi konsultasi, layout platform dan auth utuh; z-index bar di bawah drawer dan overlay; aturan repo (string, tipografi, pseudo).
- **Uji otomatis:** tidak ada uji baru; logika Home berada di halaman dan perbaikannya dibuktikan di browser (peran dokter, manajer, kasir, farmasi, pendaftaran), bukan oleh uji unit. Mengekstrak logika itu ke `utils/home-metrics.ts` agar bisa diuji bisa jadi slice kecil.

### Belum termasuk
- Daftar antrean bernama di Home (sengaja: Home hanya berisi hitungan).
- Safari/Firefox dan pembaca layar belum dicek; layar yang butuh data yang tidak ada di seed (faktur dengan pembayaran, laporan berisi angka asli, resep dengan alergi cocok) tidak semuanya dilihat dengan gaya baru.
- Tab di luar band pasien tetap garis bawah; grafik laporan memakai warna seri biru/oranye yang sudah ada.
- Arah F (Workspace) dan G (Journey) tidak dipakai; mockupnya tetap di kanvas.

---

## 0t. Server satu klinik: saklar `TENANCY`, set-up pertama tanpa multi-tenant — 14 Nov

**Permintaan PO (Firman, 14 Nov):** "mau merubah proses awal untuk clinic baru: saat ini aplikasi support multi tenancy, dirubah menjadi single tenant; rubah saat config awal tidak untuk multi tenancy application; pertama kali user mulai buka aplikasi, config hanya untuk satu tenant."

**Keputusan PO (jawaban atas dua pertanyaan):** (1) **mode single-tenant lewat saklar**, skema database dan RLS tetap; (2) halaman set-up pertama **tanpa kunci** ("siapa pun yang pertama membuka").

Keputusan yang saya ambil dan bisa diubah:
- **Saklar, bukan penulisan ulang.** `TENANCY=multi|single` di `apps/api/src/config/env.ts`. Bawaan aplikasi `multi` (perilaku lama; semua uji lama berlaku); kit VPS memakai `single` (`deploy/vps/.env.example`). Alasan: membuang `organization_id`/RLS mengubah aturan #1 (isolasi tenant, G-1/G-2) dan 1.400+ uji; saklar memberi hasil yang diminta (satu klinik) tanpa risiko itu, dan bisa dibalik.
- **Set-up pertama = form sign-up yang ada**, dengan kata-kata lain ("Set up your clinic"). Tanpa tinjauan penyalahgunaan: tidak ada staf platform yang bisa melepas pendaftaran yang ditahan, jadi `riskFlags` kosong pada mode single. E-mail sekali pakai (domain disposable) tetap ditolak.
- **Satu klinik dijaga di database-nya, bukan hanya di API:** transaksi provisioning mengambil advisory lock dan menghitung `organization_directory` (tanpa RLS, memuat semua klinik); bila sudah ada, 409 `SETUP_COMPLETE`. Dua orang yang membuka bersamaan: tepat satu klinik (diuji; uji ini gagal bila guard dimatikan).
- **Setelah klinik ada:** sign-up dan resend menjawab 409 `SETUP_COMPLETE`; `GET /v1/signup/config` memberi `tenancy` dan `needsSetup`.
- **Login tanpa Clinic ID:** `organizationSlug` opsional pada mode single; dipakai satu-satunya klinik, Clinic ID yang dikirim diabaikan. **Bila ternyata ada beberapa klinik** (server yang dialihkan dari multi), Clinic ID tetap menentukan, supaya tidak ada yang terkunci; API menulis peringatan saat start. Batas laju per akun memakai e-mail saja (`acct:-:email`).
- **Konsol platform mati** pada mode single: `/v1/platform/*` menjawab 404 `FEATURE_OFF` lewat hook `onRequest` (kunci platform pun tidak berlaku); halaman `/platform/*` dialihkan ke login. Admin platform pertama tidak diperlukan (runbook langkah 5 hanya untuk multi).
- **Risiko yang Anda terima (tanpa kunci):** sebelum klinik dibuat, siapa pun yang mencapai alamat server lebih dulu menjadi admin. Mitigasi tanpa kode: `UCMS_ALLOW_FROM` atau buat klinik segera. API menulis peringatan tiap start selama belum ada klinik. Bila nanti ingin lebih aman: kunci `SETUP_KEY` dari `.env` (belum dibangun).
- **Server yang sudah berisi banyak klinik** tidak diubah datanya. Untuk server satu klinik yang bersih: reset database (runbook §8).

### Yang dibangun
| Area | Isi |
|---|---|
| **API** | `TENANCY` + `singleTenant()`; guard provisioning (lock + hitung, 409 `SETUP_COMPLETE`); `SignupService`: `publicConfig` (async, `tenancy`, `needsSetup`), penutupan sign-up/resend, tanpa penahanan, peringatan start, e-mail selamat datang tanpa `?clinic=`; login/lupa sandi tanpa slug (`resolveClinic`, `TenantDb.countOrganizations/resolveOnlyOrganization`); hook 404 untuk `/v1/platform` |
| **Web** | `utils/tenancy.ts` (aturan rute, murni), `composables/useTenancy.ts`, middleware `auth.global.ts`, halaman sign-up berwajah "Set up your clinic", login dan lupa sandi tanpa Clinic ID dan tanpa tautan "buat akun klinik", wizard tanpa baris Clinic ID; i18n `signup.firstRun.*` (+ pseudo) |
| **Kit VPS dan dokumen** | `.env.example` (root dan VPS), `compose.yml`, `deploy/vps/README.md`, runbook (langkah 5, 6, 8, batasan), `Proses-Bisnis-UCMS.md` §2 dan §14, README "Decisions recorded in code", `CLAUDE.md` §7 |
| **Uji** | `test/single-tenant/first-run.spec.ts` (12 uji pada database kosong sendiri `ucms_single_test` lewat `BOOTSTRAP_DATABASE_URL`: konfigurasi, login sebelum ada klinik, `SIGNUP_ENABLED=off`, dua set-up bersamaan, e-mail selamat datang, penutupan, panggilan langsung ke provisioning, login tanpa Clinic ID, lupa sandi, batas laju per e-mail, konsol platform mati, dan alur dengan konfirmasi e-mail) dan `single-mode.spec.ts` (5 uji pada database bersama: multi tidak berubah, sign-up tertutup, beberapa klinik, URL ber-encode, platform 404); `web/test/tenancy-redirect.spec.ts` (6 uji) |

### Cek
- API: typecheck 0 error, **suite penuh 1427/1427** (1410 lama + 17 baru; dijalankan dua kali: sebelum dan sesudah perbaikan review; semua berlaku pada `TENANCY=multi`, bawaan), `pnpm check:tenant-rules` bersih. Tidak ada kode bergantung waktu yang berubah, jadi uji zona waktu tidak diulang.
- Web: 204/204 uji (198 + 6), typecheck 0 error TS, pseudo-locale `--check`.
- Uji mutan: guard provisioning dimatikan sementara → uji dua set-up bersamaan dan uji sesudahnya gagal (dua klinik terbentuk); dikembalikan.
- Browser (API `TENANCY=single` di database kosong, web dev): 15 langkah lulus tanpa error konsol: kunjungan pertama ke `/`, `/auth/login` dan `/platform/login` dialihkan; form berjudul "Set up your clinic", tanpa tautan "already have an account", tombol "Set up clinic"; setelah set-up pemilik masuk ke wizard (tanpa baris Clinic ID); `/signup` tertutup; login dan lupa sandi tanpa Clinic ID dan tanpa tautan "buat akun klinik"; login tanpa Clinic ID berhasil; setelah keluar `/signup` dialihkan ke login.

### Review independen
Subagent baru meninjau diff (tanpa kesimpulan saya): tidak ada jalur yang membuat klinik kedua; guard provisioning benar tempatnya; mode `multi` (bawaan) tidak berubah. Temuan, semuanya diperiksa ulang:
1. **Konsol platform bisa ditembus lewat URL ber-encode persen** (benar, direproduksi pada Fastify 5.12.7: `/v1/%70latform/signups` → 200): hook membaca URL mentah, sedangkan router mendekode dulu. Diperbaiki: hook memeriksa URL mentah **dan** rute yang cocok (`req.routeOptions.url`); cacat yang sama pada hook `DATA_EXPORT` ikut diperbaiki. Uji: tiga bentuk ber-encode untuk platform dan dua untuk ekspor data; mutan "hanya URL mentah" gagal di uji itu.
2. **Batas laju per akun bisa dihindari dengan mengganti Clinic ID** (benar; paling berbahaya untuk lupa sandi, yang hanya dibatasi per akun dan per IP): pada mode single kunci akun memakai e-mail saja. Uji: empat permintaan dengan Clinic ID berbeda, keempat kena batas 429.
3. **Web menyembunyikan Clinic ID pada mode single walau server berisi beberapa klinik, sehingga tak seorang pun bisa login lewat browser** (benar): `GET /v1/signup/config` kini memberi `clinicIdRequired` (selalu pada multi; pada single hanya bila klinik lebih dari satu), dan login/lupa sandi memakainya. Dicoba di browser pada database dev berisi 2 klinik: kolom Clinic ID tampil dan login berhasil.
4. **`needsSetup` basi mengirim pengguna ke form yang sudah tertutup** (benar; terjadi bila set-up selesai lewat tautan e-mail, setelah keluar, atau di tab lain): middleware memuat ulang konfigurasi sebelum mengalihkan ke `/signup`, dan halaman verifikasi memuat ulang setelah berhasil.
5. **Kegagalan API pada muat pertama diingat sepanjang sesi** (benar): konfigurasi tetap "belum dimuat" sehingga navigasi berikutnya mencoba lagi.
6. **Clinic ID masih tampil pada mode single** (benar): halaman verifikasi (chip, teks "already", tautan `?clinic=`) dan e-mail selamat datang diganti varian tanpa Clinic ID (`signup_welcome_single`; uji memeriksa isi e-mail). Baris Clinic ID di Pengaturan > Organisasi dibiarkan (tidak mengganggu).
7. **`SETUP_COMPLETE` pada `/verify` terbaca "tautan tidak sah"** (benar): kini mengalihkan ke login.
8. **Permintaan masih bisa "ditahan" tanpa peninjau** (benar, hanya dari sisa data mode multi): pada mode single `admit` tidak menahan (termasuk baris `held` lama dan `previously_rejected`). `SIGNUP_REVIEW_ALL` diabaikan pada mode single (dicatat di `.env.example`).
9. **Lingkungan uji tidak mengunci `TENANCY`** (benar): `setup-env.ts` kini mengunci `multi`; uji saklar memulihkan nilai lama, bukan menghapusnya.
- **Kelemahan uji (benar, diperbaiki):** uji balapan lama memakai nama klinik sama sehingga bisa lulus tanpa lock (slug bentrok lalu dicoba ulang); kini dua nama berbeda dan mutan tanpa guard menghasilkan dua klinik (uji gagal). Uji lupa sandi kini memastikan e-mail reset masuk ke pemilik tanpa Clinic ID. Uji baru: panggilan langsung ke `ProvisioningService` (jalur platform) ditolak; `SIGNUP_ENABLED=off` menutup jendela set-up; alur dengan konfirmasi e-mail (dua tautan, yang kedua 409, klik ganda tetap 200).
- **Nit diperbaiki:** komentar `provisionIn` yang tertukar; komentar bahwa guard bergantung pada READ COMMITTED.
- **Dicatat, tidak diubah:** pengunjung asing bisa tahu server belum di-set-up (`needsSetup` publik; itu yang Anda terima). Cara menutup jendela itu tanpa kode: `SIGNUP_ENABLED=off` sampai Anda siap (form tetap terlihat tetapi nonaktif). Baris sisa `signup_request` milik pemenang yang kalah tetap `pending_verification` sampai dibersihkan pemeliharaan (aman).

### Belum termasuk
- Kunci set-up (`SETUP_KEY`) untuk halaman pertama: tidak dibangun atas pilihan PO.
- Menghapus kode multi-tenant (sign-up publik, konsol platform) dari repositori: tidak; mereka tetap ada di balik saklar.
- Konversi otomatis server yang sudah berisi banyak klinik menjadi satu klinik (butuh keputusan: klinik mana yang dipertahankan).
- Safari/Firefox dan pembaca layar belum dicek; mode `TENANCY=single` dengan `SIGNUP_EMAIL_VERIFICATION=on` diuji di API tetapi tidak dilihat di browser.

## 0s. Screenshot layar untuk tiap langkah alur per peran — 9 Nov

**Permintaan PO (Firman, 8 Nov):** "setiap proses Alur per peran ambil screenshot nya dari setiap proses".

Keputusan yang saya ambil dan bisa diubah:
- Satu kunjungan sintetis dijalankan penuh di aplikasi (`main` terbaru, tampilan Sky) di lingkungan lokal, sebagai akun tiap peran dari data master sintetis (klinik "Klinik Sehat Sentosa"): resepsionis, perawat, dokter, apoteker, kasir; langkah penjamin dikerjakan kasir atas nama klinik. Form sederhana (pendaftaran, walk-in) diisi di layar; isi rekam medis, resep, penyerahan obat, dan tagihan lewat API sebagai peran yang sama, lalu layarnya di-screenshot.
- Gambar JPEG lebar 1600 px (±3 MB total) di `docs/screenshots/alur-per-peran/`, ditautkan dari `docs/Proses-Bisnis-UCMS.md`; versi halaman visual dibagikan terpisah.

### Yang dibangun
| Area | Isi |
|---|---|
| **Screenshot** | 28 layar untuk 21 langkah swimlane (R1–R6, P1, D1–D4, A1–A3, K1–K6, J1–J2), 0 error konsol |
| **Dokumen** | `Proses-Bisnis-UCMS.md` §1 "Tampilan layar tiap langkah": tabel kode langkah → screenshot |

### Belum termasuk
- Nama obat sintetis memuat kekuatan dan bentuk ("Paracetamol 500 mg tablet"), sehingga di layar kekuatan tertulis dua kali; ini penamaan data seed, bukan bug aplikasi. Bisa diperbaiki di `scripts/seed-master-data/data.mjs` bila diinginkan.
- Screenshot perlu diambil ulang bila tampilan berubah lagi (skrip pengambilnya tidak disimpan di repo).

## 0r. Tampilan "Sky" (biru muda), arah D, diterapkan ke aplikasi — 8 Nov

**Keputusan PO (Firman, 8 Nov):** "saya mau redesign UI agar lebih menarik, berikan 3 pilihan", lalu "buatkan design dengan themes warna biru muda" (jadi arah ke-4, D) dan "Saya pilih desain D, terapkan ke aplikasi". Mockup: kanvas artifak "UCMS UI Redesign – 3 Directions" (A Calm Care, B Command Center, C Editorial Clinic, D Sky).

Keputusan yang saya ambil dan bisa diubah:
- **Hanya tampilan.** Menu, alur, izin, dan API tidak berubah. Layout Patient Shell OD-21 (band pasien + tab, menu mengecil jadi rail) **tetap**; hanya gayanya yang berganti. Dua hal dari mockup D sengaja **tidak** diterapkan karena mengubah tata letak/isi, bukan gaya: kolom profil pasien di kiri, dan banner alergi merah tersendiri (pil alergi di band tetap penanda keselamatan; banner akan menggandakannya). Keduanya bisa jadi slice sendiri bila Anda mau.
- **Warna.** Merek `#1759B8` (mockup memakai `#1F6FDB`; saya pilih satu tingkat lebih tua agar tetap lolos AA sebagai teks di atas halaman biru muda `#E8F3FF` dan di atas tint-nya sendiri), panel navigasi `#D4E8FC` (token baru `sidebar`), kartu putih berbingkai biru tipis. Kartu peringatan (kuning/merah) tetap berwarna penuh: artinya "perlu perhatian". Mode gelap: varian biru tua; tetap opt-in (terang adalah bawaan).
- **Font DM Sans** (dibundel lewat `@fontsource-variable/dm-sans`, tanpa CDN) menggantikan Inter sebagai font utama; Inter tetap dibundel hanya sebagai cadangan untuk aksara non-Latin (Cyrillic, Yunani, Vietnam), yang tidak dicakup DM Sans.
- **Bentuk:** tombol berbentuk pil, kolom isian 14 px, kartu 24 px, tab pasien berbentuk pil. Aksen batang sebelum judul kartu (Conca) dihapus.
- **Sapaan di Home** mengikuti jam **klinik** (zona waktu site dari `/v1/dashboard`), bukan jam server atau browser. Chip di banner: tiga angka pertama yang relevan dengan peran (menunggu, perlu diserahkan, bagan belum ditandatangani, perlu ditagih, kunjungan hari ini), masing-masing tautan ke daftar kerjanya. Kunci `home.welcome` ("Signed in as ...") diganti kunci `home.hero.*`.
- Tautan polos (tanpa kelas, mis. "Forgot your password?") kini berwarna merek, bukan biru bawaan browser. Warna manifest PWA ikut diganti.

### Yang dibangun
| Area | Isi |
|---|---|
| **Tema** | `theme/ucms-theme.ts`: palet terang dan gelap baru, token `sidebar`, token `tone-*` dan klinis disesuaikan (semua tetap lolos AA) |
| **Gaya global** | `assets/styles/main.scss`, `vuetify-settings.scss`, `plugins/vuetify.ts`: kartu berbingkai, tombol pil (grup tombol tetap satu pil), field pucat, panel navigasi mengambang, top bar di warna halaman dengan kotak cari berbentuk pil, tab pil |
| **Shell** | `layouts/default.vue`: layar lebar = drawer transparan yang hanya memesan lebar (panel + margin 20 px) dengan panel biru muda di dalamnya; layar sempit = drawer biasa berisi panel yang sama; rail 80 px dipertahankan |
| **Home** | `pages/index.vue`: banner sapaan biru + chip; `components/home/KpiCard.vue`: kartu putih berikon berwarna (kartu peringatan berwarna penuh); kartu per peran dalam grid `auto-fill` |
| **Pasien** | `components/clinical/PatientHeader.vue`: avatar berinisial, fakta (MRN, jenis kelamin, usia, tanggal lahir, telepon) sebagai pil, tab pil |
| **Lain-lain** | `BrandMark` 40 px; `utils/home-metrics.ts` (`hourIn`, `greetingPeriod`); i18n `home.hero.*` (+ pseudo); manifest PWA |
| **Uji** | `test/theme-contrast.spec.ts` kini 56 uji (panel navigasi, `secondary` dan `warning` sebagai teks); `test/home-metrics.spec.ts` +4 uji sapaan (batas jam, zona waktu klinik, tengah malam, zona tak dikenal). Web 198/198 |

### Cek
- Web: 198/198 uji, typecheck 0 error TS, pseudo-locale `--check`, `pnpm check:tenant-rules` bersih, build produksi sukses (font DM Sans ikut terbundel).
- Browser (data seed `scripts/seed-master-data.mjs`, peran dokter dan admin): Home, pasien, farmasi, rincian resep, pengaturan konsen, login, daftar, login platform, dua dialog; terang dan gelap 1440 px, 1024 px (gelap dan pseudo-locale) dan 390 px; tanpa error konsol dan tanpa overflow horizontal.

### Review independen
Subagent baru meninjau diff (tanpa kesimpulan saya): tanpa masalah kritis; 3 cacat nyata, 6 peringatan, beberapa nit. Semua diperiksa ulang:
1. **Lencana perubahan menimpa angka pada kartu, dan angka rupiah panjang terjepit** (benar): lencana kini di alur biasa (di bawah label, tetap sesudah angka dan label di DOM), isi kartu turun di bawah ikon bila terlalu sempit, dan empat kartu bulanan menjadi dua per baris sampai layar `xl`. Dilihat di browser pada 1440 / 1200 / 1024 / 390 px dengan respons `/v1/dashboard` sintetis (hanya di browser uji): angka utuh, tanpa overflow.
2. **Aturan warna tautan polos tidak pernah cocok** (benar; tautan login ternyata berkelas `text-body-2`): diganti kelas `ucms-link` pada 8 tautan teks di layar login, daftar, dan kata sandi; warna terhitung di browser kini `rgb(23, 89, 184)` (sebelumnya biru bawaan).
3. **DM Sans hanya Latin dan Latin Extended; Inter dulu memuat Cyrillic, Yunani, Vietnam** (benar; keputusan produk): saya ambil yang konservatif, Inter tetap dibundel sebagai cadangan setelah DM Sans (browser hanya mengunduh subset yang dibutuhkan lewat `unicode-range`), jadi tidak ada kemunduran cakupan aksara. Bisa dilepas bila Anda memutuskan hanya Latin.
4. **Sapaan salah selagi data dimuat** (benar): banner hanya digambar setelah zona waktu klinik diketahui; tanpa data tidak ada banner.
5. **Chip "Visits today" kehilangan site yang dipilih** (benar): memakai `reportLink('visits')` yang membawa `site`.
6. **Semua tab menjadi pil lewat default `VBtn`** (benar): `VTab: { rounded: 0 }` di default; band pasien meminta pil sendiri lewat `VDefaultsProvider`. Terukur: tab pasien 999 px, tab Pharmacy 0 px.
7. **Fokus tab pil sulit terlihat** (benar): cincin fokus 2 px dan ruang untuk cincin di slide group; terukur di browser (`solid 2px`).
8. **`warning` gagal AA dan tidak diuji** (benar; 3,88:1 pada tint di atas halaman): diubah ke `#8F4C00` dan `warning` masuk uji kontras (lulus terang dan gelap).
9. **Top bar platform berubah warna** (benar): aturan latar halaman kini hanya untuk layout utama (`ucms-topbar--page`); top bar platform tetap `surface` dengan garis tipis.
- **Nit diperbaiki:** inisial memakai huruf pertama (`\p{L}`), ikon bila tidak ada huruf; bayangan drawer layar sempit dikembalikan; panel navigasi diberi garis tipis (di mode gelap hanya 1,06:1 terhadap halaman); kunci `dashboard.title` yang tak terpakai dibuang; komentar grup tombol dibetulkan; `.v-tab__slider` redundan dihapus.
- **Nit tidak diubah:** kotak ikon pada kartu kompak berkontras rendah terhadap latar (dekoratif; ikonnya 6,9:1 atau lebih); nama pengguna kosong akan terbaca "Good morning, " (nama tampil wajib di `/v1/users`, jadi tidak terjadi).

### Belum termasuk
- Kolom profil pasien di kiri dan banner alergi tersendiri (lihat keputusan di atas).
- Safari/Firefox dan pembaca layar belum dicek; layar yang butuh data (faktur, kunjungan, resep dengan alergi, laporan berisi angka) tidak semuanya dilihat dengan gaya baru, hanya yang punya data seed.
- Tab di luar band pasien (mis. tab di Pharmacy) tetap bergaya garis bawah; menyeragamkannya bisa menyusul.
- Grafik laporan memakai warna seri biru/oranye yang sudah ada (tidak diubah).

## 0q. Halaman resep farmasi kosong di server http — 8 Nov

**Laporan PO (Firman, 8 Nov):** di Pharmacy, klik "Hendra Ramadhan MRN-000002" pada daftar *To dispense* membuka halaman yang isinya kosong (sidebar tampil, area isi tidak).

Penyebab: halaman rincian resep dan dialog penerimaan barang / penyesuaian stok membuat *request id* lewat `crypto.randomUUID()` saat dibangun. Fungsi itu **hanya ada di konteks aman** (HTTPS atau `localhost`). Server development (setup 1, runbook) disajikan lewat `http://<IP>:8080`, jadi di sana pemanggilannya melempar `crypto.randomUUID is not a function` dan layar gagal dibangun. Tagihan (`useBilling.ts`) dan salin-ke-clipboard sudah punya cadangan; farmasi terlewat.

Keputusan yang saya ambil dan bisa diubah:
- `newRequestId()` (`composables/usePharmacy.ts`) memakai `randomUUID` bila ada, selain itu membangun UUID v4 dari `crypto.getRandomValues` (tersedia di semua konteks). Bentuknya tetap UUID asli karena API memvalidasi `z.string().uuid()` (dispense, penerimaan, penyesuaian); tidak memakai `Math.random`, supaya id idempotensi stok tetap sekuat sebelumnya.
- Satu titik perbaikan: semua pemakai `newRequestId` ikut. Tidak ada perubahan API, tidak ada teks UI baru.

### Yang dibangun
| Area | Isi |
|---|---|
| **Perbaikan** | `newRequestId()` tahan konteks tidak aman (UUID v4 dari `getRandomValues`) |
| **Uji** | `test/request-id.spec.ts` (5 uji): memakai `randomUUID` bila ada; UUID v4 sah tanpa `randomUUID`; keluaran persis untuk byte semua-0 dan semua-0xff; 16 byte diambil dari `getRandomValues` tepat sekali; 2000 id tanpa duplikat. Dengan kode lama 4 dari 5 uji gagal |

### Cek
- Web: 188/188 uji, typecheck 0 error TS, pseudo-locale `--check`, `pnpm check:tenant-rules` bersih.
- Browser, build produksi, `crypto.randomUUID` dihapus lewat skrip awal halaman (meniru `http://` biasa): **sebelum** perbaikan, daftar resep kehilangan barisnya dan halaman rincian kosong dengan error konsol `crypto.randomUUID is not a function`; **sesudah**, daftar tampil, klik baris membuka rincian, buka langsung URL rincian juga tampil, penyerahan obat berhasil (id baru diterima API), dialog "Receive goods" terbuka, tanpa error. Kontrol di konteks aman tidak berubah.

### Review independen
Subagent baru meninjau diff dan uji (tanpa kesimpulan saya). Vonis: setujui, tanpa temuan yang menghalangi.
- **Terkonfirmasi benar:** 100.000 id cadangan lolos `z.string().uuid()` milik API (termasuk byte semua-0 dan semua-0xff); `getRandomValues` memang tersedia di konteks tidak aman (hanya `crypto.subtle` dan `randomUUID` yang dibatasi); semua pemanggil membuat ulang id seperti dulu dan API hanya memakainya sebagai kunci (`UNIQUE (organization_id, request_id)`), jadi semantik idempotensi tidak berubah; tidak ada API konteks-aman lain yang tak terjaga saat halaman dibangun (clipboard, sidik jari, unduhan, PWA semuanya sudah dibungkus atau dilewati).
- **Kelemahan di uji (benar, diperbaiki):** uji cadangan hanya memeriksa bentuk, jadi tetap lulus bila fungsi memakai `randomUUID` Node atau `Math.random`. Kini ada uji keluaran persis (`00000000-0000-4000-8000-000000000000`, `ffffffff-ffff-4fff-bfff-ffffffffffff`) dan uji `vi.fn` bahwa 16 byte diambil dari `getRandomValues` tepat sekali. Mutan "ambil byte dari `node:crypto`" kini gagal di 2 uji. Uji kini 5, web 188/188.
- **Nit, tidak diubah:** `newIdempotencyKey` (tagihan) memakai `Math.random` di `http://` dan punya generator sendiri; bisa dipakai bersama `newRequestId` kelak. Komentar di `useBilling.ts:253` terletak di atas fungsi yang salah (sudah ada sebelumnya).

### Batasan yang dicatat (server http, bukan cacat baru)
- **Sidik jari perangkat** (`useFingerprint.ts`, sinyal penyalahgunaan hpm AC-2) memakai `crypto.subtle`, yang tidak ada di `http://`: fungsinya mengembalikan `undefined`, pendaftaran tetap jalan, tetapi sinyal "perangkat sama" tidak pernah aktif di server development. Jangan menguji aturan itu di sana.
- **Tombol salin** (password sementara, kode klinik, kode pemulihan) diam saja di `http://` karena `navigator.clipboard` tidak ada; kolomnya tetap bisa diseleksi. Paling terasa untuk kode pemulihan MFA, yang kini `off`.
- Uji web memakai vitest tanpa browser, jadi tidak ada uji otomatis bahwa layar tampil di `http://`; `localhost` dianggap konteks aman sehingga menyembunyikan cacat ini. Cek browser memakai penghapusan `crypto.randomUUID` lewat skrip awal halaman, atau alamat IP LAN.

### Belum termasuk
- Belum dicoba di server Anda: perilakunya direproduksi dengan meniru konteks tidak aman di browser uji. Di server yang sama, daftar resep Anda *tampil* sebelum perbaikan (dugaan: tab/versi yang berbeda), jadi konfirmasi akhir ada pada Anda setelah `update.sh`.
- Tombol aksi di tab *Adjustments & counts* tidak diklik di uji browser; dialognya hanya terbukti terpasang tanpa error.

## 0p. Dokumen proses bisnis yang sudah ada di aplikasi — 8 Nov

**Permintaan PO (Firman, 8 Nov):** "buatkan proses business yg sekarang sudah ada di aplikasi".

Keputusan yang saya ambil dan bisa diubah:
- Ditulis sebagai dokumen repo `docs/Proses-Bisnis-UCMS.md` (bahasa Indonesia, diagram Mermaid yang tampil di GitHub), di samping dokumen proyek lain, dan ditautkan di `CLAUDE.md` §2 agar diperbarui setiap kali sebuah irisan mengubah proses.
- Isinya hanya yang **sudah dibangun** (dicek terhadap kode: status dan transisi diambil dari guard database), bukan rencana BRD; yang belum ada dikumpulkan di §15 dokumen itu.

### Yang dibangun
| Area | Isi |
|---|---|
| **Diagram** | 11 diagram Mermaid, termasuk alur lintas peran (swimlane); semua dirender tanpa error dengan Mermaid 11; versi PNG di `docs/diagrams/` (01–11) |
| **Dokumen** | 15 bagian: gambaran besar + peran bawaan, onboarding klinik, penyiapan & data master, pendaftaran pasien, janji temu, antrean, pemeriksaan klinis, resep, farmasi & stok, kasir, penjamin & klaim, dasbor & laporan, audit & akses darurat & keamanan, proses platform, yang belum ada |

### Belum termasuk
- Tidak ada perubahan kode; tidak ada uji baru.

## 0o. Data master sintetis untuk server development — 7 Nov

**Permintaan PO (Firman, 7 Nov):** "buatkan semua data data master secara sintetis dan langsung masukan ke database".

Keputusan yang saya ambil dan bisa diubah:
- **Lewat API, bukan SQL langsung.** Skrip masuk sebagai Clinic Administrator dan memakai jalur yang sama dengan layar dan impor master data (FR-ADM-016): isolasi tenant (RLS), validasi, guard database, dan jejak audit tetap berlaku. Menulis SQL langsung akan melewati semua itu (dan audit), jadi tidak dipakai.
- **Bentuknya skrip yang bisa dijalankan ulang**, bukan data yang sekali dimasukkan: database VPS tidak terjangkau dari sesi saya, dan skrip yang sama bisa dipakai untuk klinik lain/klinik baru. Jalankan ulang hanya menambah yang belum ada (e-mail, kode, nama obat, pasien dengan nama + tanggal lahir yang sama dilewati; pasien dicek dengan pemeriksa duplikat impor itu sendiri).
- **Isi Indonesia, mata uang IDR** (harga indikatif dalam rupiah); skrip menolak klinik dengan mata uang lain kecuali `--any-currency`.
- **Semua fiktif:** nama, nomor SIP, penjamin ("(fiktif)"), telepon, alamat; e-mail memakai domain cadangan `.example` sehingga e-mail undangan tidak sampai ke siapa pun. Tanpa NIK (NIK acak bisa kebetulan milik orang sungguhan).
- **Stok awal hanya dengan `--with-stock`:** penerimaan barang adalah ledger stok yang permanen (tidak bisa dihapus), jadi tidak otomatis. Diterima sebagai apoteker sintetis (izin `pharmacy.stock` tidak dimiliki admin).
- Semua akun staf baru memakai satu password (`UCMS_SEED_STAFF_PASSWORD`, atau acak dan dicetak **sebelum** akun pertama dibuat).
- **Pengaman server produksi:** skrip menolak server yang ToS/DPA-nya sudah final (`LEGAL_ALLOW_DRAFT=off`); hanya server development yang menerima draf.
- Bidan memakai role `doctor` (boleh menandatangani kunjungan ANC) dan mendapat jadwal; telepon diawali `+62 000` (tidak bisa dihubungi); domain e-mail staf wajib domain cadangan.

### Yang dibangun
| Area | Isi |
|---|---|
| **Skrip** | `scripts/seed-master-data.mjs` (Node 22, tanpa dependensi) + `scripts/seed-master-data/data.mjs` (dataset + PRNG ber-seed). Opsi: `--new-clinic` (daftar klinik baru, isi profil, selesaikan wizard) atau `--clinic <slug>`, `--patients`, `--with-stock`, `--seed`, `--email-domain`, `--dry-run` |
| **Data** | 15 akun staf (4 dokter termasuk 1 dokter gigi, 3 perawat, 1 bidan, apoteker + asisten, 2 pendaftaran, 2 kasir, 1 manajer) dengan password diganti dari password sementara · 9 praktisi terdaftar (SIP fiktif) · 21 sesi jadwal mingguan (dokter + bidan) · 20 diagnosis ICD-10 favorit per dokter · 42 layanan + harga umum · 6 penjamin + kontrak + 2 daftar harga penjamin (84 tarif) · 69 obat & BMHP + harga · 200 pasien (bawaan), ±30 % terdaftar pada penjamin · opsional stok awal 69 item |
| **Dokumen** | `README.md` (Synthetic master data), `deploy/vps/README.md` (menjalankan di server dengan kontainer Node sekali pakai) |

Diuji pada API lokal (PostgreSQL 16, `MFA=off`, daftar tanpa e-mail): klinik baru penuh dalam ±12 detik (500 pasien + stok), jalankan ulang tidak menambah apa pun (termasuk penerimaan stok: request id tetap per site), `--dry-run` tidak mengubah data klinik, argumen salah/tidak dikenal dan domain e-mail asli ditolak.

### Review independen
Subagent baru meninjau kedua berkas skrip (dan kode API yang dipanggil) serta menjalankannya. Temuan dan tindak lanjut:
- **Tinggi:** password sementara bisa hilang bila run berhenti di antara pembuatan akun dan penggantian password; password staf acak baru dicetak di akhir → kini tiap akun langsung diganti password-nya setelah dibuat (gagal → password sementaranya dicetak), password staf dicek dulu terhadap kebijakan, password acak dicetak sebelum akun pertama dibuat, akun sintetis yang masih berpassword sementara diberi peringatan.
- **Sedang:** tidak ada pengaman server produksi → ditolak bila ToS final; pendaftaran penjamin hanya untuk pasien baru → dipilih stabil per pasien sintetis dan dilengkapi pada run berikutnya; harga penjamin dari tabel skrip → kini dari harga umum klinik dan hanya untuk layanan sintetis; tanggal lahir ikut tahun berjalan → tahun dasar tetap 2026; parser argumen menerima salah ketik → hanya opsi yang dikenal; `MFA=on` → `--totp` dan pesan jelas untuk password sementara/pendaftaran autentikator.
- **Rendah, diperbaiki:** peringatan URL `http://` non-lokal, `read -s` di README VPS, domain e-mail hanya domain cadangan, telepon `+62 000`, validasi `--seed`, stok awal sekali saja (request id tetap), jadwal per hari dan sesi bentrok dilewati, kode penjamin tanpa beda huruf besar/kecil, ranitidin diganti lansoprazol, bidan dapat role yang boleh menandatangani.
- **Dicatat sebagai batasan:** `--dry-run` tetap mencatat login dan audit `data.import_checked`; biaya stok memakai desimal mata uang organisasi (sama dengan site kecuali site mengubahnya).

### Perbaikan setelah run pertama di VPS (7 Nov malam)
Run di klinik `klinika` berhenti di langkah pasien: klinik itu mewajibkan **nama keluarga**, sedangkan sebagian pasien sintetis bernama tunggal (impor menolak semuanya; tidak ada pasien yang masuk). Staf, praktisi, jadwal, layanan, penjamin, tarif, dan obat sudah masuk dan dilewati pada run berikutnya.
- Skrip kini membaca aturan pasien klinik (`/v1/patients/rules`): nama keluarga dan telepon yang wajib selalu diisi (diturunkan dari baris itu sendiri, jadi seed yang sama tetap menghasilkan pasien yang sama); bila klinik mewajibkan identitas, pasien diimpor bertanda *identity incomplete*, bukan dengan NIK karangan.
- Jadwal untuk akun yang role-nya tidak boleh menandatangani kunjungan dilewati dengan pesan, bukan menghentikan run.
- Stok awal: penerimaan yang sudah ada dikenali dari request id-nya (sebelumnya dari waktu pembuatan, keliru bila dijalankan ulang dalam hitungan detik; stok tidak pernah tercatat dua kali).
- Diuji lokal pada klinik yang mewajibkan nama keluarga + telepon + identitas: 200 pasien masuk, run ulang 0 baru. Catatan: pasien sintetis yang dibuat versi sebelum format telepon `+62 000` (hanya di uji lokal) tidak dikenali lagi; klinik di VPS belum punya pasien sintetis, jadi tidak terdampak.

### Belum termasuk
- Belum dijalankan di VPS (database VPS tidak terjangkau dari sesi ini); perintahnya ada di `deploy/vps/README.md`.
- Bukan data transaksi: kunjungan, resep, invoice, janji temu tidak dibuat.
- Daftar harga penjamin hanya untuk layanan; obat pada daftar penjamin memakai harga umum (perilaku aplikasi).
- Di server dengan `MFA=on`: admin perlu `--totp`; akun staf baru harus mendaftarkan autentikator sendiri, jadi favorit ICD-10 dan stok awal (sebagai apoteker) tidak bisa dibuat skrip.

## 0n. Menu Home bergaya dasbor — 7 Nov

**Keputusan PO (Firman, 7 Nov):** "di menu home model UI nya buat seperti ini" (tangkapan layar dasbor analitik: kartu angka berwarna, grafik tren, kartu kecil, daftar metrik).

Keputusan yang saya ambil dan bisa diubah:
- **Hanya data nyata** dari `/v1/dashboard`. Elemen contoh yang tidak punya data dilewati: radar kinerja, rentang Day/Week/Month dan 3M/6M/1Y (API hanya memberi 14–15 hari), garis target (belum ada target). Sebagai gantinya ada sakelar *Money / Visits* pada kartu aktivitas.
- **Lencana perubahan** (naik/turun) hanya muncul bila tren mendukung: **7 hari lengkap terakhir dibanding 7 hari sebelumnya** (dua minggu utuh, jadi tiap hari dalam minggu berbobot sama; klinik yang libur Minggu tidak tampak "turun" tiap Sabtu). Hari ini tidak dihitung karena masih berjalan; tidak muncul bila pembandingnya nol atau minggu terbaru negatif (net invoiced bisa negatif setelah pembatalan). Arah ditandai panah, tanda (dari `Intl`, bukan kode), dan kalimat yang menyebut periodenya untuk pembaca layar; satu baris legenda di atas blok menjelaskan lencana secara kasatmata.
- **Perubahan kecil di API (satu-satunya):** `TREND_DAYS` 14 → 15 di `apps/api/src/reports/dashboard.ts` agar tersedia dua minggu utuh ditambah hari ini; asersi panjang tren di `reports-flow.spec.ts` ikut diubah. Web tetap menggambar 14 hari terakhir.
- **Warna kartu:** biru, sian, hijau, dan ungu untuk angka biasa; kuning dan merah hanya untuk peringatan (stok rendah, bagan belum ditandatangani, batch kedaluwarsa). Nilai warna ada di tema (`tone-*`), kontrasnya diuji.
- Bagian per peran (front desk, klinis, farmasi, kasir) tetap ada dan tetap membuka daftar kerjanya; hanya tampilannya menjadi kartu berwarna dengan ikon. Peran tanpa data keuangan tidak melihat blok analitik.
- Keadaan kosong: tanpa aktivitas 14 hari, grafik diganti pesan; deret yang semuanya nol tidak menggambar garis tren; deret datar tidak diberi isi area.
- **Temuan (sudah ada sebelumnya, perlu keputusan PO):** Vuetify 4 **tidak lagi punya kelas tipografi lama** (`text-h5`, `text-h6`, `text-subtitle-1`, `text-body-2`, `text-caption`, ...). Aplikasi memakainya **lebih dari 300 kali** di `pages/`, `components/`, dan `layouts/`, jadi semuanya tidak berefek dan teks jatuh ke ukuran dasar (angka besar tampil sekecil teks biasa, keterangan tidak mengecil). Halaman Home memakai kelas bawaan Vuetify 4 (`text-headline-small`, `text-body-small`, ...). Saya **tidak** mengubah seluruh aplikasi karena akan mengubah tampilan semua layar, termasuk judul kartu yang kini 18 px. Pilihan: lapisan kompatibilitas di `main.scss` yang memetakan kelas lama ke ukuran lama, atau migrasi bertahap per halaman.

### Yang dibangun
| Area | Isi |
|---|---|
| **Halaman** | `pages/index.vue`: blok analitik untuk peran keuangan (kartu aktivitas + sakelar, dua kartu "hari ini", piutang pasien/penjamin, empat kartu bulan), bagian per peran sebagai kartu bertint; semua tautan, `data-testid`, pemilih situs, dan penyegaran 60 detik dipertahankan |
| **Komponen** | `components/home/KpiCard.vue`, `MetricCard.vue`, `DeltaBadge.vue`, `Sparkline.vue` |
| **Logika murni** | `utils/home-metrics.ts` (`trendDelta`, `deltaParts`, `owedSplit`, geometri sparkline, `hasSignal`, `isFlat`), 20 uji di `test/home-metrics.spec.ts`, termasuk klinik yang libur Minggu dan pemisahan piutang tanpa NaN |
| **Tema** | Token `tone-blue/cyan/green/violet/amber/red` (+ `-surface`) di kedua tema; `test/theme-contrast.spec.ts` kini 50 uji, termasuk ink di atas tint, label 85 %, chip ikon, dan lencana di atas kartu bertint |
| **i18n** | `dashboard.activity.*`, `kpi.*`, `mini.*`, `owed.*`, `delta.*`; `pseudo.json` dibangkitkan ulang |

### Cek browser
Klinik demo diselesaikan wizard setupnya (status `configured`) agar `/` tidak dialihkan ke `/setup`. Diuji dengan (a) API asli berdata kosong dan (b) respons `/v1/dashboard` sintetis yang disisipkan **hanya di browser uji** (tidak ada di repo), pada mode terang dan gelap, 1440 / 1024 / 390 px, serta pseudo-locale 1024 px; juga peran dokter saja, kasir saja, dan tanpa data. Tanpa error konsol, tanpa overflow horizontal, tanpa teks `NaN`/`undefined`.

### Review independen
Subagent baru (tanpa kesimpulan saya) mereview commit Home: 11 temuan, semuanya diperiksa ulang; angka, satuan, tautan, izin, `data-testid`, pemilih situs, penyegaran 60 detik sama dengan halaman lama, dan uji kontras dinyatakan benar.
1. **Lencana bias hari dalam seminggu** (benar, terkonfirmasi lewat simulasi: Sabtu −16,7 % merah, Minggu +20 % hijau tanpa perubahan nyata): jendela 6 hari tidak berisi hari yang sama. Diperbaiki: 7 lawan 7 (butuh 15 titik, API `TREND_DAYS` 15), dengan uji klinik yang libur Minggu untuk ketujuh kemungkinan "hari ini".
2. **Empat angka kartu aktivitas tidak berkata "hari ini"** (benar): ditambah keterangan "Today" di atas baris angka.
3. **Lencana tak menyebut periodenya** (benar): kalimat kini menyebut "7 hari lengkap terakhir dibanding 7 sebelumnya", dan satu baris legenda kasatmata ada di atas blok.
4. **Sakelar Money/Visits tanpa status** (benar): `role="group"`, `aria-pressed` pada tiap tombol, `color="primary"`; terbukti di browser.
5. **Urutan baca kartu KPI** (benar): lencana dipindah ke akhir DOM dan diletakkan di kanan atas dengan CSS; nama tautan kini dimulai dari angka.
6. **Sisa kelas Vuetify 3** (benar): pemilih hover `.text-h5` diganti `.text-headline-small`; kelas mati pada `h1` dihapus.
7. **Bar piutang bergantung pada rona** (benar: biru dan ungu hampir sama terang): persentase ditambahkan di legenda dan ada celah 2 px di antara segmen.
8. **Tanda +/− ditulis di kode** (benar): kini dari `Intl` (`signDisplay`).
9. **`ml-n2` bukan properti logis** (benar): `ms-n2`.
10. **Kartu "hari ini" terlalu sempit di 390 px** (dugaan, masuk akal): basis 150 → 200 px agar bertumpuk di ponsel.
11. **Persentase dari angka negatif** (benar): `trendDelta` tidak mengklaim apa pun bila minggu terbaru negatif.
Uji yang kurang juga ditambah: keseimbangan hari dalam seminggu, batas tepat 14 versus 15 nilai, `deltaParts` (pembulatan ke 0, `goodWhen`), dan `owedSplit` (nol, sisi negatif, jumlah persen 100).

### Belum termasuk
- Safari/Firefox dan pembaca layar belum dicek.
- Angka yang dilihat adalah data kosong dan data sintetis; belum dengan data klinik nyata yang banyak.
- Suite API penuh tidak dijalankan ulang; yang dijalankan: `reports-flow.spec.ts` utuh (hanya 3 uji format IDR lama yang merah) dan typecheck API. CI API masih merah pada 4 uji format IDR yang sudah ada sebelumnya.

## 0m. `main` jadi branch utama; server selalu mengikuti `main` — 7 Nov

**Keputusan PO (Firman, 7 Nov):** "jadikan branch main jadi branch utama dan selalu pull dari branch main".

Latar: PR UI (0l) dibuat bertumpuk di atas branch PR lama yang sudah ter-merge, lalu ter-merge *ke branch itu* dan tidak pernah sampai ke `main`; VPS yang mengikuti `main` tetap menampilkan UI lama. Itu kesalahan saya (basis PR tidak dicek ulang).

Keputusan yang saya ambil dan bisa diubah:
- Branch utama GitHub sudah `main` (dicek); tidak ada yang diubah di setelan repo.
- Aturan kerja ditulis di `CLAUDE.md` §9: semua PR menuju `main`, mulai dari `main` terbaru, tidak menumpuk PR di branch fitur, branch yang sudah ter-merge tidak dipakai lagi, dan merge ke `main` menunggu Firman.
- `deploy/vps/update.sh`: satu perintah untuk server (pindah ke `main`, `git pull --ff-only`, `deploy.sh`); menolak bila bukan checkout git atau `main` lokal menyimpang.

### Yang dibangun
| Area | Isi |
|---|---|
| **Skrip** | `deploy/vps/update.sh`; diuji pada repo sementara: dari branch fitur pindah ke `main`, flag diteruskan ke `deploy.sh`, `main` lokal yang menyimpang ditolak, folder non-git diberi pesan jelas |
| **Dokumen** | `CLAUDE.md` §3, §7, §9; Runbook §8; `deploy/vps/README.md` (Updating) |

### Belum termasuk
- Proteksi branch di GitHub (wajib PR sebelum masuk `main`, hapus otomatis branch setelah merge) adalah setelan pemilik repo: Settings → Branches / General; belum diaktifkan.
- `update.sh` belum dicoba di VPS sungguhan (hanya pada repo sementara).

## 0l. Tampilan baru bergaya Conca di aplikasi web — 7 Nov

**Keputusan PO (Firman, 7 Nov):** tampilan UI mengikuti gaya referensi "Conca" (template admin Bootstrap); mockup HTML ditinjau dahulu (`docs/design/ucms-conca-mockup.html`, PR 2), lalu "ok untuk diterapkan sekarang". Semua bagian gaya diikuti: warna/font/kartu, sidebar bergrup + topbar, gaya form, mode gelap. Perubahan UI berada di branch dan PR terpisah dari MFA.

Keputusan yang saya ambil dan bisa diubah:
- Conca adalah template berbayar: tampilannya **dibuat ulang dari nol** di Vuetify (token warna, CSS, ikon sendiri); tidak ada kode atau aset template di repo.
- Susunan layar Encounter (OD-21, Patient Shell + gerbang alergi) **tidak diubah**; hanya warna dan font yang ikut tema. Rail yang melipat saat pasien dibuka tetap bekerja.
- Menu dikelompokkan: tanpa label (Home, Setup), *Front desk*, *Clinic*, *Settings*. Pengelompokan ini saya tentukan; mudah diubah di `layouts/default.vue`.
- Kolom pencarian pasien di topbar menyerahkan teks ke `/patients?q=`; halaman daftar pasien yang sudah terbuka mengikuti perubahan `q`.
- Font Inter **dibundel** (`@fontsource-variable/inter`), bukan dimuat dari CDN, supaya jaringan klinik tidak perlu akses font eksternal dan PWA tetap bisa offline.
- Select, textarea, autocomplete, dan combobox kini memakai gaya field yang sama dengan text field (dulu varian *filled* bawaan Vuetify).
- Tombol tidak lagi memakai bayangan (`elevation 0`); kartu memakai bayangan tipis (terang) atau tanpa bayangan (gelap).
- **Mode gelap kini bisa dipakai** (tombol di topbar, tersimpan per browser). Bawaannya **terang** dan pengaturan sistem **tidak** diikuti, supaya tidak ada yang masuk ke mode gelap tanpa sengaja di layar yang belum dicek dalam gelap; mengikuti sistem lagi cukup mengubah satu fungsi (`resolveColorMode`). Token warna klinis diberi nilai gelap sendiri karena nilai lama tidak terbaca di latar gelap (merah alergi ±2,3:1). Lembar cetak tetap terang.
- Nilai warna sedikit digeser dari referensi supaya lolos AA: indigo terang `#5842F2` (referensi `#5F4AFE`), indigo gelap `#9A8CFF`, success terang, info terang, serta amber dan abnormal klinis terang dibuat sedikit lebih gelap (amber lama hanya 3,5:1; teks putih pada chip amber kini terbaca).
- OD-20 (Sneat disisipkan nanti) tidak dikerjakan; tema ini dibuat langsung di Vuetify. **Perlu keputusan PO:** apakah rencana Sneat masih berlaku.

### Yang dibangun
| Area | Isi |
|---|---|
| **Tema** | `theme/ucms-theme.ts` (indigo, abu muda, nilai gelap untuk 12 token klinis), `theme/color-mode.ts` (pilihan terang/gelap, murni dan teruji), `assets/styles/` (kartu 16 px, balok aksen judul kartu, field lembut, gaya menu), `plugins/vuetify.ts` (default komponen) |
| **Shell** | `layouts/default.vue` (sidebar bergrup, pil halaman aktif berdasarkan awalan path terpanjang, rail, drawer di layar sempit, topbar 60 px + pencarian pasien), `components/BrandMark.vue`, `components/ThemeToggle.vue`, `composables/useColorMode.ts`; layout auth, platform, dan cetak mengikuti |
| **i18n** | Kunci baru `nav.groups.*`, `nav.main`, `nav.toggle`, `nav.searchPlaceholder`, `notifications.title`, `theme.*`; `pseudo.json` dibangkitkan ulang |
| **Uji** | `test/theme-contrast.spec.ts` (24 uji): kontras AA untuk teks merek/status di atas kartu, halaman, dan isi *tonal* sendiri; merek di atas band pasien; semua token klinis sebagai teks; token alergi dan amber di atas permukaan peringatannya; serta logika pilihan mode warna |

### Cek browser
Layar utama (login, daftar klinik, setup, pasien, detail pasien, antrean, janji temu, kasir, laporan, pengguna, peran, akun, login platform) di mode terang dan gelap pada 1440 px, 1024 px, dan 390 px: tanpa error konsol dan tanpa overflow horizontal. Pseudo-locale pada 1024 px tanpa overflow. Tombol tema bertahan setelah muat ulang; mode gelap sistem dihormati pada kunjungan pertama. Pencarian dari topbar diuji dari halaman lain dan dari halaman daftar pasien (termasuk mengulang pencarian yang sama setelah kotak di halaman diubah, dan mengetik cepat).

### Review independen
Subagent baru (tanpa kesimpulan saya) mereview commit penerapan: 8 temuan, semuanya diperiksa ulang dan dikerjakan.
1. **Cetak A4 rusak** (benar, terkonfirmasi): perubahan spesifisitas `.print-bg .sheet` membuat aturan `@media print .sheet` kalah, jadi margin 16 mm dan lebar 210 mm ikut tercetak. Diperbaiki dengan `.sheet` biasa (CSS Vuetify berada dalam *layer*, jadi aturan kita tetap menang). Dibuktikan dengan emulasi media cetak: A4 mengikuti aturan cetak, A5 148 mm, 80 mm tetap.
2. **Pencarian topbar bisa tak berefek** (benar): URL tidak mengikuti kotak di halaman pasien. Kini URL mengikuti kotak (dalam debounce yang sama, `replace`), ada penjaga agar gema URL tidak menimpa ketikan, dan kotak topbar dikosongkan setelah menyerahkan teks.
3. **Tombol akun tanpa nama di bawah 600 px** (benar): ditambah `aria-label`.
4. **Fokus keyboard tak terlihat di pil menu aktif** (benar): ditambah cincin fokus 2 px; dibuktikan dengan menavigasi ke item aktif lewat panah.
5. **Tombol tema memakai label berubah dan `aria-pressed` sekaligus** (benar): `aria-pressed` dihapus; label menyebut aksi.
6. **Uji kontras kurang lengkap** (benar, dan ada nilai di bawah 4,5:1): primer gelap di atas band pasien 4,30; primer gelap dan success terang di atas isi *tonal*; amber klinis terang 3,46. Token disesuaikan dan uji diperluas (lihat keputusan warna di atas).
7. **Kolom pencarian topbar tanpa CSS** (benar): ditambah lebar fleksibel dengan batas 420 px.
8. **Gelap mengikuti sistem** (setuju): bawaan dijadikan terang (lihat keputusan di atas).
Cacat tambahan yang saya temukan sendiri saat memverifikasi perbaikan: jarak ikon yang lebih rapat membuat huruf judul menu mengintip di rail; dibatasi hanya untuk sidebar penuh.

### Belum termasuk
- Safari/Firefox, pembaca layar, dan cetak sungguhan belum dicek; layar cetak diuji lewat halaman uji sementara (lembar putih di mode gelap).
- Layar dengan data banyak (laporan berisi angka, faktur, resep) hanya dilihat dalam keadaan kosong atau data contoh.
- Suite API tidak dijalankan ulang: tidak ada perubahan API dalam commit ini.
- Susunan baris "Clinic ID" di halaman setup pada 390 px sempit (sudah demikian sebelum perubahan ini).

## 0k. Verifikasi dua langkah (MFA) dimatikan di server development — 4 Nov

**Keputusan PO (Firman, 4 Nov):** fungsi MFA **dihilangkan dahulu** selama pengembangan.

Keputusan yang saya ambil dan bisa diubah:
- Sakelar `MFA` (`on`/`off`), pola yang sama dengan `DATA_EXPORT`: bawaan aplikasi `on`; kit VPS mengisi `off`. Dimatikan lewat sakelar, **bukan dihapus**: kode, tabel, rahasia authenticator, kode pemulihan, dan pengaturan MFA per peran tetap ada, sehingga `MFA=on` memulihkan semuanya.
- Saat `off`: login (klinik dan staf platform) cukup sandi, bahkan untuk akun yang sudah mendaftarkan authenticator; tidak ada yang dipaksa mendaftar; langkah kode dan pendaftaran dijawab 404 `FEATURE_OFF`; wizard setup tidak lagi mensyaratkan MFA; sesi staf platform dianggap terverifikasi.
- UI menyembunyikan MFA (akun saya, pengguna, peran, setup, staf platform) lewat `features.mfa` di `/v1/auth/me` dan `/v1/platform/auth/me`.
- Log API memberi peringatan setiap start selama `off`. **Wajib kembali `on` sebelum klinik sungguhan memakai server.**

### Yang dibangun
| Area | Isi |
|---|---|
| **API** | `MFA` di `config/env.ts` + `mfaEnabled()`; `auth.service` (login, langkah kode, pendaftaran), `session.service` (`mfaEnrollmentRequired`), `platform-auth.service`, `tenant-scope.guard` (gerbang staf platform), `onboarding.service` (blocker `mfa`) |
| **Web** | `features.mfa` di `useAuth` / `usePlatformAuth`; menu, kolom, saklar, dan aksi MFA disembunyikan saat `off` |
| **Deploy** | `MFA` di `.env.example`, `deploy/vps/.env.example` (`off`), `compose.yml`; langkah di Runbook §8 dan §10 |
| **Uji** | `test/auth/mfa-off.spec.ts` (4 uji): login hanya sandi, 404 untuk langkah kode/pendaftaran, staf platform, dan `MFA=on` meminta kode lagi |

### Belum termasuk
- Rate limit dan penguncian akun karena kode MFA salah hanya relevan saat `on`.
- Review independen (subagent) belum dijalankan untuk perubahan ini.

## 0j. Daftar klinik tanpa konfirmasi e-mail (server development) — 26 Okt

**Keputusan PO (Firman, 26 Okt):** konfirmasi e-mail saat pendaftaran klinik **dilewati dahulu** selama pengembangan.

Keputusan yang saya ambil dan bisa diubah:
- Sakelar `SIGNUP_EMAIL_VERIFICATION`: bawaan aplikasi `on`; kit VPS (`deploy/vps/.env.example`) mengisi `off`. Saat `off`, formulir daftar langsung menjalankan pemeriksaan anti-penyalahgunaan yang sama dengan langkah verifikasi, lalu klinik dibuat dan admin langsung masuk (MFA → wizard), atau pendaftaran ditahan untuk ditinjau.
- Tanpa e-mail, **sandi** yang membuktikan siapa yang mendaftar. Pendaftaran yang sudah menunggu untuk alamat itu hanya bisa dilanjutkan dengan sandi yang dipilih saat itu.
- Pada mode ini: **satu klinik per alamat per 24 jam**; alamat yang pernah ditolak peninjau selalu ditahan lagi.
- **Wajib kembali `on` + SMTP sebelum klinik sungguhan memakai server.**

### Yang dibangun
| Area | Isi |
|---|---|
| **API** | `POST /v1/signup` saat `off`: 201 + cookie sesi, atau 202 *held*; tidak pernah "tautan terkirim". Pendaftaran untuk satu alamat diproses berurutan (advisory lock); hash dan cek sandi di luar transaksi. Sandi salah dihitung dan diaudit (`signup.verify_failed`); **5 kali → terkunci** (409 `SIGNUP_LOCKED`, tautan e-mail lamanya ikut mati). Klinik untuk alamat yang sama dalam 24 jam → 409 `SIGNUP_ALREADY_PROVISIONED`. Alamat yang pernah ditolak → *held* dengan sinyal `previously_rejected`. Batas baru **10 pendaftaran per alamat per jam** (`SIGNUP_RL_EMAIL`, juga saat `on`). `/v1/signup/resend` tidak mengirim apa pun. Audit jujur: `signup.verification_skipped`, sesi `via: signup_unverified`; e-mail "terima kasih telah mengonfirmasi" tidak dikirim ke alamat yang belum dikonfirmasi. Peringatan di log setiap API start selama `off` |
| **Web** | Teks halaman daftar mengikuti mode (tanpa janji tautan konfirmasi); Enter/klik ganda = satu request; pesan untuk setiap penolakan; `/platform/signups` menandai *E-mail not confirmed* |
| **Kit VPS** | `.env.example`: `SIGNUP_EMAIL_VERIFICATION=off` + catatan agar akses dibatasi lewat `UCMS_ALLOW_FROM` bila bisa; README bagian *The first clinic*; runbook `Runbook-Deploy-VPS.md` langkah 6 dan 8 |

### Review independen
**Tidak ada temuan berat**; jalur `on` tanpa regresi. 2 sedang + 5 rendah, semua ditutup dan diuji.

| Temuan | Perbaikan |
|---|---|
| **Sedang:** melanjutkan pendaftaran yang menunggu = tebak sandi tanpa batas dan tanpa audit; cek sandi (argon2) di dalam transaksi berkunci menahan koneksi DB | Dihitung, diaudit, terkunci setelah 5; batas per alamat; cek sandi sebelum transaksi |
| **Sedang:** kirim ulang setelah berhasil membuat **klinik kedua** (juga saat balapan dengan rilis/penolakan oleh peninjau) | Satu klinik per alamat per 24 jam; urutan per alamat; alamat yang ditolak → ditahan |
| Dua kirim bersamaan kadang menjawab "tautan terkirim" padahal tidak ada e-mail; formulir bisa terkirim dua kali dengan Enter | Mode `off` tidak pernah menjawab `verification_sent`; penjaga di formulir. Balapan diulang 30× tanpa klinik ganda |
| Penolakan di antara penerimaan dan provisioning menjawab "provisioned" dengan slug kosong (juga di jalur verifikasi dan rilis) | 409 `SIGNUP_CLOSED` |
| Audit dan teks mengaku e-mail sudah dikonfirmasi | Sesi `signup_unverified`; e-mail *held* tidak dikirim; teks halaman; penanda di halaman tinjauan |
| `/resend` tetap mengirim tautan | Tidak mengirim, jawaban sama |
| Kit mengisi `off` dengan server terbuka, tanpa peringatan | Peringatan di log setiap start; catatan di `.env.example`, README, runbook |

---

## 0i. Ekspor data penuh dimatikan · VPS: IP dulu, lalu domain lewat Traefik — 26 Okt

**Keputusan PO (Firman, 26 Okt):**
- Fitur **ekspor data dihilangkan dahulu**.
- VPS memakai **domain sendiri lewat Traefik**; **saat ini masih memakai IP**.

Keputusan yang saya ambil dan bisa diubah:
- Ekspor **dimatikan dengan sakelar**, tidak dihapus: `DATA_EXPORT` (bawaan `off`). Kode dan ujinya tetap (uji menjalankannya dengan `on`), jadi fitur kembali dengan satu baris di `.env`. Ekspor laporan (CSV/XLSX/PDF) dan ekspor jejak audit **tidak** terpengaruh.
- **Catatan:** ekspor penuh adalah fungsi P0 dan satu-satunya jaminan BR-026 bahwa data klinik tidak terkunci — **harus dinyalakan lagi sebelum rilis publik**.
- Traefik diasumsikan **di server lain** (traefiksvr) yang memegang HTTPS dan meneruskan ke `http://<IP VPS>:8080`. Bila Traefik ternyata di VPS yang sama, konfigurasinya berbeda (label Docker).

### Yang dibangun
| Area | Isi |
|---|---|
| **Ekspor off** | `DATA_EXPORT=off`: hook paling awal di API menjawab **404 `FEATURE_OFF`** sebelum cek sesi, izin, dan validasi (seolah rutenya tidak ada); `GET /v1/auth/me` membawa `features.dataExport`, jadi menu *Export all data* tidak tampil dan halamannya (bila dibuka lewat alamat) menyatakan belum tersedia. Izin `data.export` tetap ada di editor peran |
| **Tiga setup di `.env`** | **(1) sekarang: IP** — HTTP biasa di port 8080, mode development (tanpa HTTPS cookie tidak bisa *Secure*), **khusus uji, tanpa data pasien sungguhan**; **(2) nanti: domain lewat Traefik** — Traefik memegang HTTPS, mode production, port 8080 hanya menerima Traefik; (3) domain langsung dengan HTTPS milik Caddy. Pindah (1) → (2) hanya mengubah nilai `.env` lalu `bash deploy.sh --no-build`; data tetap |
| **Port** | Setup (1)/(2) membuka **satu port** saja (`compose.behind-proxy.yml`, dipilih lewat `COMPOSE_FILE` di `.env`; butuh Docker Compose 2.24.4+) |
| **Pembatas akses** | `UCMS_ALLOW_FROM`: Caddy memutus koneksi yang bukan dari Traefik — dicek di dalam proxy karena **port yang dibuka Docker melewati `ufw`**. `UCMS_TRUSTED_PROXIES`: hanya `X-Forwarded-For` dari Traefik yang dipercaya; di setup (1)/(3) **tidak ada** (klien tidak bisa memalsukan IP-nya) |
| **Traefik** | `deploy/vps/traefik/ucms.yml` (file provider) untuk ditaruh di server Traefik: router https + redirect http→https, health check `/health`. Isi domain, IP VPS, dan nama `entryPoints`/`certResolver` sesuai Traefik Anda |
| **Skrip** | `lib.sh`: `.env` dibaca **tanpa dijalankan sebagai shell** (nilai berisi `< > & $ ;` aman). `deploy.sh` memvalidasi konfigurasi Caddy **sebelum** mengganti apa pun — nilai salah ditolak, bukan proxy yang restart terus |

Diuji di workspace: **setup (1)** — daftar, sesi tanpa *Secure*, aplikasi jalan di `http://<ip>:8080`, IP palsu di `X-Forwarded-For` tidak tercatat; **setup (2)** dengan **Traefik v3.5 sungguhan** — HTTPS + redirect, cookie *Secure*, jejak audit mencatat IP klien (bukan IP proxy), `X-Forwarded-For` palsu dibuang, koneksi langsung ke 8080 diputus, impor lewat kedua proxy, code set termuat oleh job deploy, ekspor 404 dan tanpa menu; nilai `UCMS_ALLOW_FROM` yang salah ditolak `deploy.sh`; backup + latihan restore dengan pembaca `.env` baru.

### Review independen
**Tidak ada temuan berat**; ekspor benar-benar tertutup saat off. **8 temuan** (3 sedang), semua ditutup.

| Temuan | Perbaikan |
|---|---|
| **Sedang:** contoh `MAIL_FROM=UCMS <no-reply@…>` memecah semua skrip yang membaca `.env` (bash membaca `<` sebagai redirect) | `lib.sh` membaca `.env` tanpa menjalankannya; contoh diberi tanda kutip |
| **Sedang:** setup (1)/(3) mempercayai `X-Forwarded-For` dari rentang privat — lewat proxy Docker, klien bisa memalsukan IP (melewati batas login/MFA/daftar per IP, memalsukan IP di audit) | Bawaan: tidak ada yang dipercaya (`127.0.0.1/32`); setup (2): hanya IP Traefik. Diuji: IP palsu tidak tercatat |
| **Sedang:** README tidak menyebut bahwa **jalur Traefik → VPS adalah HTTP biasa** (sandi, cookie, data klinis tidak terenkripsi di antara dua server) | Dicatat jelas di README, `.env.example`, dan `traefik/ucms.yml`: **sebelum data pasien sungguhan, pakai jaringan privat atau terowongan WireGuard** antar-server (atau platform final OD-14) |
| Editor peran menyembunyikan `data.export`, tetapi API tetap memeriksanya → admin tertentu tidak bisa menyimpan peran | Izin kembali ditampilkan |
| Saat off, ekspor menjawab 401/403/400 sebelum 404 (rutenya ketahuan ada) | Hook paling awal: 404 untuk siapa pun |
| `UCMS_ALLOW_FROM` salah format → Caddy restart terus, `deploy.sh` tetap bilang "up" | Validasi sebelum deploy; format (spasi, bukan koma) didokumentasikan |
| Sandi yang diketik lewat HTTP di setup (1) terbawa ke setup (2) | README: ganti sandi staf platform/admin klinik dan `PLATFORM_API_KEY`, atau mulai dari database kosong, sebelum data sungguhan |
| Dua klaim README keliru (mode API selalu production; `X-Forwarded-Proto` dipakai API) | Dibetulkan |

### Untuk Anda, saat VPS siap
1. Di VPS: `bash init.sh`, isi IP VPS di `UCMS_PUBLIC_URL` (setup 1 sudah jadi bawaan), `bash deploy.sh`.
2. Saat domain siap: salin `deploy/vps/traefik/ucms.yml` ke folder konfigurasi dinamis Traefik di traefiksvr (isi domain, IP VPS, `entryPoints`, `certResolver`); arahkan DNS domain ke traefiksvr; di `.env` VPS pindah ke blok (2) dengan `UCMS_ALLOW_FROM` dan `UCMS_TRUSTED_PROXIES` = IP traefiksvr; `bash deploy.sh --no-build`.
3. Sebelum data pasien sungguhan: jalur Traefik → VPS lewat jaringan privat/WireGuard, `LEGAL_ALLOW_DRAFT=off`, sandi dari masa uji diganti.

---

## 0h. Code set bawaan (OD-05), lisensi dibebaskan, OD-21 resmi — 26 Okt

**Keputusan PO (Firman, 26 Okt):**
- **CLN-011:** code set **dibundel**, klinik tidak perlu impor sendiri. Yang dipilih: **ICD-10 WHO 2019** dan **ICD-10-CM 2026** (AS). ICD-9-CM tidak.
- **Lisensi dibebaskan dahulu, UCMS jalan tanpa lisensi** — berlaku untuk lisensi konten code set, lisensi praktisi, dan lisensi pemakaian UCMS.
- **OD-21 diresmikan:** arah 02 Patient Shell + gerbang pengakuan alergi dari arah 03.

Keputusan yang saya ambil dan bisa diubah:
- Code set bawaan disimpan **sekali** sebagai katalog sistem bersama (±110 ribu baris), bukan disalin per klinik — sesuai catatan cloud di Function List. Aplikasi hanya bisa membaca.
- Bawaan per klinik: **ICD-10 WHO saja**; ICD-10-CM dinyalakan di *Settings → Code sets*. Alasannya: WHO adalah edisi yang dipakai di luar AS (termasuk Indonesia); CM berisi 8× lebih banyak kode yang spesifik AS.
- Impor code set sendiri tetap ada (mis. tindakan, edisi nasional). **Tidak ada code set tindakan bawaan.**
- Teks kode berbahasa Inggris (sumber aslinya). Kata Indonesia ("demam berdarah") tidak menemukan apa pun; teks bebas tetap bisa.
- Lisensi: tidak ada kode lisensi yang dibuat atau dimatikan. UCMS memang belum punya kunci lisensi (entitlement hanya dicatat), dan penegakan lisensi praktisi sudah `off` secara bawaan. Yang berubah: halaman praktisi menampilkan lisensi kosong sebagai informasi biasa saat penegakan `off`.

### Yang dibangun (migrasi `0014_bundled_code_sets.sql`, data di `apps/api/db/codesets/`)
| Area | Isi, dan di mana ditegakkan |
|---|---|
| **Isi** | ICD-10 WHO 2019: **12.246 kode** (kategori + subkategori; bab dan blok tidak). ICD-10-CM April 2026: **98.147 kode**. Tiap kode menyimpan teks dan penanda *paling spesifik* (`leaf`). Satu file TSV gzip per set + `manifest.json` (penerbit, catatan lisensi, versi berlaku) |
| **Pemuatan** | `pnpm db:migrate` (juga job `db-migrate` di VPS dan setup uji) memuat set setelah migrasi, sebagai migrator, satu transaksi per set. Set yang sudah dimuat dengan isi sama dilewati; hanya nama, penerbit, dan catatan lisensinya yang mengikuti manifest. Isi edisi yang sudah rilis **tidak pernah ditimpa** (diagnosis menunjuk kodenya): edisi baru = versi baru, penanda *berlaku* pindah ke sana, versi lama tetap ada. ±6 detik pertama kali, sesudahnya nihil |
| **Indeks per set** | Tiap set punya indeks parsialnya sendiri: trigram GIN (kata), trigram GiST (teks terdekat, KNN), dan kode tanpa huruf besar/titik. Klinik yang hanya memakai WHO tidak pernah membaca 98 ribu baris CM |
| **Per klinik** | Konfigurasi `clinical.bundled_code_sets` (berlaku-per-tanggal, diaudit). *Settings → Code sets*: bagian **Bundled with UCMS** dengan sakelar per set (penerbit, jumlah kode, catatan lisensi) dan set impor milik klinik di bawahnya. Set yang dimatikan hilang dari pencarian, favorit, dan pengodean baru; diagnosis yang sudah tercatat tetap dengan kode, `set@versi`, dan teksnya |
| **Pencarian** | Kode persis dulu (huruf besar, titik, spasi diabaikan: `j069` = J06.9), lalu kode berawalan sama, lalu teks yang memuat semua kata (urutan bebas), teks pendek dulu; seri: kode klinik dulu, lalu urutan set klinik. Bila masih ada tempat dan yang diketik kata (bukan kode), teks terdekat untuk salah ketik (`diabtes`, `hipertensi`). Kategori (bukan tingkat paling spesifik) diberi tanda *Category*. Batas waktu 3 detik per pencarian. Terukur lewat API dengan kedua set menyala: **15–80 ms**; salah ketik kata yang ada di puluhan ribu teks CM (`subsequnt`) ±0,5 detik |
| **Diagnosis** | Kolom baru `system_code_id`; CHECK DB: tidak pernah dua sumber sekaligus, dan teks kode ada tepat bila salah satunya terisi. Kode bawaan diterima dari edisi mana pun dari set yang dinyalakan klinik (pencarian menawarkan edisi berlaku). **Koreksi mempertahankan kode yang sudah tercatat** walau setnya dimatikan sesudahnya. Set milik klinik tidak boleh memakai kunci `icd10_who`/`icd10_cm` |
| **Favorit** | Per praktisi, tabel `system_code_favourite` (RLS) di samping favorit kode klinik, satu daftar di layar. Favorit **ikut ke edisi baru** (tampil sebagai kode yang sama di edisi berlaku) |
| **Ekspor penuh** | `system_code_favourite` ikut diekspor; kolom `system_code_id` ditandai `external` di `schema.json` dan dijelaskan di README arsip (katalog bersama bukan data klinik) |
| **Web** | `/settings/code-sets` (bagian bawaan + milik klinik), daftar hasil pencarian diagnosis dengan nama set + versi dan tanda kategori, bintang favorit yang mengenali edisi lama, `/settings/practitioners` (chip lisensi lunak saat penegakan `off`). Tanpa overflow di pseudo-locale dan di 1024 px |

### Review independen
Agen terpisah me-review: **tidak ada kebocoran antar-tenant, injeksi SQL, atau jalur tulis ke tabel bersama**. **9 temuan** (1 sedang terkonfirmasi, sisanya sedang-rendah/rendah), semua ditutup dan diuji.

| Temuan | Perbaikan |
|---|---|
| **Sedang:** pencarian salah ketik memindai seluruh 110 ribu baris (±1,1 detik; kueri `!!!!` atau kata salah ketik), klinik WHO-saja ikut membaca baris CM | Indeks parsial **per set** (GIN + GiST + kode); teks terdekat lewat KNN GiST dengan LIMIT; tahap salah ketik dilewati untuk kode dan tanda baca; batas waktu 3 detik. Kini 10–80 ms (WHO-saja ±10–60 ms) |
| Edisi baru membuat favorit hilang dan kode edisi lama ditolak (404) saat diberi bintang atau dikoreksi | Favorit dipetakan ke kode yang sama di edisi berlaku; edisi lama tetap bisa dipakai; koreksi mempertahankan kode yang sudah tercatat |
| Loader mengabaikan perubahan catatan lisensi/nama di manifest (lisensi WHO nanti tidak akan tampil) | Isi sama → nama, penerbit, lisensi diperbarui |
| Dua sakelar ditekan cepat → yang kedua menimpa yang pertama | Semua sakelar terkunci selama satu perubahan disimpan; urutan set klinik dipertahankan |
| Pencarian kode dipenuhi kode tak terkait (J06.9 → Y06.9) | Tahap salah ketik tidak berjalan untuk kode |
| Teks kode bawaan boleh 1000 karakter, diagnosis hanya 500 | Batas 500 di tabel dan loader |
| Klinik bisa membuat set sendiri bernama `icd10_who@2019` (tak terbedakan di klaim/laporan) | Kunci bawaan dicadangkan (400) |
| Halaman praktisi tanpa izin baca konfigurasi menganggap penegakan `off` | Tanpa izin → tampilan hati-hati (seperti penegakan aktif) |
| `POST /diagnoses` mengembalikan `codeId: null` untuk kode bawaan, beda dengan tampilan kunjungan | Bentuk disamakan |

### Lisensi — yang dicatat
- **ICD-10 WHO dibundel untuk development dan pilot. Lisensi WHO wajib sebelum UCMS ditawarkan komersial dengan isi ini** (licensing@who.int) — gerbang rilis publik "lisensi code set bersih" di BRD §13.3. Begitu lisensi didapat, cukup ubah catatan lisensi di `manifest.json`; loader memperbaruinya.
- ICD-10-CM: domain publik.
- Lisensi praktisi opsional selama penegakan `off`. Peringatan sebelum lisensi kedaluwarsa (bagian ADM-010) **ditunda**.
- UCMS tanpa kunci lisensi; entitlement hanya dicatat (BRD OD-01 diberi catatan sementara).

### OD-21 — resmi
Arah 02 Patient Shell + gerbang pengakuan alergi, sudah terpasang sejak irisan klinis (rail menyusut, header pasien dengan pil alergi, `AllergyGate.vue`). `Arah-Design-UI-UCMS.md` kini berstatus *Diputuskan* dengan bagian §0 yang memetakan elemen ke kode. Catatan: gerbang konsultasi ditegakkan di layar; di server yang ditegakkan peninjauan alergi saat tanda tangan resep dan penyerahan obat.

Dokumen yang diperbarui: BRD v1.3 §15.2 (OD-05, OD-21 diputuskan; OD-14 sementara; catatan OD-01 dan OD-10), §4.7, UC-06, §13.3 · `Arah-Design-UI-UCMS.md` · Function List (`FR-CLN-011`).

### Belum termasuk
Code set tindakan bawaan, edisi ICD-10 nasional (impor sebagai set klinik), teks kode terjemahan, ICD-11, penegakan gerbang alergi di server saat tanda tangan kunjungan, peringatan lisensi praktisi sebelum kedaluwarsa.

---

## 0g. Server development — OD-14 sementara — 25 Okt

**Keputusan PO (Firman, 25 Okt):** aplikasi di-deploy di **VPS development pada cloud lokal**; PostgreSQL **sementara di server yang sama** dengan aplikasi. Platform cloud final (OD-14) tetap terbuka.

Yang dibangun — `deploy/vps/` (runbook: `deploy/vps/README.md`):

| Bagian | Isi |
|---|---|
| **Stack** | Docker Compose satu server: **Caddy** (HTTPS otomatis Let's Encrypt; satu alamat — `/v1/*` dan `/health` ke API, sisanya ke web), **API** (`NODE_ENV=production`, cookie Secure), **web**, **PostgreSQL 18** di jaringan internal tanpa port publik dan tanpa jalur keluar, job sekali-jalan bootstrap (role `NOSUPERUSER NOBYPASSRLS`) + migrasi di setiap deploy. Hanya port 80/443 yang dibuka. Log kontainer dirotasi 10 MB × 5 |
| **Skrip** | `init.sh` (semua sandi & kunci dibangkitkan ke `.env` mode 600), `deploy.sh` (build dari checkout, image lama disimpan `:previous`, migrasi, tunggu sehat), `rollback.sh` (kembali ke image sebelumnya; DB tidak dimundurkan — migrasi maju-saja), `backup-now.sh`, `restore-drill.sh`, `restore.sh` |
| **Backup** | Dump seluruh database tiap malam pukul 02:00 WIB (dicek bisa dibaca, checksum), simpan 14 harian + 8 mingguan. Latihan restore ke database cadangan mencetak RTO dan RPO; restore sungguhan meminta ketik `RESTORE`, membuat backup pengaman dulu, lalu restore → migrasi → nyalakan lagi |
| **Mode lain** | Di belakang reverse proxy yang sudah ada (mis. Traefik di server lain): Caddy HTTP biasa di port pilihan + IP proxy dipercaya untuk `X-Forwarded-For`. Hanya IP tanpa domain: mode development (khusus uji, tanpa data pasien sungguhan) |

Diuji ujung ke ujung di workspace: deploy baru, HTTPS lewat proxy, pendaftaran → verifikasi e-mail → MFA, impor lewat web, ekspor data penuh dialirkan lewat proxy (ZIP valid), backup, latihan restore, restore sungguhan, rollback, dan mode HTTP di belakang proxy lain. Dua bug skrip ditemukan saat uji dan diperbaiki: jalur file backup tanpa `./`, dan `docker compose exec` yang menelan input konfirmasi.

Yang perlu disiapkan di VPS: Docker Engine 24+ dengan Compose, minimal 2 vCPU / 4 GB RAM / 20 GB disk, domain dengan A record ke VPS, port 80 & 443 terbuka.

Belum dipenuhi oleh satu server (menunggu OD-14 final): deploy tanpa downtime (G-4; aplikasi restart beberapa detik), point-in-time recovery dan backup di luar server secara bawaan (G-5; RPO dump malam ≤ 24 jam — **salin `backups/` dan `.env` ke mesin lain tiap malam**), metering per klinik (G-9), halaman status.

---

## 0f. Pelengkap P0: consent, template dokumen, impor master data, ekspor data penuh (Fase 2) — 25 Okt

**Keputusan PO (Firman, 25 Okt):** "pelengkap P0" → `PAT-008` consent, `ADM-011` template dokumen, `ADM-016` impor master data, `PLT-015` ekspor data penuh.

Keputusan yang saya ambil dan bisa diubah:
- **Teks formulir consent ditulis klinik sendiri.** UCMS tidak membawa teks hukum; layar menawarkan draf saran untuk diedit. Formulir **tidak pernah diedit**: perubahan = versi baru, nomornya diberi DB. Keputusan pasien juga append-only; penarikan = keputusan baru.
- Pasien harus diberi **versi formulir yang berlaku**; keputusan atas versi lama ditolak. Consent wajib (default: pemrosesan data) **hanya ditandai** di rekam pasien — **pelayanan tidak pernah diblokir**.
- Consent pemrosesan data juga mencakup Syntechmi sebagai pemroses (perubahan cloud di BRD). Consent komunikasi menyimpan kanalnya; tidak ada kanal yang tercentang otomatis.
- Template dokumen = **konfigurasi berlaku-per-tanggal** per klinik atau per site, jadi riwayatnya = riwayat konfigurasi (ADM-017). Logo disimpan sebagai gambar kecil (PNG/JPEG/WebP, ±150 KB, diperkecil di browser; SVG ditolak).
- API cetak hanya **membaca** isian opsional (alamat pasien, diagnosis, SIP) **bila template mencetaknya**.
- Impor **membuat** data baru. Harga adalah pengecualian: harga baru berlaku sejak sekarang. Data yang sudah ada belum bisa diperbarui lewat impor.
- Impor **lisensi praktisi** hanya untuk **akun pengguna yang sudah ada** (dicocokkan e-mail), karena akun membawa peran dan hak, jadi dibuat di *Settings → Users*. Kolom lisensi yang tidak ada di file tidak diubah.
- Impor sekali jalan maksimal **5.000 baris dan 10 MB**; file yang lebih besar dipecah.
- **Ekspor data penuh** hanya untuk pemegang `data.export` (Clinic Admin), satu ekspor sekaligus per klinik, format CSV atau JSON Lines. **Arsip berisi seluruh rekam klinis**, padahal di aplikasi Clinic Admin tidak bisa membaca isi klinis. Ini sesuai BR-026 (klinik boleh membawa semua datanya), tetapi **perlu dikonfirmasi**: alternatifnya, ekspor penuh mensyaratkan juga `clinical.read`. Untuk sekarang halaman ekspor memberi peringatan.

### Yang dibangun (migrasi `0013_p0_completion.sql`)
| Area | Isi, dan di mana ditegakkan |
|---|---|
| **Consent** (FR-PAT-008) | Tiga jenis: tindakan/perawatan, penggunaan data kesehatan (`data_processing`), dihubungi (kanal SMS, e-mail, telepon, WhatsApp, pos). Formulir per jenis, berversi, append-only (`consent_form`). Keputusan (setuju / menolak / menarik; tanda tangan kertas, elektronik, lisan; oleh pasien atau wakil dengan nama + hubungan; catatan) = baris baru di `patient_consent`, terikat ke versi formulir. DB menolak: penarikan tanpa persetujuan sebelumnya, wakil tanpa nama/hubungan, kanal tanpa persetujuan komunikasi, formulir jenis lain; waktu dicap DB setelah kunci pasien. Rekam pasien menandai consent wajib yang belum ada atau versinya sudah lama. Formulir cetak dengan garis tanda tangan. Baca dan cetak tercatat |
| **Template dokumen** (FR-ADM-011) | Kop surat (logo; nama resmi atau nama klinik; alamat, telepon, e-mail, nomor izin on/off; hingga 4 baris tambahan) dan per dokumen: **resep** (umur, alamat, alergi, diagnosis, SIP; A5/A4), **kuitansi** (kasir, referensi; A5/A4/**rol 80 mm**), **invoice** (alamat pasien, pajak per tarif, instruksi pembayaran), **ringkasan kunjungan** (tanda vital, diagnosis, tindakan, rencana, resep, kontrol), masing-masing dengan judul, footer, kertas. Per klinik atau per site, berlaku-per-tanggal, riwayat tersimpan. Kop yang sama dipakai formulir consent, paket klaim, dan closing kasir. Pratinjau langsung saat mengedit |
| **Impor master data** (FR-ADM-016) | Template **.xlsx** (sheet *Data* dengan semua kolom berformat Teks + sheet *Columns* yang menjelaskan tiap kolom) atau CSV untuk **pasien** (satu kolom per tipe identifier klinik), **lisensi praktisi**, **layanan** (+ harga umum), **harga** per daftar harga, **obat & BMHP** (+ harga), **penjamin**; code set tetap lewat *Settings → Code sets*. File (CSV UTF-8 dengan `,` `;` atau tab, atau .xlsx) **dicek dulu**: setiap masalah per baris dan kolom (format, kolom wajib & aturan identifier klinik, duplikat di file dan di klinik, site/pajak/layanan/pengguna yang tidak dikenal) dan peringatan (kemungkinan pasien ganda lewat identifier, nama + tanggal lahir, atau telepon; daftar harga yang belum dipakai; file yang sama pernah diimpor). Laporan bisa diunduh CSV. **Impor = file yang sama dengan yang dicek** (SHA-256), hanya bila tanpa error dan peringatan sudah diterima, **semua atau tidak sama sekali** dalam satu transaksi. Setiap rekam diaudit seperti input tangan (dengan id impor dan nomor baris); impor tercatat di riwayat. Uang dalam satuan utama mata uang; pemisah ribuan ditolak, tidak ditebak (`150.000` ditolak). Angka panjang yang dipendekkan Excel (`3.2E+15`) ditolak |
| **Ekspor data penuh** (FR-PLT-015, BR-026) | ZIP dari **satu snapshot konsisten** (REPEATABLE READ), dialirkan tanpa ditampung di memori: satu CSV (RFC 4180; sel kosong = NULL, `""` = teks kosong; waktu ISO 8601 UTC) atau JSON Lines per tabel, `schema.json` (kolom, tipe, nullable, primary key, foreign key), `README.md`, `manifest.json`, `SHA256SUMS`. Hanya tabel ber-RLS paksa dengan kolom tenant, lewat RLS **dan** filter tenant eksplisit. Kredensial tidak ikut (hash sandi, rahasia MFA, kode pemulihan, sesi, token, antrean e-mail). Diaudit sebelum byte pertama. Satu ekspor per klinik (kunci DB, lintas instance), maks 2 per instance API; unduhan yang berhenti 60 detik dihentikan. ZIP64 bila > 4 GiB. Diverifikasi dengan Python `zipfile` dan `sha256sum -c` |
| **Web** | *Settings → Consent forms* (`/settings/consents`), kartu *Consents* + tanda di kepala rekam pasien, `/print/consent/:id`; *Settings → Documents* (`/settings/documents`: tab kop & 4 dokumen, unggah logo, pratinjau, pilihan site, riwayat); *Settings → Import data* (`/settings/import`: template, cek, laporan, terima peringatan, impor, riwayat); *Settings → Export all data* (`/settings/export`: CSV/JSON Lines, ditulis langsung ke file pilihan pengguna di Chrome/Edge). Semua halaman cetak memakai kop klinik. Tanpa overflow di pseudo-locale |

### Review independen
Agen terpisah me-review: **13 temuan**. Dua yang paling berat: file kecil yang bisa membekukan API, dan file besar yang menghabiskan memori. Semua ditutup dan diuji; satu temuan kebijakan dicatat sebagai keputusan untuk dikonfirmasi (lihat di atas).

| Temuan | Perbaikan |
|---|---|
| **Berat:** file .xlsx ratusan byte dengan tag yang tidak ditutup membekukan event loop (regex kuadratik); cukup peran Farmasi | Pembaca XML satu arah (`indexOf`, tanpa regex backtracking); 300.000 tag tak tertutup ditolak < 0,5 detik |
| **Berat:** batas 5.000 baris baru dicek setelah seluruh file diurai — CSV 10 MB berisi baris kosong membuat Node kehabisan memori; bom deflate .xlsx ±1 GB RAM | Baris dihitung saat dibaca, baris kosong tidak disimpan, berhenti di baris ke-5.001; part .xlsx maks 32 MB |
| Peran Farmasi bisa mengubah pajak obat lewat impor (jalur manual butuh `config.manage`) | Kolom harga **dan** pajak obat butuh `config.manage` |
| Klien yang berhenti membaca menahan koneksi DB dan snapshot tanpa batas; kunci ekspor hanya per proses | 60 detik tanpa data → dihentikan; `idle_in_transaction_session_timeout`; kunci advisory DB lintas instance; maks 2 ekspor per instance |
| Impor lisensi tanpa kolom lisensi menghapus lisensi yang ada (dokter tidak bisa tanda tangan bila penegakan `block`) | Hanya kolom yang ada di file yang diubah; diuji |
| Referensi karakter di luar Unicode di .xlsx → HTTP 500 | Diganti �; kesalahan lain dari workbook → `FILE_UNREADABLE` |
| Dua keputusan consent bersamaan bisa tercatat dengan urutan waktu terbalik | Waktu dicap `clock_timestamp()` setelah kunci pasien |
| Tanda kutip CSV yang tidak ditutup menelan sisa file tanpa error | `CSV_QUOTE` dengan nomor baris |
| Browser menampung seluruh ZIP ekspor di memori | Ditulis langsung ke file (File System Access); Firefox/Safari tetap unduhan biasa |
| UI: tab laporan impor tidak pindah ke *Errors* saat impor ditolak; tanggal jadwal terbawa ke tab dokumen lain; kanal SMS tercentang otomatis | Diperbaiki |
| (Ditemukan saat review) Excel memotong NIK 16 digit menjadi 15 digit di kolom *General* | Template berformat Teks; angka `E+` ditolak dengan pesan jelas |

Batasan yang dicatat:
- Unduhan langsung-ke-file hanya di Chrome/Edge; di Firefox/Safari arsip ditampung dulu di memori browser.
- Pasien hasil impor belum punya consent (rekamnya akan ditandai).
- Sheet *Columns* di template dan pesan error API berbahasa Inggris (layar memakai katalog terjemahan).

### Belum termasuk
Membuat akun pengguna dari file praktisi, memperbarui data yang ada lewat impor, consent di tablet dengan tanda tangan digambar, ekspor terjadwal ke penyimpanan milik klinik, ekspor FHIR (FR-INT-004).

---

## 0e. Irisan MVP dasbor & laporan inti (Fase 2) — 25 Okt

**Keputusan PO (Firman, 25 Okt):** "ok" atas rekomendasi berikutnya → **Dasbor & laporan inti**: dasbor operasional (FR-ADM-008), laporan inti (FR-ADM-015), ekspor laporan (FR-ADM-009).

Keputusan yang saya ambil dan bisa diubah:
- Laporan dibaca **langsung dari tabel operasional** (tanpa salinan data, tanpa gudang data). Migrasi `0012_reporting.sql` hanya menambah indeks, plus kolom kategori pada baris invoice (lihat review).
- **Angka periode lampau tidak berubah** (FR-LAP-16): setiap angka diberi tanggal oleh kejadian yang tidak bergeser — mulai kunjungan, finalisasi invoice (+) dan void (−, **di periode void**), penerimaan pembayaran (refund −), mutasi stok. Status kunjungan (ditandatangani / belum / batal) dinilai **per akhir periode** dari waktu kejadiannya; diagnosis diambil dari **versi rekam medis yang ditandatangani** sebelum akhir periode, jadi koreksi belakangan masuk ke periode berikutnya.
- Hari = hari kalender klinik di zona waktunya (zona site bila satu site dipilih, atau bila pengguna hanya bekerja di satu site). Periode maksimal 366 hari; default bulan berjalan. Piutang selalu per hari ini.
- Siapa melihat apa (BRD §3.1): manajer (`reports.aggregate`) dan admin (`reports.full`) semua laporan seluruh klinik; dokter (`reports.own_activity`) kunjungan & diagnosis **miliknya**; farmasi (`reports.pharmacy`) stok; kasir (`reports.cashier`) pembayaran & closing **miliknya**. Pengguna yang dibatasi ke site tertentu hanya melihat site itu. **Tidak ada laporan yang menyebut pasien.**
- Siapa pun yang boleh melihat laporan boleh mengekspornya; setiap lihat dan ekspor (termasuk cetak/PDF) diaudit. `data.export` dicadangkan untuk ekspor data penuh (PLT-015).
- Grafik memakai palet biru/oranye yang lolos validasi buta warna di mode terang & gelap (teal merek terlalu pucat untuk membedakan seri); setiap nilai grafik juga ada di tabel.

### Yang dibangun
| Area | Isi |
|---|---|
| **Dasbor** (FR-ADM-008) | Beranda "Today" per site: **meja depan** (janji temu, antrean, pendaftaran baru), **hari klinis saya** (antrean saya, kunjungan, rekam medis belum ditandatangani), **farmasi** (resep menunggu, diserahkan hari ini, stok rendah, hampir/sudah kedaluwarsa), **kasir** (kunjungan belum ditagih, draf, saldo pasien, yang saya terima hari ini), dan untuk manajer/admin **angka klinik** (hari ini, bulan berjalan, piutang, tren 14 hari). Hanya hitungan & jumlah; setiap kotak membuka daftar kerja terkait. Diperbarui tiap menit; pilihan site untuk klinik multi-site |
| **7 laporan** (FR-ADM-015) | **Pendapatan** (per kategori, layanan/item, penjamin, metode bayar, hari) · **Pembayaran** (per metode, hari, kasir, closing) · **Piutang** (pasien & tiap penjamin, aging 0–30/31–60/61–90/>90) · **Pajak** (per tarif: DPP, pajak) · **Kunjungan** (per hari & dokter, janji temu, tidak hadir, pasien baru) · **Diagnosis** teratas (50) · **Stok** (awal, masuk, diserahkan, penyesuaian, akhir per item) |
| **Ekspor** (FR-ADM-009) | CSV (judul, ringkasan, semua tabel — atau satu tabel saja), **XLSX** (sheet Ringkasan + satu sheet per tabel, angka sebagai angka, total tebal; penulis OOXML sendiri tanpa dependensi), **cetak/PDF**. Teks yang tampak seperti rumus spreadsheet ditulis sebagai teks |
| **Web** | Beranda baru, menu *Reports* (hanya untuk peran berlaporan), `/reports` (tab per laporan, periode cepat/kustom, site, kotak ringkasan, grafik kolom/garis/batang, tabel dengan total, ekspor), `/print/report/:key` |

### Review independen
Agen terpisah me-review: **1 tinggi, 7 sedang, 15 rendah**. Semua ditutup dan diuji kecuali yang dicatat sebagai batasan.

| Temuan | Perbaikan |
|---|---|
| **Tinggi:** typecheck CI (yang juga memeriksa berkas uji) merah karena satu baris uji — uji laporan tidak akan jalan di CI | Diperbaiki; typecheck API & web 0 error |
| Kunjungan & diagnosis periode lampau berubah bila kunjungan ditandatangani/dibatalkan/dikoreksi belakangan | Status dinilai per akhir periode dari waktu kejadian; diagnosis dari versi bertanda tangan; diuji dengan kunjungan bertanggal mundur dan koreksi |
| Pendapatan per kategori ikut berpindah bila kategori layanan diubah | Kategori **disimpan di baris invoice** oleh DB (migrasi 0012, isi ulang baris lama) |
| Satu kode ICD jadi dua baris bila code set diimpor versi baru | Dikelompokkan per kode tanpa versi; diuji |
| Kasir melihat total uang masuk seluruh site di dasbor | Kasir hanya "yang saya terima"; total site untuk manajer/admin |
| Tiga kotak farmasi di dasbor membuka halaman 404 | Ke daftar stok dengan filter (rendah / hampir / kedaluwarsa) |
| Saldo di dasbor dihitung per invoice dengan fungsi (lambat untuk ribuan invoice, tiap menit) | Satu kali agregasi berkelompok |
| Uji kurang: pengguna terbatas site, kebocoran "milik saya", penjamin, refund, void dari draf, tengah malam zona klinik, nama berbahaya di CSV | Semua ditambahkan (31 uji integrasi + 6 uji unit API + 4 uji unit web) |
| Rendah: format XLSX angka bulat ("100."), XLSX satu tabel, jumlah pembayaran di closing termasuk refund, zona waktu pengguna satu site, pilihan site menampilkan site yang tidak boleh, tanggal bergeser di zona UTC+12, tautan dasbor ke laporan tanpa site, teks bebas satu pasien tampil di laporan agregat, cetak tidak dicatat sebagai ekspor, kode galat ekspor hilang, urutan cek site, label "Invoices" ganda, site tutup tak bisa dilaporkan, persen di cetak | Semua diperbaiki (teks diagnosis bebas yang hanya dari satu pasien dihitung tetapi tidak didaftar di tampilan seluruh klinik; baris tagihan teks bebas digabung sebagai "Other") |

Batasan yang dicatat:
- Ekspor berlabel bahasa Inggris (katalog server baru punya `en`).
- Janji temu dihitung pada jam yang tercatat sekarang (janji yang dijadwal ulang ikut berpindah).
- Zona waktu yang dipakai adalah pengaturan saat ini; mengganti zona setelah go-live menggeser batas hari periode lampau.

### Belum termasuk
Indikator yang bisa dikonfigurasi (FR-LAP-17), laporan terjadwal/dikirim e-mail, konsolidasi multi-cabang di luar filter site (FR-ADM-002), perbandingan dengan periode sebelumnya, laporan SATUSEHAT/BPJS/Dinas Kesehatan.

---

## 0d. Irisan MVP penjamin & asuransi (Fase 2) — 25 Okt

**Keputusan PO (Firman, 25 Okt):** "kerjakan task berikut" → **Penjamin & asuransi**: master penjamin, kepesertaan pasien, split billing per penjamin, piutang (BIL-013, 014, 017, PAT-013), paket dokumen klaim (BIL-015), dan daftar harga per penjamin (BIL-002).

Keputusan yang saya ambil dan bisa diubah:
- Aturan cakupan dasar = **kontrak** penjamin (berlaku dari–sampai) yang menyebut **jenis tagihan** yang ditanggung: kategori layanan (konsultasi, tindakan, laboratorium, radiologi, BMHP, administrasi, lain-lain) dan obat. Belum ada plafon/limit per plan atau iur biaya (co-pay) — keduanya memecah satu baris ke dua pihak, sedangkan BR-023 meminta satu baris = satu penanggung.
- Setiap penjamin punya **daftar harga** (boleh dipakai bersama penjamin lain). Baris penjamin diberi harga dari daftarnya; bila daftarnya belum punya harga item itu, berlaku harga umum (self-pay).
- Invoice baru otomatis memakai **satu-satunya** kepesertaan pasien yang berlaku di tanggal layanan. Bila ada beberapa, kasir memilih; bila tidak ada yang berlaku, invoice bayar sendiri dan alasannya ditampilkan (UC-05).
- Kasir boleh **menolak** baris yang ditanggung ke pasien (mis. asuransi menolak) dengan alasan. **Mengirim** baris yang tidak ditanggung ke penjamin (persetujuan khusus) perlu orang berwenang (`billing.void_refund.authorize`).
- Klaim = bagian penjamin dari invoice final, **ditulis DB sendiri** saat finalisasi. Status: open → submitted → partly paid → paid / written off / void.
- Pembayaran penjamin dicatat di invoice (party = penjamin), ikut closing kasir yang mencatatnya.
- Paket dokumen klaim hanya untuk yang menyiapkan klaim (`billing.invoice.create`) karena berisi diagnosis; tidak untuk pendaftaran/manajer.

### Yang dibangun (migrasi `0011_payers.sql`)
| Area | Isi, dan di mana ditegakkan |
|---|---|
| **Master penjamin** (FR-BIL-013) | Asuransi / TPA / perusahaan / lainnya, kode unik, daftar harga, kontak. Kontrak dengan masa berlaku dan jenis tagihan yang ditanggung; kontrak satu penjamin tidak pernah bertumpuk (EXCLUDE), hanya tanggal akhirnya yang bisa diubah. Kontrak baru tanpa tanggal akhir menutup kontrak terbuka sehari sebelumnya. Penjamin dinonaktifkan, tidak dihapus |
| **Daftar harga per penjamin** (FR-BIL-002) | Tarif per daftar harga (`self_pay` atau daftar penjamin) dengan aturan yang sama: tidak mundur tanggal, tidak bertumpuk. Layar *Services & prices* bisa memilih daftar harga dan menampilkan harga umum sebagai cadangan |
| **Kepesertaan pasien** (FR-PAT-013) | Penjamin, nomor peserta (satu nomor aktif per penjamin), plan, masa berlaku, aktif/tidak. Tidak bisa dipindah ke pasien/penjamin lain, tidak dihapus. Dicatat pendaftaran atau kasir di halaman pasien |
| **Split billing** (FR-BIL-014, UC-05, BR-023) | Setiap baris ke penjamin atau pasien sesuai kontrak, dengan harga pihak itu; pemindahan melawan kontrak tercatat alasan + siapa; "baca ulang tagihan" mempertahankan pilihan itu; baris yang pindah pihak meninggalkan harga pengecualiannya. DB menolak: baris penjamin tanpa penjamin invoice, penjamin yang bukan kepesertaan pasien itu, finalisasi bila penjamin tidak berlaku di tanggal layanan, baris melawan kontrak tanpa alasan/pelaku, harga penjamin ditagihkan ke pasien, baris tarif dengan harga lain dari tarifnya, baris penjamin dengan harga umum padahal daftar penjamin punya harga, serta menggeser tanggal layanan atau waktu acuan harga. Finalisasi mengunci (shared) kepesertaan, penjamin, kontrak, dan layanan yang dinilainya |
| **Klaim & pembayaran** (FR-BIL-014/017) | Pasien membayar paling banyak bagiannya (deposit dihitung — melebihi bagian pasien tampil sebagai masalah di draf), penjamin paling banyak sisa klaimnya; refund kembali ke pihak yang membayar. Write-off menutup **tepat** sisa klaim, dengan alasan, oleh orang berwenang, dengan waktu yang dicap DB. Refund penjamin setelah write-off membuka kembali sebanyak itu (bisa dibayar/di-write-off lagi, atau semua di-refund lalu invoice di-void). Tanggal pengajuan klaim di antara finalisasi dan hari ini |
| **Piutang** (FR-BIL-017) | Per penjamin: sisa, bagian yang sudah diajukan, aging 0–30 / 31–60 / 61–90 / >90 hari sejak finalisasi (per hari ini atau tanggal ke depan); per pasien: sisa bagian pasien (total menghitung semua, daftar 500 tertua); daftar klaim per penjamin dan status, difilter di SQL. Daftar "terbuka" kasir = pasien masih berutang |
| **Paket dokumen klaim** (FR-BIL-015) | Satu lembar cetak/PDF per klaim: penjamin, nomor peserta & plan saat finalisasi, pasien, ringkasan kunjungan (dokter + SIP, keluhan, diagnosis berkode, tindakan — **hanya bila kunjungan sudah ditandatangani**), rincian baris penjamin + jumlah klaim, baris pasien terpisah beserta alasan pemindahan. Setiap cetak diaudit |
| **Web** | `/settings/payers` (penjamin, kontrak), pilihan daftar harga di `/settings/services`, kartu *Guarantors* di halaman pasien, kartu *Guarantor* + kolom *Billed to* + kartu *Claim* di invoice (pilih penjamin, alokasi ulang, pindah baris dengan alasan, ajukan klaim, catat pembayaran penjamin, write-off), `/cashier/receivables` (per penjamin dengan aging, klaim, pasien), `/print/claim/:id`, invoice & kuitansi cetak menampilkan bagian penjamin/pasien. Tanpa overflow di pseudo-locale |

### Review independen
Agen terpisah me-review: **3 tinggi, 10 sedang, 10 rendah**, sebagian besar dibuktikan dengan SQL/probe. Semua ditutup dan diuji, kecuali yang dicatat sebagai batasan.

| Temuan | Perbaikan |
|---|---|
| **Tinggi:** paket klaim (diagnosis) bisa dibuka pendaftaran, dokter, dan manajer lewat `billing.invoice.read`, termasuk diagnosis kunjungan yang belum ditandatangani | Hanya `billing.invoice.create`; isi klinis hanya untuk kunjungan bertanda tangan; uji 403 |
| **Tinggi:** "baca ulang tagihan" membuang pilihan kasir (baris yang ditolak asuransi kembali ke penjamin) | Pilihan dibawa per tagihan kunjungan; uji diperbaiki |
| **Tinggi:** tanggal layanan draf bisa digeser lewat SQL untuk lolos cek cakupan (dan memundurkan acuan harga) | Tanggal layanan & waktu acuan harga dikunci; saat INSERT harus sesuai kunjungan/hari ini |
| Harga baris penjamin bisa dinaikkan lewat SQL; baris penjamin memakai harga umum padahal ada harga penjamin | Dicek DB saat finalisasi |
| Invoice dengan klaim sebagian dibayar lalu di-write-off tidak pernah bisa di-void | Refund penjamin setelah write-off diizinkan (membuka kembali), write-off berikutnya menutup sisanya |
| Ajukan klaim bersamaan dengan write-off → deadlock | Urutan kunci sama (invoice, lalu klaim) |
| Finalisasi tidak menunggu perubahan kepesertaan/kontrak/kategori yang bersamaan | Baris yang dinilai dikunci shared |
| Kasir sendirian bisa menagihkan baris tak ditanggung ke penjamin, tanpa jejak pelaku | Perlu otorisasi; pelaku disimpan (DB mewajibkan) dan alasan tampil di paket klaim |
| Tombol *Make final* aktif padahal deposit melebihi bagian pasien | Masalah `DEPOSIT_EXCEEDS_PATIENT_PART` + baris "Patient still to pay" |
| Daftar kasir menampilkan utang penjamin sebagai saldo pasien | Saldo pasien; "terbuka" = pasien masih berutang |
| Harga pengecualian ikut pindah pihak | Ditinggalkan; harga dari daftar pihak baru |
| Kontrak berbatas menutup kontrak terbuka → celah cakupan | Hanya kontrak tanpa akhir yang menutup otomatis |
| Atribusi klaim bisa dipalsukan (waktu write-off, tanggal pengajuan masa depan, alasan tanpa write-off) | Waktu dicap DB, tanggal dibatasi, constraint diperketat |
| Rendah: pilihan pindah pihak tertinggal saat layanan baris diganti; kartu penjamin invoice final memakai kepesertaan hari ini; tombol yang pasti 409; tanggal "hari ini" UTC di dialog; dialog tambah baris hanya harga umum; batas baris piutang menjadi total; perpindahan otomatis tidak diaudit; cadangan mata uang | Semua diperbaiki (plan disimpan di klaim; total piutang dihitung SQL; perpindahan dicatat `invoice.allocated`) |

Batasan yang dicatat:
- Tanggal layanan saat INSERT lewat SQL diberi toleransi ±1 hari (zona site vs zona klinik bisa berbeda); API selalu memakai tanggal kunjungan.
- Klaim, piutang, dan paket klaim belum dibatasi per site (sama dengan daftar invoice yang sudah ada).
- Piutang hanya dalam mata uang klinik saat ini.

### Belum termasuk
Plafon/limit per plan dan iur biaya (co-pay) yang memecah satu baris, surat jaminan / pre-otorisasi, pengajuan klaim elektronik (BPJS / portal asuransi), pencocokan remitansi penjamin, nota kredit.

---

## 0c. Irisan MVP farmasi & stok (Fase 2) — 25 Okt

**Keputusan PO (Firman, 25 Okt):** "ke farmasi dahulu" — setelah janji temu, lanjut **farmasi**. Setelah selesai: **mode tagih `dispensed` menjadi default**, dan **OTC ditunda**.

Keputusan yang saya ambil dan bisa diubah:
- Katalog obat yang sudah ada menjadi master obat & BMHP: ditambah jenis (obat / BMHP) dan stok minimum per site.
- Stok per site dalam **batch** (nomor batch + tanggal kedaluwarsa). Satu nomor batch per item dan site punya satu tanggal ED.
- "Kedaluwarsa" dinilai dengan kalender site: batch masih boleh diserahkan sampai tanggal ED-nya.
- Penagihan obat diatur di *Billing settings*: **`dispensed`** (yang diserahkan farmasi yang ditagih — **default**, keputusan PO) atau **`prescribed`** (yang diresepkan, untuk klinik yang menyerahkan obat tanpa layar farmasi). Klinik yang belum memakai layar farmasi harus memilih `prescribed`, karena di mode default obat baru tertagih saat diserahkan lewat farmasi.
- Substitusi obat dicatat dengan dokter yang menyetujui dan alasannya (persetujuan lisan/telepon), jumlah sama dengan yang diresepkan.
- Penjualan bebas (OTC, FR-PHM-010) **ditunda** (keputusan PO).

### Yang dibangun (migrasi `0009_pharmacy.sql` + `0010_pharmacy_hardening.sql`)
| Area | Isi, dan di mana ditegakkan |
|---|---|
| **Penerimaan barang** (FR-PHM-002, 005) | Supplier, no. surat jalan/faktur, tanggal terima (tidak boleh di masa depan), per baris item + batch + ED + jumlah + biaya. Batch kedaluwarsa ditolak; batch yang sama dengan ED lain ditolak. Sekali diposting tidak diedit — koreksi lewat penyesuaian. Request yang diulang (klik dua kali, koneksi putus) diposting sekali |
| **Kartu stok** (FR-PHM-006, BR-024) | Ledger `stock_movement` append-only, **ditulis oleh DB sendiri** dari baris dokumen (penerimaan, penyerahan, penyesuaian) dan harus sama persis dengan baris itu. Stok batch hanya bergerak lewat ledger, **tidak pernah negatif**, dan saat commit harus sama dengan saldo ledger terakhir. Tidak ada UPDATE/DELETE. Saldo per batch dan per item ditampilkan per gerakan |
| **Penyerahan obat** (FR-PHM-003…005, 007; UC-04) | Worklist resep final per site. Review menampilkan alergi pasien. Usulan **FEFO** (ED terdekat dulu), dibagi adil bila dua baris resep memakai item yang sama. Bisa sebagian (sisanya tetap di worklist), memilih item katalog untuk baris resep teks bebas, **substitusi** dengan dokter penyetuju + alasan (alergi dicek ulang; bila cocok wajib alasan), atau **menutup sisa** dengan alasan. DB menolak: lebih dari yang diresepkan, batch kedaluwarsa, resep belum final/dibatalkan/sudah ditutup, penyetuju yang bukan dokter aktif. Resep yang sudah habis diserahkan tidak bisa dibatalkan dokter. Status Sebagian diserahkan / Diserahkan (BRD §7.1) tampil juga di layar dokter |
| **Tagihan** (FR-BIL-003, UAT-009) | Mode `dispensed` (**default**): baris yang diserahkan masuk ke invoice draft kunjungan dalam transaksi yang sama; kunjungan yang ditagih belakangan ikut membawanya; bila invoice kunjungan sudah final, masuk ke **tagihan susulan** pasien (yang dibatalkan akan terkumpul lagi di tagihan berikutnya). DB menolak menagih satu baris dua kali, ke pasien lain, atau melebihi yang diserahkan — dan satu baris resep ditagih **satu cara saja** (sebagai resep atau sebagai penyerahan), meski pengaturannya diganti di tengah jalan. Mode `prescribed`: resep yang dibatalkan setelah sebagian diserahkan, atau sisanya ditutup farmasi, ditagih sebanyak yang diserahkan |
| **Penyesuaian & stock opname** (FR-PHM-009) | Selalu dengan alasan (diaudit). Jumlah yang dilihat petugas ikut dikirim; bila stok sudah bergerak sejak itu → `STOCK_CHANGED`, hitung ulang. Opname memposting selisih (hitung − sistem) dan mencatat hasil hitung yang cocok |
| **Peringatan** (FR-PHM-008) | Stok terpakai ≤ minimum (0 = saat habis), batch ber-stok yang ED-nya dalam `pharmacy.near_expiry_days` (default 90, per site), stok kedaluwarsa |
| **Web** | `/pharmacy` (perlu diserahkan, sudah diserahkan per hari, stok + filter, penerimaan, penyesuaian & opname, chip peringatan, refresh otomatis 30 dtk), `/pharmacy/prescriptions/:id` (review + penyerahan), `/pharmacy/stock/:id` (batch, kartu stok, penyesuaian, opname), `/print/label/:id` (etiket per obat, aturan pakai dalam bahasa pengguna), stok minimum & jenis di katalog obat, pilihan `dispensed` di Billing settings, pemberitahuan "masih menunggu farmasi" di invoice. Tanpa overflow di pseudo-locale dan di 1024 px |

### Review independen
Agen terpisah me-review: **15 temuan** (1 tinggi), sebagian besar dibuktikan dengan probe. Semua ditutup dan diuji di migrasi `0010` dan kode, kecuali satu catatan yang berlaku di seluruh aplikasi.

| Temuan | Perbaikan |
|---|---|
| **Tinggi:** role aplikasi bisa membuat trigger sementara dan menaikkan stok tanpa ledger / memalsukan baris ledger | Hak TEMP dicabut dari role aplikasi; baris ledger harus sama dengan baris dokumennya; saat commit stok batch harus sama dengan saldo ledger. Probe reviewer diulang: ketiga lapis menolak |
| Ganti mode tagih (prescribed ↔ dispensed) menagih obat yang sama dua kali | Satu baris resep hanya ditagih satu cara (DB + layanan) |
| Usulan FEFO untuk dua baris item yang sama memesan batch yang sama dua kali | Usulan dibagi antar baris (API dan layar) |
| Dokter membatalkan bersamaan dengan farmasi menyerahkan → deadlock | Urutan kunci sama dengan dokter (kunjungan, lalu resep) |
| Tagihan susulan yang di-void membuat baris obat tidak tertagih | Dikumpulkan lagi oleh tagihan susulan berikutnya atau tagihan baru pasien |
| Mode prescribed: resep yang dibatalkan setelah sebagian diserahkan tidak tertagih sama sekali | Ditagih sebanyak yang diserahkan |
| Total stok di kartu stok dijumlah dengan floating point | Dijumlah eksak |
| Penerimaan mengunci batch dengan urutan lain dari penulis stok lain | Semua mengunci batch berurutan id |
| Aturan pakai di etiket dibuat dalam bahasa Inggris di server | Dikirim terstruktur, dirangkai di layar dengan bahasa pengguna |
| Pesan error saat kalah balapan berisi placeholder kosong | Pesan khusus balapan + layar dimuat ulang |
| DB tidak memeriksa penyetuju substitusi | Diperiksa DB (dokter aktif) |
| Etiket, penerimaan, penyesuaian bisa dibuka staf site lain | Dibatasi per site |
| Layar menampilkan data basi setelah error; peringatan alergi tertinggal setelah substitusi dibatalkan; opname mengulang `STOCK_CHANGED` | Dimuat ulang otomatis; peringatan direset bila baris berubah |
| Pengulangan request mengabaikan sebagian isian (ED, catatan, alasan) | Dibandingkan seluruhnya |
| Stok minimum 0 tidak pernah memberi peringatan | 0 = peringatan saat habis |

Catatan (seluruh aplikasi, bukan khusus farmasi): tanggal-saja ditampilkan lewat `T12:00:00Z`, sehingga di zona UTC+13/+14 bisa tampil mundur satu hari.

### Belum termasuk
Penjualan bebas / OTC (FR-PHM-010), PO dan master supplier (FR-PHM-011), mutasi antar site, retur dari pasien, karantina dan berita acara pemusnahan, rantai dingin, pemetaan KFA (SATUSEHAT), laporan narkotika/psikotropika.

---

## 0b. Irisan MVP janji temu & jadwal dokter (Fase 2) — 25 Okt

**Keputusan PO (Firman, 25 Okt):** setelah kasir, lanjut **janji temu & jadwal dokter**.

Keputusan yang saya ambil dan bisa diubah:
- Jadwal per dokter, belum per jenis layanan.
- Kapasitas per slot: 1 berarti janji temu berjam; lebih dari 1 berarti kuota.
- Check-in hanya pada hari janji temu, langsung ke antrean yang sudah ada.
- Batas booking default 90 hari ke depan; "tidak hadir" baru bisa ditandai 15 menit setelah jam mulai. Keduanya bisa diatur.
- Pengelola: jadwal semua dokter diatur pengelola konfigurasi; dokter mengatur jadwalnya sendiri; pendaftaran mencatat cuti dan booking.

### Yang dibangun (migrasi `0008_appointments.sql`)
| Area | Isi, dan di mana ditegakkan |
|---|---|
| **Jadwal** (FR-APT-001) | Sesi mingguan (dengan masa berlaku) dan sesi tambahan sekali, dipotong menjadi slot. Jam sesi mengikuti jam lokal site dan dikonversi di SQL, aman terhadap DST. Satu dokter tidak pernah punya dua sesi aktif yang bertumpuk, baik saat dibuat, diperpanjang, maupun diaktifkan kembali (satu EXCLUDE untuk kedua jenis sesi). Hari dan jam sesi tidak pernah berubah: akhiri sesinya, lalu buat yang baru. Kapasitas tidak bisa diturunkan di bawah jumlah yang sudah dibooking. Cuti dan absen dicatat sebagai blok; janji temu yang terkena ditampilkan |
| **Booking** (FR-APT-002/003, BR-005, UAT-004, EX-002) | Dicek ulang di dalam transaksi: slot harus ada di jadwal, bukan saat cuti, belum lewat, masih dalam batas booking, dan kursinya masih ada. Rebutan satu kursi diputuskan oleh DB (kursi unik per slot); yang kalah mendapat `SLOT_TAKEN` beserta slot kosong berikutnya. DB juga menolak dokter yang bentrok dengan janji temu dari sesi lain (panjang slot berbeda, site berbeda, zona waktu berbeda) dan pasien dengan dua janji temu yang bertumpuk. Booking memegang kunci jadwal (shared), sehingga cuti atau penonaktifan sesi yang dibuat bersamaan tidak terlewat |
| **Perubahan** (FR-APT-004, 010) | Reschedule adalah perubahan tercatat dengan alasan, bukan status. Batal wajib alasan. "Tidak hadir" hanya bisa setelah jam mulai ditambah toleransi. Guard DB *deny-by-default* untuk setiap transisi, termasuk versi baris yang hanya maju satu langkah. Riwayat (`appointment_event`) ditulis oleh DB sendiri, tidak bisa dipalsukan atau dihapus, dan mencatat siapa yang melakukan tiap langkah |
| **Check-in** (FR-APT-006, BR-006) | Hanya pada harinya dan hanya sekali. Nomor antrean dibuat saat check-in, dan tiket antrean harus milik pasien dan site yang sama. "Dalam konsultasi", "selesai", dan "dibatalkan dari antrean" dibaca dari tiket antrean dan encounter |
| **Privasi** (RBAC-02) | Peran tanpa akses pasien (Manager) melihat jumlah dan slot, tetapi tidak nama, alasan kunjungan, atau alasan batal; papan antrean tidak lagi terbuka untuk peran itu |
| **Web** | `/appointments` (daftar per hari, slot kosong, booking, konfirmasi, check-in, reschedule, batal, tidak hadir, riwayat), `/settings/schedules` (sesi mingguan dan sekali, cuti, aturan booking), tab *Appointments* dan tombol *Book appointment* di rekam pasien, chip janji temu di antrean. Tanpa overflow di pseudo-locale dan di 1024 px |

### Review independen
Agen terpisah me-review backend: **11 temuan**, semuanya dibuktikan dengan probe. Semua sudah ditutup dan diuji, kecuali dua yang dicatat sebagai batasan.

| Temuan | Perbaikan |
|---|---|
| Slot menerima booking melebihi kapasitas setelah kapasitas diturunkan | Booking menolak bila slot sudah penuh; kapasitas tidak bisa diturunkan di bawah jumlah booking |
| Memperpanjang atau mengaktifkan kembali sesi membuat sesi bertumpuk | Satu EXCLUDE berdasarkan hari ISO untuk sesi mingguan dan sekali |
| Riwayat mencatat orang yang salah untuk batal, check-in, dan tidak hadir | Pelaku dipilih per status |
| Sesi pengganti dengan panjang slot lain (atau dokter di dua site) membuat dokter double-booked | EXCLUDE per dokter lintas sesi pada waktu sebenarnya; slot yang bentrok ditandai `busy` |
| Booking yang bersamaan dengan pembuatan cuti atau penonaktifan sesi lolos tanpa dilaporkan | Kunci jadwal: shared untuk booking, eksklusif untuk cuti dan perubahan sesi |
| Tanggal mustahil atau cuti lebih dari 1 tahun menghasilkan HTTP 500 | Validasi tanggal kalender + pemetaan 22007/22008/23514 ke 400 |
| Manager melihat alasan kunjungan dan papan antrean | Alasan disembunyikan; akses papan antrean dicabut dari peran itu |
| Pasien yang sudah check-in bisa dibooking bentrok; tiket yang dibatalkan tidak terlihat; pasien meninggal masih bisa di-reschedule | Diperbaiki |
| SQL bisa memalsukan riwayat, memundurkan versi, meminjam tiket pasien lain, atau mengubah panjang slot | Ditolak oleh DB |
| Waktu tanpa offset dibaca dalam zona server; slot di luar batas booking tampak tersedia | Waktu wajib memakai offset; slot ditandai `beyondHorizon` / `bookable` |
| Zona waktu site punya dua sumber | Janji temu dan antrean memakai `site.timezone`, lalu konfigurasi |

Batasan yang dicatat:
- Lewat SQL langsung, janji temu masih bisa digeser keluar dari grid slot selama panjangnya tetap (API tidak bisa melakukannya).
- Sesi seorang dokter di dua site berbeda zona dibandingkan dengan jam lokal, sehingga bisa ditolak terlalu ketat; janji temunya sendiri tetap tidak bisa bentrok.

### Belum termasuk
Jadwal per jenis layanan, daftar tunggu (FR-APT-009), pengingat (FR-APT-008), layar antrean publik (FR-APT-011), booking online oleh pasien.

---

## 0a. Irisan MVP kasir & billing (Fase 2) — 25 Okt

**Keputusan PO (Firman, 25 Okt):** lanjutan MVP = **Kasir & billing**. Cakupannya katalog layanan + tarif, pajak, invoice dari kunjungan, pembayaran, kuitansi, void/refund, dan closing kasir. **Pasien bayar sendiri dulu**; penjamin dan split billing menyusul.

Keputusan yang saya ambil dan bisa diubah:
- Harga diambil saat invoice dibuat. Item yang belum berharga saat itu memakai harganya saat ditambahkan.
- Obat yang diresepkan ditagihkan. Bisa dimatikan di *Billing settings*.
- Refund dibayarkan oleh **kasir yang disebut namanya**, dan masuk closing kasir itu.
- Menurunkan atau menghapus tagihan dari kunjungan wajib alasan.
- Mata uang dan desimalnya **terkunci** begitu ada harga atau invoice.

### Yang dibangun (migrasi `0007_billing.sql`)
| Area | Isi, dan di mana ditegakkan |
|---|---|
| **Katalog & tarif** (FR-BIL-001/002) | Layanan dengan kategori, pajak, opsi "setiap kunjungan", dan kode tindakan yang menagihnya otomatis. Tarif berlaku per tanggal dan tidak pernah tumpang tindih (EXCLUDE). Tarif **tidak bisa mundur tanggal** dan **tidak pernah diedit**, baik lewat API maupun langsung di DB. Harga obat per unit. Mata uang **dan desimal** disimpan di setiap tarif |
| **Tagihan & invoice** (FR-BIL-003…005) | Tagihan dibangkitkan dari kunjungan: layanan setiap-kunjungan, tindakan berkode, dan resep bertanda tangan. Harga yang hilang memblokir finalisasi sampai orang berwenang memasang harga pengecualian dengan alasan. Menurunkan/menghapus tagihan dari kunjungan butuh alasan (teraudit). Baris dengan tarif pajak yang sudah tidak berlaku ditandai dan dipajaki ulang lewat "baca ulang tagihan". Invoice final bernomor tanpa celah per tahun dan tidak pernah diedit; void hanya dengan alasan dan bila belum ada uang. **DB menghitung ulang setiap baris** (qty × harga × pajak, bilangan bulat) saat finalisasi |
| **Pembayaran** (FR-BIL-006…008, 012) | Metode manual dari konfigurasi, dengan referensi bila diwajibkan. Deposit pada draf, pembayaran sebagian. Kelebihan bayar ditolak oleh API dan DB (kunci baris invoice). Klik ganda/jaringan putus dengan kunci yang sama = **pembayaran yang sama, jawaban yang sama** (UAT-012). Setiap pembayaran punya kuitansi bernomor sendiri |
| **Refund & void** (FR-BIL-009) | Hanya oleh yang berwenang, tidak pernah melebihi pembayaran, dengan kuitansi sendiri. Refund **dibayarkan oleh kasir bernama**, dan pemberi otorisasinya tercatat serta tercetak |
| **Closing kasir** (FR-BIL-010) | Ekspektasi per metode = pembayaran − refund saya sejak closing terakhir. Kasir menghitung/mengonfirmasi per metode, selisih tercatat, hasilnya immutable. DB hanya mengizinkan closing mengklaim pembayaran kasirnya dalam periodenya, dalam transaksinya sendiri, dan memeriksa angkanya saat commit |
| **Web** | `/cashier` (worklist kunjungan bertanda tangan, invoice terbuka, semua), `/invoices/:id`, `/cashier/closing`, `/settings/services` (layanan, harga obat, riwayat harga), `/settings/billing` (pajak, metode, prefiks nomor, tagihan resep), cetak invoice / kuitansi / closing. Tanpa overflow di pseudo-locale dan di 1024 px |

### Review independen
Agen terpisah me-review backend billing: **8 temuan**, 7 dibuktikan dengan probe. Semuanya ditutup dan diuji ulang dengan probe yang sama.

| Temuan | Perbaikan |
|---|---|
| Refund oleh admin tidak pernah masuk closing kasir mana pun, sehingga laci yang benar tampak kurang | Refund dibayarkan oleh kasir yang disebut (`paidOutBy`); `authorized_by` dipisah dari `received_by` |
| Tarif pajak yang ditambahkan/diubah setelah draf membuat invoice final dengan pajak 0% atau tarif lama | Masalah `TAX_RATE_CHANGED` memblokir finalisasi; "baca ulang tagihan" menerapkan tarif berlaku |
| Ganti mata uang/desimal setelah harga diisi → harga ×100 atau tarif mata uang lain terpakai | Konfigurasi terkunci (`CONFIG_LOCKED_BY_BILLING`); tarif menyimpan desimalnya dan hanya dipakai bila cocok dengan invoice |
| Klik ganda pembayaran lunas ditolak sebagai lebih bayar; kunci sama dengan nominal berbeda diterima | Replay diperiksa setelah kunci invoice, semua field dibandingkan, bentuk jawaban sama |
| Kuantitas/harga besar → HTTP 500; resep 200.000 unit membuat kunjungan tidak bisa ditagih | Batas kuantitas dan nilai baris, 400 `AMOUNT_TOO_LARGE`; baris besar dari kunjungan ditandai, kunjungan tetap bisa ditagih |
| Baris bisa diselipkan ke invoice yang sedang difinalisasi transaksi lain | Guard baris mengunci invoice (`FOR SHARE`) |
| Pembayaran baru bisa dilekatkan ke closing lama lewat SQL | Hanya dalam transaksi pembuat closing, dalam periodenya; angka closing diperiksa saat commit |
| Tarif mundur tanggal bisa disisipkan lewat SQL | Trigger INSERT/UPDATE menolak awal/akhir di masa lalu |

### Cara menjalankan
```bash
cd "D:\SOURCE CODE\UCMS"
pnpm db:migrate                    # 0006_clinical_core (bila belum) + 0007_billing
pnpm --filter @ucms/api test       # harus 899/899
pnpm --filter @ucms/web test       # harus 70/70
pnpm typecheck                     # API + web, 0 error
```
Urutan untuk Clinic Admin:
1. *Localization*: pastikan mata uang dan desimalnya (rupiah: **0 desimal**) **sebelum** mengisi harga.
2. *Billing settings*: tarif pajak bila ada, metode bayar, prefiks nomor.
3. *Services & prices*: layanan (mis. konsultasi "setiap kunjungan") + harga, lalu harga obat.
4. Buat pengguna peran **Cashier**.

### Belum termasuk
Penjamin/asuransi dan split billing (FR-BIL-013/014/017; setiap baris sudah membawa penjaminnya), nota kredit, diskon berjenjang (FR-BIL-016; kini hanya harga pengecualian + alasan), laporan pendapatan (bagian dari laporan inti `FR-ADM-015`), payment gateway. Catatan: refund tanpa nota kredit membuka kembali saldo invoice. Mengoreksi tagihan itu sendiri = refund penuh → void → invoice baru.

---

## 0. Irisan MVP klinis (Fase 2) — 24 Okt larut malam

**Keputusan PO (Firman, 24 Okt):** MVP diprioritaskan, dengan *alur klinis inti* dulu: pasien → antrean walk-in → kunjungan (keluhan, tanda vital, SOAP, diagnosis, alergi) → resep → tanda tangan. Pekerjaan `hq0` (rate limiting global) **dibuang**; workspace dikembalikan ke baseline PC sebelum mulai.

Keputusan yang saya ambil dan bisa diubah:
- Arah UI **02 Patient Shell** + **gerbang pengakuan alergi** (OD-21 — **resmi 26 Okt**, §0h).
- ~~Tanpa code set bawaan (OD-05): klinik impor CSV~~ — sejak 26 Okt code set dibundel (§0h); teks bebas selalu bisa.
- Log akses baca (`hp5`) dibangun bersama data pasien.
- Janji temu/jadwal dokter dan penjamin **tidak** termasuk (walk-in dulu).

### Yang dibangun
| Area | Isi, dan di mana ditegakkan |
|---|---|
| **Pasien** (FR-PAT-001…007, 011, 012) | MRN per klinik, tidak bisa diubah (trigger DB). Tipe identifier, format, wajib, dan unik diatur dari konfigurasi. Peringatan duplikat muncul **sebelum** rekam kedua dibuat (BR-004). Registrasi data minimal untuk pasien tak dikenal (ditandai sampai lengkap). Satu kotak cari (MRN, identifier, telepon, nama, tanggal lahir). Alergi tiga keadaan: tercatat / tidak ada yang diketahui / belum ditanya. Riwayat medis. Endpoint aturan registrasi (`GET /v1/patients/rules`), sehingga petugas pendaftaran tak butuh izin konfigurasi |
| **Antrean** (FR-APT-005…007, 012) | Tiket walk-in = check-in, bernomor per site per hari (zona waktu site). Satu tiket aktif per pasien. Waktu datang, nomor, dan pasien tidak bisa diubah (DB). Urgent di depan. Praktisi tujuan harus aktif dan berwenang menandatangani |
| **Kunjungan** (FR-CLN-001…018) | Perawat membuka draf triase (keluhan utama, alasan kunjungan, subjektif, tanda vital), lalu dokter mengambil alih. Tanda vital disimpan dalam satuan UCUM kanonik dengan konversi (°F, lb, in, mg/dL) dan batas wajar; TD harus berpasangan. Diagnosis berkode atau teks bebas, satu primer, favorit per praktisi. Tindakan. Autosave dengan pemeriksaan versi baris: **setiap** perubahan pada kunjungan menaikkan versinya, jadi tidak ada yang menandatangani isi yang belum ia lihat. Tanda tangan menyebut isian yang kurang. Penegakan lisensi off/warn/block (BR-022) |
| **Rekam bertanda tangan** (BR-007) | Guard DB *deny-by-default*: hanya transisi alur kerja yang diizinkan, kolom samping terkunci, versi palsu ditolak. Koreksi = versi baru dalam jendela klinik (default 0 jam = hanya adendum). Adendum append-only. Tidak ada grant DELETE pada tabel klinis |
| **Resep** (FR-RX-001…009) | Dari katalog atau teks bebas. Tanda tangan wajib meninjau alergi; **alasan wajib** bila alergi cocok secara teks atau alergi belum pernah ditanya. Resep bertanda tangan tidak pernah diedit (DB): batalkan lalu resepkan ulang. Urutan kunci kunjungan → resep. Cetak resep dan ringkasan kunjungan dari **versi bertanda tangan** |
| **Audit** (G-6, `hp5`) | Setiap baca rekam klinis dicatat kategori `read` dalam transaksi yang sama (kini juga invoice dan kuitansi). Nilai klinis di jejak audit **disamarkan** untuk pembaca tanpa `clinical.read`, juga di ekspor CSV |
| **Web** | `/patients`, `/patients/:id`, `/queue`, `/encounters`, `/encounters/:id`, `/print/prescription/:id`, `/print/summary/:id`, `/settings/medications`, `/settings/code-sets`, `/settings/practitioners`. Rail navigasi menyusut otomatis saat pasien dibuka. Tanpa overflow di pseudo-locale dan di 1024 px |

Review independen klinis: **13 temuan**, 10 dikonfirmasi dengan probe, semuanya ditutup dan diuji. Satu dicatat sebagai batasan: **kecocokan alergi hanya teks** (Penicillin tidak menangkap Amoxicillin). FR-RX-007 butuh sumber kelas obat berlisensi; sementara ini dialog tinjauan selalu menampilkan **semua** alergi aktif.

---

## 1. Keputusan yang diambil

| OD / Keputusan | Isi | Konsekuensi di kode |
|---|---|---|
| **OD-19** | **NestJS memegang seluruh API; Nuxt hanya UI (`ssr: false`)** | Satu tempat penegakan `SET LOCAL` (`apps/api/src/db/tenant-db.ts`) |
| OD-13 | ADR-001 dipakai: NestJS/Fastify, PostgreSQL, Drizzle SQL-first | Migrasi SQL polos; Drizzle hanya query builder |
| OD-20 | Mulai langsung di Nuxt 4.6.2 + Vuetify 4.3.0 | Sneat dilapis belakangan (`apps/web/README.md`) |
| OD-15 | Belum diputuskan — shell PWA ada | WS-9 menunggu |
| **argon2id** | m=64 MiB, t=3, p=1; parameter ikut string PHC → rehash saat login | `auth/password.service.ts` |
| **Anti-eskalasi** | Hanya untuk izin *administratif* (`PRIVILEGED_PERMISSIONS`) | `authz/permissions.ts` |
| **Login ber-scope tenant** | *Slug klinik* + email + sandi; identitas tidak pernah dicari lintas tenant | `organization_directory` (satu-satunya tabel ber-`organization_id` tanpa RLS) |
| **Tabel token di bawah RLS** | Policy ganda: `organization_id = tenant` **atau** `token_hash = hash lokal` | `app.enable_tenant_or_lookup_rls()` |
| **Audit penolakan detached** | Penolakan + penghitung lockout tetap commit | `AuditService.recordDetached()` |
| **Konfigurasi = interval berlaku** (BR-015) | Baris `[effective_from, effective_to)`; **EXCLUDE constraint** di DB; baca `asOf` | `config_setting`, `ConfigService` |
| **Default konservatif + penandaan pelonggaran** (FR-LOC-005) | `loosensWhen` per parameter → UI minta konfirmasi | `config-catalog.ts`, `RegulatoryForm.vue` |
| **Pseudo-locale statis** | `pseudo.json` dibangkitkan dari `en.json`; CI `--check` | `apps/web/scripts/gen-pseudo.mjs` |
| **Platform scope** (WS-5) | Data tanpa tenant memakai RLS dengan kunci `app.platform_scope`, diset **hanya** oleh `TenantDb.withPlatform()`; transaksi tenant melihat **0 baris** | migrasi 0004 + 0005 |
| **Verifikasi = token + sandi** (WS-5) | Tautan surel saja tidak cukup; submit ulang **melanjutkan**, tidak menimpa | `signup/signup.service.ts` |
| **Curiga = ditahan, bukan diblokir** (WS-5) | Sinyal surel serupa / burst jaringan /24 / perangkat sama → `held` untuk tinjauan manusia | `signup-signals.ts`, `/platform/signups` |
| **Gerbang legal hanya untuk kerja administratif** (WS-5) | Versi ToS/DPA baru belum diterima → rute administratif ditolak; klinis & break-glass tetap jalan | `tenant-scope.guard.ts` |
| **Teks legal draft ditolak di production** | `LEGAL_ALLOW_DRAFT` default *off* di production → signup 503 sampai teks final | `config/env.ts`, migrasi 0004 |
| **Keputusan platform = orang bernama** | Staf platform (admin/reviewer) dengan TOTP wajib, lockout, sesi terpisah; `PLATFORM_API_KEY` hanya otomasi + admin pertama | migrasi 0005, `src/platform/*` |
| **Pencarian audit selalu berbatas waktu** (WS-4) | Default 30 hari, maks 366; partisi dipangkas; keyset; ekspor maks 10.000 dan teraudit | `audit/audit-search.ts` |
| **Image produksi + tanda tangan keyless** (WS-6) | Node 26, non-root, kode read-only; cosign keyless di `main`; `scripts/verify-image.sh` wajib setiap deploy | `apps/*/Dockerfile`, `ci.yml` |
| **Risiko dependensi = eksplisit dan kedaluwarsa** (WS-8) | Gerbang audit dengan allowlist beralasan, kedaluwarsa 31 Jan 2027 | `scripts/audit-gate.mjs` |
| **Batas struktural sebelum validasi** (WS-8) | List > 5.000 / total > 20.000 / nesting > 32 → 413 sebelum zod | `common/input-bounds.ts` |
| **Rekam klinis dikunci di DB** (Fase 2) | Trigger *deny-by-default*, DELETE dicabut, FK komposit `(organization_id, id)` | migrasi 0006 |
| **Gerbang alergi + peringatan keras resep** (Fase 2) | Konsultasi terkunci sampai alergi diakui; resep berisiko butuh alasan | `AllergyGate.vue`, `prescriptions.ts` |
| **Uang = bilangan bulat unit terkecil** (Fase 2 billing) | Mata uang + desimal disimpan di tarif dan invoice; pajak dalam basis poin, dibulatkan setengah-menjauhi-nol sekali per baris; aritmetika yang sama di TypeScript (BigInt) dan di DB (`app.line_amounts`) | migrasi 0007, `billing/money.ts` |
| **Buku kas dijaga DB** (Fase 2 billing) | Invoice final/void, pembayaran append-only, tarif tanpa mundur tanggal, closing immutable dengan angka yang dicek saat commit; DELETE dicabut | migrasi 0007 |
| **Berkas masuk = byte, dibaca berbatas** (pelengkap P0) | Impor dikirim sebagai body `application/octet-stream` (batas 10 MB hanya untuk tipe ini; rute lain tetap 1 MB JSON); pembaca CSV/XLSX tanpa dependensi, satu arah, berhenti di batas baris | `create-app.ts`, `imports/tabular.ts` |
| **Ekspor penuh = snapshot yang dialirkan** (pelengkap P0) | REPEATABLE READ read-only + kursor per tabel + ZIP streaming; tabel dipilih dari katalog (RLS paksa + kolom tenant), kredensial dikecualikan | `TenantDb.withTenantSnapshot()`, `export/data-export.ts`, `common/zip-stream.ts` |
| **OD-14 (sementara)** | VPS development di cloud lokal; PostgreSQL di server yang sama; satu alamat HTTPS untuk web + API | `deploy/vps/` |
| **OD-05** | **Code set dibundel**: ICD-10 WHO 2019 + ICD-10-CM April 2026 sebagai katalog sistem bersama baca-saja; klinik memilih; impor sendiri tetap ada | migrasi 0014, `db/codesets/`, `src/db/codesets.ts` |
| **OD-21** | **Arah 02 Patient Shell + gerbang pengakuan alergi** | `PatientHeader.vue`, `AllergyGate.vue` |
| **Ekspor data penuh off** (PO, 26 Okt) | Sakelar `DATA_EXPORT` bawaan `off`; 404 sebelum cek sesi/izin; UI menyembunyikan menu. Wajib kembali `on` sebelum rilis publik (BR-026) | `config/env.ts`, `create-app.ts`, `export/data-export.ts` |
| **VPS: IP → domain lewat Traefik** (PO, 26 Okt) | Tiga setup di `.env`; satu port 8080; `UCMS_ALLOW_FROM` / `UCMS_TRUSTED_PROXIES`; konfigurasi Traefik siap pakai | `deploy/vps/` |
| **Daftar tanpa konfirmasi e-mail** (PO, 26 Okt) | Sakelar `SIGNUP_EMAIL_VERIFICATION` (bawaan `on`, kit VPS `off`); sandi yang membuktikan; satu klinik per alamat per 24 jam; wajib `on` + SMTP sebelum klinik sungguhan | `signup/signup.service.ts`, `deploy/vps/.env.example` |
| **Lisensi dibebaskan** (PO, 26 Okt) | UCMS tanpa kunci lisensi; lisensi praktisi opsional (penegakan `off`); lisensi WHO untuk ICD-10 sebelum rilis komersial | `config-catalog.ts`, `db/codesets/manifest.json` |

Masih terbuka, jatuh tempo 20 Nov: **OD-14** final (penyedia cloud + region; **sementara**: VPS development cloud lokal dengan PostgreSQL di server yang sama, keputusan PO 25 Okt), **OD-15**, **OD-16**, OD-17, OD-18. **OD-05** dan **OD-21** diputuskan 26 Okt.

## 2. Apa yang sudah dibangun

### WS-1 — Fondasi multi-tenant ✅
Dua role DB non-superuser tanpa BYPASSRLS · `app.current_tenant_id()` NULL → nol baris · RLS ENABLE + **FORCE** · `TenantDb.withTenant()` satu-satunya jalur data · setiap route wajib terdaftar di harness · guard statis `check-tenant-rules.mjs`.

### WS-2 — Identity & Access ✅
argon2id + rehash, lockout, reset sandi sekali-pakai, sesi cookie dengan batas per peran, TOTP MFA + kode pemulihan, RBAC `@RequirePermission`, anti-eskalasi, break-glass, rate limit auth, audit append-only partisi bulanan.

### WS-3 — Organisasi, konfigurasi & lokalisasi ✅
Profil klinik & site, konfigurasi berversi dengan EXCLUDE constraint, bundel lokalisasi, parameter regulasi konservatif, tipe identifier, katalog pesan server, pseudo-locale di CI, RTL. **Baru:** mata uang dan desimalnya terkunci begitu ada harga/invoice.

### WS-4 — Viewer audit (`hpf`) ✅ + log akses baca (`hp5`) 🟡
Viewer lengkap (filter gabungan, keyset, rentang berbatas, diff, ekspor teraudit, read-only). Log akses baca: semua jalur baca klinis tercatat dan nilai klinis disamarkan. **Sisa `hp5`:** simpan endpoint, pindahkan pencatatan ke satu lapisan (atau penjaga otomatis), ringkas baca berulang, uji "tepat satu entri, ditemukan di viewer".

### WS-5 — Pendaftaran & provisioning
| Tiket | Status | Isi |
|---|---|---|
| `hph` pendaftaran + verifikasi surel | ✅ | form publik; token 24 jam + sandi; kirim ulang; lanjut tanpa duplikat; purge 72 jam |
| `hpm` anti-penyalahgunaan | ✅ | rate limit; deteksi → held; domain sekali pakai; review oleh staf platform bernama |
| `hpj` ToS + DPA | 🟡 | kode selesai. **Sisa: teks final Legal (`hpx`)** |
| `hpk` provisioning | ✅ | satu transaksi, injeksi gagal di 8 langkah; starter content v1, konten klinis v2 di P2 |
| `hpn` FE sign-up + wizard 1–4 | 🟡 | layar lengkap. **Sisa: uji G-3 oleh orang di luar tim** |
| `hpv` QA | 🟡 | E2E, gagal-lalu-ulang, rate limit. **Sisa: CI terhadap staging (OD-14) + sesi G-3** |

### WS-6 — Dev/staging + CI dengan kontainer bertanda tangan (`hnv`) 🟡
Image API/web, `docker compose --profile app`, CI (typecheck API + web, uji, build, gerbang audit, job images dengan SBOM + provenance + cosign keyless + verifikasi), gerbang deploy didemokan. **Sisa:** staging (OD-14) dan run pertama di GitHub.

### Endpoint (237 route, semua terdaftar di harness)
Fase 1: 81 · klinis: 63 (termasuk daftar code set bawaan) · billing: 27 · dasbor & laporan: 4 (dasbor, katalog laporan, laporan, ekspor) · penjamin: 19 (penjamin daftar/lihat/buat/ubah, daftar harga, kontrak tambah/akhiri, kepesertaan pasien daftar/tambah/ubah, penjamin invoice, alokasi ulang, pindah baris, klaim daftar/lihat/paket/ajukan/write-off, piutang) · janji temu: 15 (jadwal, sesi, cuti, slot, daftar, booking, lihat, reschedule, ubah alasan, konfirmasi, batal, tidak hadir, check-in) · farmasi: 15 (pengaturan, stok, peringatan, batch, kartu stok, penerimaan buat/daftar/lihat, penyesuaian buat/daftar/lihat, worklist, review resep, penyerahan, etiket) · pelengkap P0: 13 (formulir consent daftar/lihat/buat, consent pasien daftar/catat/cetak, template dokumen, impor ringkasan/template/cek/impor, ekspor data penuh ringkasan/unduh). Billing mencakup layanan, harga obat + pajak obat, tarif + riwayat, worklist kasir, invoice (buat, lihat, cetak, baca ulang, baris tambah/ubah/hapus, harga pengecualian, finalisasi, void), opsi kasir, pembayaran, refund, kuitansi, closing (pratinjau, tutup, daftar, detail).

## 3. Cara menjalankan di PC Anda

```bash
cd "D:\SOURCE CODE\UCMS"
pnpm install                       # tidak ada dependensi baru
pnpm db:migrate                    # ... 0013 (pelengkap P0), 0014 (code set bawaan) + memuat ICD-10 WHO & ICD-10-CM (±6 detik, sekali)
pnpm --filter @ucms/api test       # harus 1406/1406
pnpm --filter @ucms/web test       # harus 205/205
pnpm typecheck                     # API + web, 0 error
pnpm dev:api  &  pnpm dev:web      # :3001 / :3000
```
Atau tanpa Node/PostgreSQL lokal, cukup Docker Desktop: `docker compose --profile app up -d --build`.

**Admin platform pertama** (sekali, dengan kunci):
```bash
curl -s -X POST localhost:3001/v1/platform/staff -H "x-platform-key: <PLATFORM_API_KEY>" -H "content-type: application/json" -d "{\"email\":\"<email-anda>\",\"displayName\":\"<nama-anda>\",\"role\":\"admin\"}"
```

Folder `_to_delete\` dan `_incoming\` di PC boleh dihapus (paket zip dan checksum sudah terpasang).

## 4. Status tiket ClickUp P1 (diperbarui 25 Okt 09:30 WIB)

| Tiket | Status | Catatan |
|---|---|---|
| [`hpf` viewer audit](https://app.clickup.com/t/86ez01hpf) | **complete** | semua AC terpenuhi |
| [`hpk` provisioning](https://app.clickup.com/t/86ez01hpk) | **complete** | keputusan PO 24 Okt: starter content v1, konten klinis di P2 |
| [`hp5` log akses baca](https://app.clickup.com/t/86ez01hp5) | in progress | **dikoreksi** dari "complete": endpoint, satu lapisan, ringkasan volume, uji viewer belum |
| [`hnw` kerangka FE](https://app.clickup.com/t/86ez01hnw) | in progress | diperiksa per AC: sisa guard rute per izin di klien + pengalih mode gelap |
| [`hnv` CI + kontainer](https://app.clickup.com/t/86ez01hnv) | in progress | komentar keliru dikoreksi; sisa staging (OD-14) + run GitHub |
| [`hpj` ToS + DPA](https://app.clickup.com/t/86ez01hpj) | in progress | blocker: teks Legal (`hpx`) |
| [`hpn` FE sign-up](https://app.clickup.com/t/86ez01hpn) | in progress | blocker: sesi G-3 manusia |
| [`hpv` QA](https://app.clickup.com/t/86ez01hpv) | in progress | blocker: staging (OD-14) + sesi G-3 |
| `hpm` | complete | + komentar: akun staf platform menggantikan kunci |

Irisan MVP klinis, kasir, janji temu, farmasi, penjamin, dasbor & laporan, dan pelengkap P0 belum punya list di ClickUp (tidak ada list P2); perlu dibuat bila ingin dilacak di sana.

## 5. Pemetaan 27 fungsi Fase 1

| | Jumlah | Fungsi |
|---|---|---|
| ✅ selesai | **16** | `CLD-001` `CLD-002` `CLD-003` · `CLD-004` (sesi G-3 belum) · `CLD-005` · `CLD-007` · `ADM-001` · `ADM-003` · `ADM-006` · `ADM-014` · `ADM-017` · `LOC-002` · `LOC-003` · `LOC-005` · `PLT-003` (1–4) · `PLT-004` |
| 🟡 sebagian | **5** | `ADM-005` audit (akses baca: sisa `hp5`) · `CLD-006` ToS/DPA · `CLD-009` migrasi · `CLD-011` PWA · `ADM-012` retensi |
| ❌ belum | **6** | `CLD-008` · `CLD-010` · `LOC-001` · `PLT-012` · `PLT-013` · `PLT-018` |

Fungsi Fase 2 yang tercakup irisan MVP:
- **Klinis:** `PAT-001…007, 011, 012` · `APT-005…007, 012` · `CLN-001…016, 018` · `RX-001…006, 008, 009` · `ADM-010` (minimal).
- **Billing:** `BIL-001…010, 012` untuk pasien bayar sendiri. Belum: `BIL-011` (pengajuan klaim elektronik, add-on), `BIL-016`, `BIL-018`.
- **Penjamin:** `BIL-002` (daftar harga per penjamin), `BIL-013`, `BIL-014`, `BIL-015`, `BIL-017` (aging P1), `PAT-013`.
- **Janji temu:** `APT-001…004, 006, 010` dan `APT-013` sebagian (batas booking, toleransi tidak hadir); `APT-005, 007, 012` sudah ada di irisan klinis. Belum: `APT-008, 009, 011`.
- **Farmasi:** `PHM-001…009`. Belum: `PHM-010` (OTC), `PHM-011` (PO & supplier, P2). `BIL-003` kini juga menagih item yang diserahkan.
- **Dasbor & laporan:** `ADM-008`, `ADM-015`, `ADM-009` (CSV, XLSX, cetak/PDF). Belum: `ADM-002` konsolidasi multi-cabang (add-on), indikator yang bisa dikonfigurasi.
- **Pelengkap P0:** `PAT-008` consent, `ADM-011` template dokumen, `ADM-016` impor master data (semua jenis; sebelumnya hanya code set), `PLT-015` ekspor data penuh (BR-026).
- **Code set bawaan:** `CLN-011` (katalog sistem bersama, OD-05), `LOC-006` code set. Ditunda: peringatan lisensi praktisi sebelum kedaluwarsa (bagian `ADM-010`).

## 6. Langkah berikutnya

1. Di PC: **`pnpm install` + `.env` + `pnpm db:migrate`** (0001–0014, memuat code set) dan uji oleh orang klinik: cari diagnosis dari ICD-10 tanpa impor apa pun; impor daftar pasien, layanan, obat, dan penjamin dari spreadsheet lama mereka; tulis formulir consent sendiri; atur kop & kuitansi 80 mm lalu cetak satu hari kunjungan; unduh ekspor penuh dan buka di Excel. Sebelumnya: penerimaan barang, penyerahan obat, kasir mode `dispensed`, penjamin + invoice split + klaim, beranda & laporan.
2. ~~Kebijakan ekspor penuh~~ — dijawab 26 Okt: fitur **dimatikan dahulu** (§0i).
3. Putuskan urutan MVP berikutnya: **plafon/co-pay & surat jaminan** penjamin, **OTC** farmasi (ditunda), atau sisa P1 kecil `hp5` (endpoint, satu lapisan, ringkasan) dan `hnw` (guard rute, mode gelap).
4. **Deploy ke VPS development** dengan `deploy/vps/` — sekarang lewat IP (setup 1, port 8080), nanti domain lewat Traefik (setup 2; §0i). Langkah demi langkah: `Runbook-Deploy-VPS.md` (paket `ucms-deploy-20261026c.tar.gz`). Pendaftaran klinik tanpa konfirmasi e-mail (§0j): **kembalikan `on` + SMTP sebelum klinik sungguhan**. Setelah jalan: atur salinan `backups/` + `.env` ke mesin lain, lakukan latihan restore pertama dan catat RTO/RPO.
5. **OD-14 final** (deploy tanpa downtime, PITR, metering). **Lisensi WHO untuk ICD-10** sebelum rilis komersial (licensing@who.int). **Ekspor data penuh** dinyalakan lagi sebelum rilis publik.
6. **Push repo ke GitHub** agar CI `main` berjalan sekali.
7. **Legal** (`hpx`), **sesi G-3**, **WS-7/8**.
