# Proses Bisnis UCMS — yang sudah ada di aplikasi

| | |
|---|---|
| **Versi** | 8 Nov 2026, berdasarkan kode di `main` (setelah PR #8) |
| **Isi** | Proses bisnis yang **sudah dibangun dan diuji** — bukan rencana. Yang belum ada dikumpulkan di §15 |
| **Sumber** | Kode API (`apps/api`), layar web (`apps/web/pages`), `README.md` per irisan, log status `Fase-1-Kickoff-Kode-WS1.md` |
| **Rujukan** | Kode FR-xxx = Function List; BR-xxx = aturan bisnis BRD v1.3 |

Diagram memakai Mermaid (tampil langsung di GitHub). Versi gambar (PNG, untuk Word/PowerPoint) ada di `docs/diagrams/`, bernomor sesuai urutan diagram di dokumen ini; setelah diagram diubah, gambar perlu dibuat ulang. Nama menu ditulis seperti di aplikasi (bahasa Inggris).

---

## 1. Gambaran besar

Satu kunjungan pasien rawat jalan, dari datang sampai pulang, melewati proses ini:

```mermaid
flowchart LR
    A[Pasien datang] --> B{Sudah janji temu?}
    B -- Ya --> C[Check-in janji temu]
    B -- Tidak --> D[Daftar / cari pasien<br/>lalu ambil antrean walk-in]
    C --> E[Antrean hari ini]
    D --> E
    E --> F[Triase perawat<br/>keluhan + tanda vital]
    F --> G[Pemeriksaan dokter<br/>diagnosis, tindakan, rencana]
    G --> H[Resep]
    G --> I[Tanda tangan rekam medis]
    H --> J[Farmasi: serah obat<br/>stok berkurang, biaya obat masuk tagihan]
    I --> K[Kasir: invoice<br/>dipecah pasien / penjamin]
    J --> K
    K --> L[Pembayaran + kuitansi]
    K --> M[Klaim ke penjamin]
    L --> N[Tutup kasir]
    M --> O[Piutang & pelunasan klaim]
```

### Alur per peran (swimlane)

Alur yang sama, dikelompokkan menurut siapa yang mengerjakan tiap langkah:

```mermaid
flowchart TB
    subgraph RES[Resepsionis]
        direction LR
        R1([Pasien datang]) --> R2{Janji temu?}
        R2 -- ya --> R3[Check-in]
        R2 -- tidak --> R4[Cari / daftar pasien<br/>cek duplikat]
        R4 --> R5[Tiket antrean walk-in]
        R3 --> R6[Antrean hari ini]
        R5 --> R6
    end
    subgraph PER[Perawat]
        direction LR
        P1[Triase: keluhan,<br/>tanda vital]
    end
    subgraph DOK[Dokter]
        direction LR
        D1[Ambil alih kunjungan<br/>tinjau alergi] --> D2[Diagnosis ICD-10,<br/>tindakan, rencana]
        D2 --> D3[Resep: tinjau alergi,<br/>tanda tangan]
        D2 --> D4[Tanda tangan<br/>rekam medis]
    end
    subgraph APT[Farmasi]
        direction LR
        A1[Worklist resep] --> A2[Serah obat FEFO<br/>stok berkurang]
        A2 --> A3[Label obat]
    end
    subgraph KAS[Kasir]
        direction LR
        K1[Draf invoice dari kunjungan<br/>+ obat yang diserahkan] --> K2[Pecah: pasien / penjamin]
        K2 --> K3[Finalisasi]
        K3 --> K4[Bayar + kuitansi]
        K4 --> K5[Tutup kasir]
        K3 --> K6[Klaim penjamin]
    end
    subgraph PJM[Penjamin]
        direction LR
        J1[Terima klaim] --> J2[Bayar klaim<br/>atau write-off]
    end
    R6 --> P1 --> D1
    D3 --> A1
    D4 --> K1
    A2 -. biaya obat .-> K1
    K6 --> J1
```

### Tampilan layar tiap langkah

Setiap langkah swimlane di atas, dengan screenshot layar aplikasi yang sebenarnya (versi `main` 9 Nov 2026, tampilan Sky). Satu kunjungan sintetis dijalankan dari awal sampai akhir: Bagus Prasetyo, pasien baru peserta Asuransi Sehat Sentosa (fiktif), datang tanpa janji dengan batuk pilek dan demam; tiap layar diambil sebagai akun peran yang mengerjakannya. Gambar ada di `docs/screenshots/alur-per-peran/`.

| Kode | Peran | Langkah | Screenshot |
|---|---|---|---|
| R1 | Resepsionis | Cari pasien | [r1-cari-pasien](screenshots/alur-per-peran/r1-cari-pasien.jpg) |
| R4 | Resepsionis | Daftar pasien baru, halaman pasien | [r4-daftar-pasien-baru](screenshots/alur-per-peran/r4-daftar-pasien-baru.jpg) · [r4b-halaman-pasien](screenshots/alur-per-peran/r4b-halaman-pasien.jpg) |
| R2 | Resepsionis | Janji temu hari ini | [r2-janji-temu](screenshots/alur-per-peran/r2-janji-temu.jpg) |
| R3 | Resepsionis | Check-in janji temu | [r3-check-in-janji-temu](screenshots/alur-per-peran/r3-check-in-janji-temu.jpg) |
| R5 | Resepsionis | Tiket antrean walk-in | [r5-walk-in](screenshots/alur-per-peran/r5-walk-in.jpg) |
| R6 | Resepsionis | Antrean hari ini | [r6-antrean](screenshots/alur-per-peran/r6-antrean.jpg) |
| P1 | Perawat | Triase: keluhan, tanda vital, alergi | [p1-triase-perawat](screenshots/alur-per-peran/p1-triase-perawat.jpg) |
| D1 | Dokter | Ambil alih kunjungan, gerbang alergi | [d1-gerbang-alergi](screenshots/alur-per-peran/d1-gerbang-alergi.jpg) |
| D2 | Dokter | Diagnosis ICD-10, catatan, rencana | [d2-diagnosis-rencana](screenshots/alur-per-peran/d2-diagnosis-rencana.jpg) |
| D3 | Dokter | Resep (draf, cetak) | [d3a-resep-draf](screenshots/alur-per-peran/d3a-resep-draf.jpg) · [d3b-resep-cetak](screenshots/alur-per-peran/d3b-resep-cetak.jpg) |
| D4 | Dokter | Rekam medis ditandatangani | [d4-rekam-medis-ditandatangani](screenshots/alur-per-peran/d4-rekam-medis-ditandatangani.jpg) |
| A1 | Farmasi | Worklist resep | [a1-worklist-farmasi](screenshots/alur-per-peran/a1-worklist-farmasi.jpg) |
| A2 | Farmasi | Serah obat FEFO | [a2a-serah-obat](screenshots/alur-per-peran/a2a-serah-obat.jpg) · [a2b-obat-diserahkan](screenshots/alur-per-peran/a2b-obat-diserahkan.jpg) |
| A3 | Farmasi | Label obat | [a3-label-obat](screenshots/alur-per-peran/a3-label-obat.jpg) |
| K1 | Kasir | Worklist kasir, draf invoice | [k1a-worklist-kasir](screenshots/alur-per-peran/k1a-worklist-kasir.jpg) · [k1b-k2-draf-invoice-split](screenshots/alur-per-peran/k1b-k2-draf-invoice-split.jpg) |
| K2–K3 | Kasir | Pecah pasien/penjamin, finalisasi | [k3-invoice-final](screenshots/alur-per-peran/k3-invoice-final.jpg) |
| K4 | Kasir | Pembayaran, kuitansi | [k4a-pembayaran](screenshots/alur-per-peran/k4a-pembayaran.jpg) · [k4b-kuitansi](screenshots/alur-per-peran/k4b-kuitansi.jpg) |
| K5 | Kasir | Tutup kasir | [k5a-tutup-kasir](screenshots/alur-per-peran/k5a-tutup-kasir.jpg) · [k5b-laporan-tutup-kasir](screenshots/alur-per-peran/k5b-laporan-tutup-kasir.jpg) |
| K6 | Kasir | Klaim penjamin, piutang | [k6-piutang-klaim](screenshots/alur-per-peran/k6-piutang-klaim.jpg) |
| J1 | Penjamin | Paket klaim | [j1-paket-klaim](screenshots/alur-per-peran/j1-paket-klaim.jpg) |
| J2 | Penjamin | Klaim dibayar, piutang lunas | [j2-klaim-dibayar](screenshots/alur-per-peran/j2-klaim-dibayar.jpg) · [k6b-piutang-setelah-bayar](screenshots/alur-per-peran/k6b-piutang-setelah-bayar.jpg) |

Di luar alur harian itu ada proses penyiapan klinik (§2–3), laporan (§12), audit dan akses darurat (§13), serta proses platform oleh Syntechmi (§14).

### Peran bawaan (role template)

Setiap klinik baru mendapat tujuh peran. Admin klinik boleh mengubah izin salinan ini atau membuat peran sendiri.

| Peran | Pekerjaan utama di aplikasi |
|---|---|
| **Clinic Administrator** | Menyiapkan klinik: profil & site, user & peran, konfigurasi, layanan & tarif, penjamin, katalog obat, impor data, audit, laporan penuh. Wajib MFA (bila `MFA=on`). **Memegang semua izin semua peran** (keputusan PO 15 Nov 2026): selain menyiapkan klinik, bisa mengerjakan fungsi resepsionis, perawat, dokter, farmasi, kasir, dan manajer, termasuk membaca dan menulis isi klinis (tiap baca tetap tercatat di audit, kategori *read*); batas sesi tetap 20 menit idle. Penegakan lisensi praktisi bawaan *off*: admin menandatangani tanpa entri di Practitioners; pada *warn* rekam medis tetap ditandatangani dengan peringatan; hanya pada *block* admin perlu didaftarkan di Practitioners dengan lisensi yang berlaku |
| **Doctor / Practitioner** | Pemeriksaan, diagnosis, tindakan, resep, tanda tangan rekam medis, koreksi/adendum, jadwal sendiri, laporan aktivitas sendiri, akses darurat |
| **Nurse / Medical Assistant** | Triase, tanda vital, bagian rekam medis yang diizinkan, akses darurat |
| **Registration / Receptionist** | Pendaftaran pasien, janji temu, antrean |
| **Pharmacy** | Katalog obat, penerimaan barang, stok, penyerahan obat, laporan stok |
| **Cashier** | Invoice, pembayaran, refund (dengan otorisasi), tutup kasir, laporan kasir |
| **Clinic Manager / Owner** | Dasbor & laporan agregat, audit, tinjauan akses darurat. Tanpa isi klinis yang mengidentifikasi pasien |

Peran bisa dibatasi per site. Lama sesi dan batas idle diatur per peran.

---

## 2. Onboarding klinik baru

```mermaid
flowchart TD
    A[Calon klinik buka /signup<br/>e-mail, password, nama klinik, negara, zona waktu,<br/>setuju ToS + DPA] --> B{Pemeriksaan penyalahgunaan<br/>batas IP, e-mail mirip, jaringan, perangkat,<br/>domain e-mail sekali pakai}
    B -- mencurigakan --> C[Ditahan untuk ditinjau<br/>staf platform: /platform/signups]
    C -- disetujui --> D
    C -- ditolak --> X[Selesai]
    B -- lolos --> V{SIGNUP_EMAIL_VERIFICATION}
    V -- on --> E[E-mail konfirmasi<br/>link + password]
    E --> D
    V -- off, server dev --> D[Provisioning atomik:<br/>klinik, site utama, 7 peran, konfigurasi awal,<br/>admin pertama, notifikasi selamat datang]
    D --> F[Admin masuk otomatis]
    F --> G[Setup wizard /setup]
    G --> G1[Langkah 1 — Akun: MFA bila on, terima ToS/DPA]
    G1 --> G2[Langkah 2 — Profil: nama, alamat, kota, telepon/e-mail]
    G2 --> G3[Langkah 3 — Lokalisasi: bahasa, mata uang, zona waktu]
    G3 --> G4[Langkah 4 — Regulasi: field wajib, jendela koreksi, lisensi praktisi]
    G4 --> H[Klinik aktif]
```

> **Server satu klinik (`TENANCY=single`, bawaan server development sejak 14 Nov 2026).** Diagram di atas berlaku untuk `TENANCY=multi`. Pada mode satu klinik prosesnya lebih pendek: **pengunjung pertama** yang membuka aplikasi dibawa ke halaman *Set up your clinic* (form yang sama: nama klinik, negara, zona waktu, admin, ToS/DPA), klinik dibuat **tanpa tinjauan penyalahgunaan** (tidak ada staf platform yang bisa menyetujui), admin masuk otomatis, lalu setup wizard 1–4 seperti biasa (tanpa baris Clinic ID). Halaman pertama ini **tanpa kunci**: sebelum klinik ada, siapa pun yang membuka server lebih dulu menjadi admin. Dua orang yang membuka bersamaan tidak membuat dua klinik (yang kedua mendapat 409 `SETUP_COMPLETE`). Setelah klinik ada, pendaftaran **tertutup** (409), login tidak meminta Clinic ID, dan konsol platform (§14) tidak ada (404).

Aturan penting:
- **Satu e-mail = satu klinik per 24 jam**; pendaftaran yang belum dikonfirmasi dihapus otomatis setelah batas waktunya.
- **Versi ToS/DPA tercatat** (hash, waktu, siapa). Bila versi baru berlaku, pekerjaan **administratif** berhenti sampai diterima ulang, sedangkan pekerjaan **klinis tidak pernah diblokir**.
- **Lisensi produk:** belum ada kunci lisensi (keputusan 26 Okt); hak fitur (entitlement) hanya ditampilkan.

---

## 3. Penyiapan & data master klinik

Dikerjakan Clinic Administrator di **Settings**, sebelum klinik melayani pasien.

| Proses | Menu | Isi dan aturan |
|---|---|---|
| Profil klinik & site | Organization | Nama legal, alamat, kontak, nomor fasilitas; site tambahan dengan zona waktunya; site dinonaktifkan, tidak dihapus |
| User & peran | Users, Roles | Buat user (password sementara, wajib diganti saat login pertama), tetapkan peran per site; ubah izin peran; cabut sesi; **reset password user lain** (menu ⋮ → Reset password: password sementara baru tampil **sekali**, sesi user berakhir, kunci dibuka, user wajib memilih password sendiri saat login berikutnya dan menerima e-mail pemberitahuan; tidak untuk akun sendiri dan tidak untuk akun nonaktif). Tidak bisa memberi izin yang tidak dimiliki sendiri, dan tidak bisa mereset password user yang memegang izin administratif yang tidak dimiliki sendiri (anti-eskalasi) |
| Lokalisasi | Localization | Bahasa, mata uang & desimalnya, zona waktu, format tanggal, satuan. **Mata uang terkunci** setelah ada harga atau invoice |
| Regulasi | Regulatory | Field pasien wajib, jenis identitas pasien (format, unik, wajib), field wajib rekam medis, jendela koreksi (bawaan 0 jam = hanya adendum), penegakan lisensi praktisi (off / warn / block), lama retensi |
| Praktisi | Practitioners | Profesi, nomor & penerbit lisensi, masa berlaku |
| Jadwal dokter | Schedules | Sesi mingguan atau sekali, panjang slot, kapasitas; cuti/absen sebagai blok (§5) |
| Layanan & harga | Services | Kode, kategori (konsultasi, tindakan, lab, radiologi, BMHP, administrasi, lainnya), pajak, "tiap kunjungan", kode tindakan yang otomatis menagih. Harga **berlaku mulai tanggal**, tidak pernah mundur, tidak pernah diedit (ganti = harga baru) |
| Pembayaran & pajak | Billing | Metode bayar (tunai, kartu, transfer, QR; wajib referensi atau tidak), tarif pajak, awalan nomor invoice/kuitansi, cara biaya obat ditagih (saat diserahkan / saat diresepkan) |
| Penjamin | Payers | Asuransi / TPA / perusahaan / lainnya, kode unik, **daftar harga** sendiri; kontrak dengan masa berlaku dan jenis biaya yang ditanggung (kontrak satu penjamin tidak boleh tumpang tindih); dinonaktifkan, tidak dihapus |
| Katalog obat & BMHP | Medications | Nama, generik, bentuk, kekuatan, satuan serah, rute, jenis (obat / BMHP), stok minimum per site, harga per satuan |
| Kode diagnosis | Code sets | ICD-10 WHO 2019 (bawaan, aktif) dan ICD-10-CM 2026 bisa dinyalakan; kode milik klinik bisa diimpor |
| Formulir persetujuan | Consents | Teks formulir persetujuan tindakan, penggunaan data kesehatan, dan dihubungi. Perubahan = versi baru |
| Dokumen cetak | Documents | Kop surat (logo, nama, alamat), pengaturan resep, kuitansi (A5/A4/80 mm), invoice, ringkasan kunjungan; pratinjau langsung |
| Impor data | Import data | Template .xlsx/CSV untuk pasien, lisensi praktisi, layanan, tarif, obat, penjamin. **Dicek dulu** (laporan error/peringatan per baris), lalu diimpor **semua atau tidak sama sekali** |
| Ekspor semua data | Export all data | Dibangun, **dimatikan** di server sekarang (`DATA_EXPORT=off`) |

Semua konfigurasi **berlaku mulai waktu tertentu** (bisa dijadwalkan dan dibatalkan sebelum berlaku), dan riwayatnya tersimpan serta diaudit.

---

## 4. Pendaftaran pasien

```mermaid
flowchart TD
    A[Pasien datang / menelepon] --> B[Cari: MRN, identitas, telepon, nama, tanggal lahir]
    B -- ketemu --> P[Buka halaman pasien]
    B -- tidak ketemu --> C[Isi data: nama, jenis kelamin, tgl lahir,<br/>telepon, alamat, identitas]
    C --> D{Cek duplikat<br/>identitas / nama + tgl lahir / telepon}
    D -- mirip pasien lama --> E[Petugas memilih:<br/>pakai yang lama atau tetap buat baru]
    D -- tidak ada --> F[MRN dibuat otomatis, tidak bisa diubah]
    E --> F
    C -. pasien tak dikenal / darurat .-> G[Data minimal,<br/>ditandai identitas belum lengkap]
    G --> F
    F --> P
    P --> H[Alergi: tercatat / tidak ada / belum ditanya]
    P --> I[Persetujuan: diberikan / ditolak / ditarik<br/>tertulis, elektronik, lisan; oleh pasien atau wali]
    P --> J[Penjamin: anggota penjamin,<br/>nomor anggota, plan, masa berlaku]
```

Aturan penting:
- **MRN unik per klinik** dan tidak pernah berubah (dijaga database).
- **Field dan identitas wajib** mengikuti pengaturan Regulasi klinik; identitas unik ditolak bila sudah dipakai.
- **Persetujuan yang kurang** (bawaan: penggunaan data) ditandai di kepala rekam medis, tapi **pelayanan tidak pernah diblokir**. Formulir persetujuan bisa dicetak dengan kolom tanda tangan.
- **Satu nomor anggota aktif per penjamin**; keanggotaan tidak dipindah ke pasien lain dan tidak dihapus.

---

## 5. Janji temu

```mermaid
stateDiagram-v2
    [*] --> booked: pesan slot (resepsionis)
    booked --> confirmed: konfirmasi (sekali)
    booked --> booked: reschedule + alasan
    confirmed --> confirmed: reschedule + alasan
    booked --> cancelled: batal + alasan
    confirmed --> cancelled: batal + alasan
    booked --> no_show: tidak datang (setelah jam + toleransi)
    confirmed --> no_show
    booked --> checked_in: check-in di hari janji
    confirmed --> checked_in
    checked_in --> [*]: masuk antrean hari ini (§6)
```

Aturan penting:
- **Slot berasal dari jadwal praktisi:** sesi mingguan/sekali dipotong menjadi slot dengan kapasitas (1 = berjam, lebih = kuota). Cuti dan absen menutup slot.
- **Pemesanan diperiksa ulang saat disimpan:** harus sesuai grid slot, praktisi tidak cuti, tidak di masa lalu, dalam batas horizon (bawaan 90 hari), dan masih ada kursi. Dua orang memesan kursi yang sama → satu berhasil, yang lain ditawari slot kosong berikutnya.
- **Pasien tidak bisa punya dua janji yang bertabrakan**, dan sesi seorang praktisi tidak boleh tumpang tindih.
- **No-show** hanya setelah jam mulai ditambah toleransi (bawaan 15 menit).
- **Riwayat** perubahan ditulis database dan tidak bisa dihapus.
- **Janji temu bukan kunjungan:** check-in membuat tiket antrean, lalu alur walk-in mengambil alih.

---

## 6. Antrean (walk-in & check-in)

```mermaid
stateDiagram-v2
    [*] --> waiting: tiket dibuat (walk-in / check-in)
    waiting --> called: dipanggil
    waiting --> in_consultation: kunjungan dimulai
    called --> in_consultation: kunjungan dimulai
    in_consultation --> completed: rekam medis ditandatangani
    waiting --> cancelled
    called --> cancelled
    waiting --> no_show
    called --> no_show
```

- Nomor antrean **per site per hari**. Satu pasien hanya boleh punya **satu tiket aktif**.
- Waktu datang, nomor, dan pasien pada tiket tidak bisa diubah (dijaga database).

---

## 7. Pemeriksaan klinis (rekam medis kunjungan)

```mermaid
flowchart TD
    A[Tiket antrean] --> B[Perawat: draf triase<br/>keluhan utama, alasan datang, subjektif, tanda vital]
    B --> C[Dokter mengambil alih kunjungan]
    C --> D[Gerbang alergi: alergi ditinjau dulu]
    D --> E[Pemeriksaan, diagnosis ICD-10 atau teks bebas<br/>satu diagnosis utama, tindakan, rencana]
    E --> F{Tanda tangan}
    F -- field wajib kurang --> E
    F -- lisensi tidak ada/kedaluwarsa<br/>bila penegakan warn/block --> E
    F -- lengkap --> G[Finalized: rekam medis terkunci<br/>antrean selesai]
    G --> H{Perlu perubahan?}
    H -- dalam jendela koreksi --> I[Koreksi = versi baru: amended]
    H -- di luar jendela --> J[Adendum: tambahan, tidak bisa diubah]
    G --> K[Closed: ditutup, tanpa koreksi lagi]
    G --> M[Obat terlewat: resep tambahan<br/>dengan alasan, adendum otomatis]
    C -. batal .-> L[Cancelled]
```

Aturan penting:
- **Tanda vital disimpan dalam satuan baku** dengan rentang kewajaran; entri salah ditandai *entered in error*, tidak dihapus.
- **Simpan otomatis dengan nomor versi:** setiap perubahan menaikkan versi, sehingga **tidak ada yang menandatangani isi yang belum dilihatnya**.
- **Tanda tangan menyebut apa yang masih kurang** (field wajib Regulasi). Penegakan lisensi: off (bawaan) / warn / block.
- **Rekam medis yang sudah ditandatangani dijaga database:** hanya transisi alur yang sah. Koreksi berupa versi baru di dalam jendela koreksi, adendum hanya bisa ditambah. Rekam medis tidak bisa dihapus.
- **Diagnosis berkode** dari ICD-10 WHO / ICD-10-CM bawaan atau set milik klinik; tiap dokter punya **favorit**.
- **Cetak ringkasan kunjungan** dari versi yang ditandatangani.
- **Menemukan kunjungan yang sudah ditandatangani:** menu *Consultations* punya pilihan **Open** (sedang dikerjakan) dan **Signed, last 7 days** (ditandatangani 7 hari terakhir; milik sendiri atau semua praktisi); kunjungan yang lebih lama lewat tab Visits di halaman pasien.
- **Obat yang terlewat setelah tanda tangan** (§8): *Add prescription after sign-off* di kunjungan yang finalized atau amended. Kunjungan itu sendiri tidak berubah; adendum otomatis mencatat nomor resep, alasan, dan obatnya.
- **Akses baca rekam medis dicatat** di audit (kategori *read*).

### Daftar kunjungan (menu *Visits*)

Satu tempat untuk melihat siapa saja yang berkunjung, dari semua pasien:

```mermaid
flowchart LR
    A[Menu Visits] --> B[Cari: nama, MRN, telepon,<br/>dokter, keluhan, diagnosis]
    A --> C[Periode: hari ini, 7 hari, 30 hari,<br/>bulan ini, semua, atau tanggal sendiri]
    A --> D[Status: triase, berjalan, ditandatangani,<br/>dikoreksi, ditutup, batal]
    A --> E[Per pasien: dari halaman pasien<br/>All visits of this patient]
    B & C & D & E --> F[Daftar: waktu, pasien, dokter,<br/>keluhan dan diagnosis, status]
    F --> G[Detail: status dan linimasa,<br/>diagnosis, resep dan penyerahan obat, invoice]
    G --> H[Open consultation record:<br/>isi rekam medis]
```

- **Siapa:** yang boleh membaca rekam medis (`clinical.read`: dokter, perawat, administrator), hanya untuk lokasi tempat ia bekerja. Resepsionis, kasir, apoteker, dan manajer tidak melihat menu ini. Invoice di detail hanya tampil bila pengguna juga boleh membaca invoice.
- **Periode dihitung menurut hari kalender lokasi kunjungan** (zona waktu lokasi), bukan zona server. Bawaan menu: 7 hari terakhir; dari halaman pasien: semua kunjungan pasien itu.
- **Detail tidak memuat isi rekam medis** (catatan SOAP, tanda vital, alergi, teks adendum, baris resep): itu ada di layar konsultasi, satu tombol dari detail. Keluhan utama dan diagnosis ikut tampil. Linimasa menunjukkan kapan dan oleh siapa: daftar antrean dan panggilan, mulai konsultasi, tanda tangan, koreksi, adendum (yang mengumumkan resep tambahan diberi tanda), ditutup atau dibatalkan (dengan alasannya).
- **Membuka daftar dan detail tercatat** di audit (kategori *read*; jumlah dan filter yang dipakai, tidak pernah teks pencarian).

### Order & hasil penunjang (lab dan radiologi)

Dokter memesan pemeriksaan penunjang dari kunjungan; hasilnya kembali ke kunjungan yang sama dan ditandai sudah dibaca:

```mermaid
flowchart TD
    A[Katalog pemeriksaan<br/>Settings: Tests & labs<br/>kode LOINC dicari dari daftar bawaan,<br/>satuan, nilai rujukan] --> B
    B[Dokter: Order tests di kunjungan<br/>berjalan atau sudah ditandatangani<br/>satu order per pemeriksaan] --> C{Tujuan}
    C -- internal --> D[Ordered]
    C -- lab rekanan --> D
    D --> E[In progress: mulai dikerjakan]
    D & E --> F{Hasil}
    F -- hasil terstruktur --> G[Isi nilai tiap parameter<br/>flag low / high / abnormal<br/>dihitung server dari nilai rujukan]
    F -- laporan lab luar --> H[Unggah PDF, maks. 5 MB<br/>ditautkan ke order]
    G & H --> I[Resulted: hasil terkunci]
    D & E -. batal + alasan .-> X[Cancelled]
    I --> J[Dokter: Mark as read<br/>siapa dan kapan tercatat, sekali]
```

- **Siapa:** memesan, memulai, mengisi hasil, mengunggah PDF, membatalkan, dan menandai sudah dibaca memakai izin tulis rekam medis (`clinical.write`, dokter dan administrator); melihat memakai `clinical.read`. **Belum ada izin terpisah** untuk pemesan atau pembaca hasil (keputusan terbuka OD-22). Katalog dan lab rekanan diatur oleh pemegang `config.manage`.
- **Katalog dan kode LOINC:** pemegang `config.manage` mengisi pemeriksaan di *Tests & labs*. Kolom LOINC mencari dari daftar *LOINC Universal Lab Orders* yang dibundel dengan UCMS (sekitar 1.500 pemeriksaan dan panel lab yang umum dipesan, dengan nama resmi LOINC); mengetik "hemoglobin" menampilkan kandidat, memilih satu mengisi kodenya (dan nama pemeriksaan bila masih kosong). Kode boleh tetap diketik sendiri: kode yang tidak ada di daftar diberi peringatan, bukan ditolak. **Kode radiologi tidak diperiksa** (tidak ada di daftar). Pemberitahuan hak cipta LOINC tampil di halaman itu. **Katalog contoh:** tombol *Load sample tests* di halaman itu (juga di keadaan kosong, dan lewat tautan dari dialog *Order tests* yang kosong) menambahkan 15 pemeriksaan lab dan radiologi contoh dengan parameter, rentang rujukan dewasa yang indikatif, dan kode LOINC, serta, bila dicentang, 2 lab rekanan fiktif. Dialognya menghitung dulu apa yang akan ditambah; pemeriksaan yang sudah ada (kode atau nama sama, juga yang sudah dimatikan atau diubah) dibiarkan apa adanya. Rentangnya hanya contoh, bukan acuan klinis: periksa untuk pasien (jenis kelamin, usia) dan satuan laboratorium sebelum dipakai, karena hasil menyimpan flag-nya dan belum bisa dikoreksi.
- **Satu order = satu pemeriksaan**, bernomor per klinik (`ORD-000001`). Nama, kode, kategori, dan kode LOINC **disalin** ke order saat dipesan, jadi mengubah katalog kemudian tidak mengubah order yang sudah ada. Pemeriksaan dan lab rekanan dimatikan, tidak dihapus.
- **Kapan boleh dipesan:** kunjungan berjalan atau sudah ditandatangani (finalized, amended). Kunjungan yang punya order terbuka tidak bisa dibatalkan sebelum ordernya dibatalkan atau dihasilkan; kunjungan yang sudah punya hasil ditandatangani, tidak dibatalkan.
- **Status:** *Ordered → In progress → Resulted*, atau *Cancelled* dengan alasan (minimal 3 huruf). Setiap langkah mencatat siapa dan kapan. Order yang sudah *Resulted* atau *Cancelled* tidak berubah lagi.
- **Hasil terstruktur:** nilai tiap parameter pemeriksaan dengan satuan dan nilai rujukan yang disalin dari katalog saat itu. **Flag dihitung server:** angka di bawah batas bawah = *Low*, di atas batas atas = *High*, di dalam rentang (batasnya sendiri termasuk) = *Normal*. Untuk hasil teks (mis. "positif") atau angka tanpa rentang, flag *Abnormal* atau *Normal* mengikuti yang dilaporkan, atau kosong. Temuan bebas (mis. kesan foto toraks) bisa ditambahkan dengan nama sendiri; **tanpa centang *Abnormal* baris itu tidak berflag** (tidak dianggap normal).
- **Laporan lab luar:** PDF maksimal 5 MB, sampai 10 per order, file yang sama hanya sekali. Disimpan di database klinik (ikut terlindungi isolasi tenant dan cadangan). Unduhan selalu sebagai lampiran. Dengan pilihan *This report is the result*, laporan itu sendiri menjadi hasilnya. Setelah hasil ditandai sudah dibaca, laporan tidak bisa ditambah lagi (dokter membaca hasil sebagaimana adanya).
- **Sudah dibaca:** tombol *Mark as read* pada hasil, sekali; yang belum dibaca muncul paling atas di menu *Test orders* dengan penghitung dan di panel kunjungan.
- **Hasil dan laporan tidak diedit atau dihapus** (dijaga database). Hasil yang keliru **belum punya alur koreksi** — lihat §15.
- **Tercatat di audit:** setiap perubahan; membuka order, daftar, dan mengunduh laporan sebagai *read*. Nilai hasil, teks, dan isi file **tidak pernah** masuk jejak audit, hanya nama file, ukuran, dan sidik jarinya (SHA-256).

---

## 8. Resep

```mermaid
stateDiagram-v2
    [*] --> draft: dibuat di kunjungan terbuka,<br/>atau resep tambahan di kunjungan yang sudah ditandatangani
    draft --> finalized: ditandatangani dokter<br/>(setelah tinjau alergi)
    draft --> cancelled
    finalized --> cancelled: batal, lalu resepkan ulang
    finalized --> partially_dispensed: farmasi serah sebagian
    partially_dispensed --> dispensed: sisa diserahkan / sisa ditutup
    finalized --> dispensed
```

- Status yang disimpan: draft, finalized, cancelled. *Partially dispensed* dan *dispensed* dihitung dari penyerahan farmasi dan juga terlihat oleh dokter.
- Item dari **katalog obat atau teks bebas**.
- **Tanda tangan resep wajib meninjau alergi**, dan wajib **alasan** bila nama obat cocok dengan teks alergi atau alergi belum pernah ditanya.
- **Resep yang sudah ditandatangani tidak bisa diubah**; ganti dengan membatalkan lalu meresepkan ulang. Resep yang sudah habis diserahkan tidak bisa dibatalkan.
- **Resep tercetak** (A5/A4) memakai kop dan pengaturan klinik.
- **Resep tambahan setelah tanda tangan** (obat yang terlewat): dokter yang boleh mengubah rekam medis bertanda tangan (`prescriptions.create` + `clinical.amend`) menulisnya di kunjungan yang *finalized* atau *amended* (tidak di kunjungan terbuka, *closed*, atau batal), **dengan alasan** (10–500 karakter). Baris, tinjau alergi, lisensi, dan batal sama dengan resep biasa. **Tanda tangannya menulis adendum di kunjungan** (nomor resep, alasan, obat) dalam transaksi yang sama, dan database menolak tanda tangan tanpa adendum itu. Versi bertanda tangan, ringkasan kunjungan, dan nomor versi tidak berubah. Resepnya tampil di worklist farmasi seperti resep lain; biaya obat mengikuti pengaturan: *as dispensed* (bawaan) masuk draf invoice kunjungan atau tagihan lanjutan bila invoice sudah final; *as prescribed* tidak membuka kembali invoice yang sudah final (void lalu terbitkan ulang).

---

## 9. Farmasi: penyerahan obat & stok

### 9.1 Penyerahan obat (dispensing)

```mermaid
flowchart TD
    A[Worklist: resep finalized<br/>yang belum selesai] --> B[Buka resep: tinjau alergi]
    B --> C[Rencana FEFO: batch kedaluwarsa paling dekat<br/>boleh pilih batch lain yang masih layak]
    C --> D{Serahkan}
    D -- semua --> E[Dispensed]
    D -- sebagian --> F[Sisa tetap di worklist]
    D -- substitusi --> G[Catat dokter yang menyetujui + alasan<br/>cek alergi lagi]
    D -- tutup sisa + alasan --> E
    G --> E
    E --> H[Stok batch berkurang lewat kartu stok]
    E --> I[Biaya obat masuk draf invoice kunjungan<br/>atau tagihan lanjutan bila invoice sudah final]
    E --> J[Cetak label obat]
```

Aturan penting:
- **Batas jumlah:** tidak pernah melebihi jumlah yang diresepkan, dan dua petugas tidak bisa menyerahkan baris yang sama bersamaan.
- **Batch kedaluwarsa tidak bisa dipakai** (dinilai menurut tanggal di site); stok tidak pernah minus.
- **Obat teks bebas** diserahkan sebagai item katalog yang dipilih apoteker.
- **Satu baris resep ditagih satu kali**, sesuai yang diresepkan atau sesuai yang diserahkan, tidak pernah dua-duanya.

### 9.2 Stok

| Proses | Aturan |
|---|---|
| **Penerimaan barang** | Pemasok, nomor surat jalan, tanggal (tidak di masa depan); per baris obat + nomor batch + kedaluwarsa + jumlah + biaya. Batch kedaluwarsa ditolak. Diposting sekali, tidak bisa diedit (koreksi lewat penyesuaian) |
| **Kartu stok** | Setiap perubahan jumlah adalah baris kartu stok yang **ditulis database sendiri** dari dokumen sumbernya; tidak bisa diubah atau dihapus |
| **Penyesuaian** | Selalu dengan alasan. Jumlah yang dilihat petugas dikirim dan dicek: bila stok sudah bergerak, harus dihitung ulang |
| **Stock opname** | Hasil hitung dikurangi sistem, diposting. Hitungan yang cocok juga dicatat |
| **Peringatan** | Stok di bawah minimum, batch hampir kedaluwarsa (bawaan 90 hari), stok kedaluwarsa |

---

## 10. Kasir & tagihan

```mermaid
flowchart TD
    A[Worklist kasir: kunjungan untuk ditagih] --> B[Draf invoice: biaya dibaca dari kunjungan<br/>layanan tiap kunjungan, tindakan berkode, obat]
    B --> C{Ada harga kosong?}
    C -- ya --> D[Harga pengecualian + alasan<br/>oleh yang berwenang]
    D --> B
    C -- tidak --> E[Uang muka boleh diterima di draf]
    E --> F[Finalisasi: nomor invoice urut tanpa celah per tahun<br/>database cek ulang tiap baris]
    F --> G[Pembayaran: sebagian / lunas<br/>metode + referensi bila wajib]
    G --> H[Kuitansi per pembayaran]
    H --> I{Ada masalah?}
    I -- refund --> J[Refund: diotorisasi, maks. sebesar pembayaran,<br/>dibayarkan kasir bernama, kuitansi sendiri]
    I -- batal --> K[Void: dengan alasan, hanya bila belum ada yang dibayar]
    G --> L[Tutup kasir]
```

Aturan penting:
- **Uang dalam satuan terkecil** (rupiah tanpa desimal). Pajak dalam basis poin, dibulatkan sekali per baris.
- **Mengurangi atau menghapus baris biaya kunjungan perlu alasan** (diaudit).
- **Invoice final tidak pernah diedit**; perubahan lewat void (bila belum dibayar) atau tagihan lanjutan.
- **Pembayaran berlebih ditolak.** Permintaan yang diulang dengan kunci yang sama tidak menghasilkan pembayaran ganda.
- **Tutup kasir:** yang seharusnya per metode = pembayaran kasir itu dikurangi refund sejak penutupan terakhir. Kasir mengisi jumlah hitungan per metode, selisih dicatat, lalu hasilnya tidak bisa diubah dan bisa dicetak.
- **Piutang pasien** (bagian pasien yang belum lunas) tampil di menu Receivables.

---

## 11. Penjamin, split billing & klaim

```mermaid
flowchart TD
    A[Invoice baru] --> B{Penjamin pasien yang berlaku<br/>di tanggal layanan}
    B -- satu --> C[Dipakai otomatis]
    B -- beberapa --> D[Kasir memilih]
    B -- tidak ada --> E[Bayar sendiri, alasan ditampilkan<br/>semua baris ke pasien]
    C --> F[Tiap baris: ditanggung kontrak →<br/>penjamin dengan harga daftar penjamin;<br/>lainnya → pasien]
    D --> F
    F --> G{Pindah pihak?}
    G -- kasir pindahkan baris + alasan --> F
    G -- ke penjamin padahal tidak ditanggung --> H[Perlu otorisasi]
    H --> F
    G -- tidak --> I[Finalisasi]
    E --> I
    I --> J[Bagian penjamin otomatis menjadi klaim]
    I --> K[Pasien membayar bagiannya]
    J --> L[Klaim: open → submitted → partly paid → paid<br/>atau written off / void]
    L --> M[Paket klaim tercetak per klaim]
    L --> N[Piutang penjamin: umur 0–30 / 31–60 / 61–90 / 90+ hari]
```

Aturan penting:
- **Harga baris penjamin** diambil dari daftar harga penjamin; bila daftar itu tidak punya harga, dipakai harga umum. Harga negosiasi penjamin tidak boleh ditagihkan ke pasien.
- **Pembayaran membawa pihaknya:** pasien membayar maksimal bagiannya, penjamin maksimal sisa klaimnya, dan refund kembali ke yang membayar.
- **Penghapusan klaim (write-off)** menutup tepat sisa yang belum dibayar, dengan alasan, oleh yang berwenang.
- **Paket klaim** memuat data anggota saat finalisasi, ringkasan kunjungan (hanya bila sudah ditandatangani), baris yang diklaim, dan baris pasien beserta alasan pemindahannya. Dicetak hanya oleh penyiap klaim; setiap cetak diaudit.

---

## 12. Dasbor & laporan

| Proses | Isi |
|---|---|
| **Dasbor (Home)** | Hari ini di site, sesuai peran: resepsionis (janji, antrean, pendaftaran), dokter (antrean saya, kunjungan, rekam medis belum ditandatangani), farmasi (resep untuk diserahkan, stok rendah, hampir/kedaluwarsa), kasir (kunjungan untuk ditagih, draf, belum lunas, terkumpul hari ini), manajer/admin (angka klinik hari ini, bulan berjalan, piutang, tren 14 hari). Hanya angka; tiap kotak membuka worklist-nya. Diperbarui tiap menit |
| **Laporan** | Pendapatan, pembayaran, piutang (umur), pajak, kunjungan, 50 diagnosis terbanyak, stok. Per periode (maks. 366 hari) dan site; ekspor CSV, Excel, cetak/PDF. **Tidak ada laporan yang menyebut nama pasien** |
| **Siapa melihat apa** | Manajer & admin: semua laporan; dokter: aktivitas sendiri; farmasi: stok; kasir: pembayaran & penutupan sendiri. User yang dibatasi site hanya melihat site-nya |
| **Angka yang sama setiap kali** | Tiap angka bertanggal kejadian yang tidak bergeser (mulai kunjungan, finalisasi/void invoice, pembayaran, mutasi stok), dihitung menurut hari kalender klinik |

---

## 13. Audit, akses darurat, keamanan

| Proses | Isi |
|---|---|
| **Jejak audit** | Setiap perubahan tercatat dalam transaksi yang sama (siapa, kapan, sebelum/sesudah); pembacaan rekam medis tercatat (kategori *read*). Audit tidak bisa diubah atau dihapus. Menu **Audit**: filter, perbandingan sebelum/sesudah, ekspor CSV (juga diaudit). Nilai klinis disamarkan bagi pembaca tanpa izin klinis |
| **Akses darurat (break-glass)** | Dokter/perawat (dan admin klinik, yang kini memegang semua izin) membuka akses darurat dengan alasan tertulis (≥ 10 karakter), berlaku maks. 4 jam, berakhir sendiri. Semua admin klinik langsung mendapat notifikasi; setiap baca selama itu ditandai di audit; manajer/admin meninjaunya |
| **Masuk & sesi** | Kode klinik + e-mail + password; terkunci setelah salah berulang; lupa password lewat e-mail, atau **direset admin** (Users → Reset password; tercatat di audit dengan nama admin, tanpa passwordnya); MFA (TOTP + kode cadangan) — **dimatikan di server development** (`MFA=off`); batas sesi idle/maksimal per peran; daftar sesi aktif dan pencabutan |
| **Isolasi antar klinik** | Setiap data klinik terkunci per klinik di database (Row Level Security). Tanpa konteks klinik, query mengembalikan nol baris |

---

## 14. Proses platform (Syntechmi)

> Hanya pada `TENANCY=multi`. Pada server satu klinik seluruh konsol platform (`/v1/platform/*`, `/platform/*`) menjawab 404 dan halamannya dialihkan ke login.

| Proses | Menu | Isi |
|---|---|---|
| **Staf platform** | /platform/staff | Admin dan peninjau bernama, wajib MFA (bila on), terkunci setelah salah berulang. Admin terakhir tidak bisa dihapus. Kunci API hanya untuk otomasi dan membuat admin pertama |
| **Tinjauan pendaftaran** | /platform/signups | Pendaftaran yang ditahan: lihat sinyal (IP, jaringan, e-mail mirip, perangkat), setujui atau tolak; metrik pendaftaran; daftar domain e-mail sekali pakai |
| **Dokumen legal** | API platform | Terbitkan versi ToS/DPA baru. Server development menerima draf (`LEGAL_ALLOW_DRAFT=on`) |
| **Provisioning manual** | API platform | Membuat klinik tanpa sign-up; admin pertama mendapat password sementara |

---

## 15. Yang belum ada di aplikasi

Proses berikut **belum dibangun**, sehingga harus dilakukan di luar aplikasi atau ditunda. Sumber: bagian "Not in this slice" di README dan keputusan PO.

| Area | Belum ada |
|---|---|
| Pendaftaran & janji temu | Pengingat janji temu, daftar tunggu, layar antrean publik, booking online mandiri, jadwal per layanan |
| Klinis | Pengetahuan alergi per golongan obat (pencocokan masih teks), klasifikasi tindakan bawaan, ICD-11, tanda tangan persetujuan di tablet |
| Order & hasil penunjang | Koreksi hasil yang keliru (hasil terkunci, belum ada versi koreksi), tagihan dari order, peringatan hasil abnormal ke dokter, integrasi otomatis dengan sistem lab, nilai rujukan menurut usia dan jenis kelamin, tabel LOINC lengkap dan kode radiologi (hanya daftar order lab yang dibundel; sisanya diketik klinik), izin terpisah untuk pemesan dan pembaca hasil, pengingat hasil yang lama belum dibaca |
| Farmasi | Penjualan bebas (OTC, ditunda PO), purchase order & master pemasok, transfer antar site, retur pasien, karantina/pemusnahan, rantai dingin, laporan narkotika, kode KFA (SATUSEHAT) |
| Tagihan & penjamin | Nota kredit, diskon (selain harga pengecualian), plafon & co-pay per plan, surat jaminan / pra-otorisasi, klaim elektronik (BPJS / portal asuransi), pencocokan remitansi, payment gateway |
| Laporan | Indikator yang bisa diatur sendiri, laporan terjadwal/e-mail, perbandingan periode, laporan SATUSEHAT / BPJS / Dinas Kesehatan |
| Data | Memperbarui data lewat impor (impor hanya membuat baru, kecuali harga), ekspor terjadwal; ekspor penuh sudah dibangun tetapi dimatikan |
| Platform | Status page, alat dukungan internal, bantuan di aplikasi, metering per klinik, deploy tanpa downtime |
