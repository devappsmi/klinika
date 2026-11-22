# Prompt Lovable — website informasi UCMS

| | |
|---|---|
| **Untuk** | Firman — situs informasi/promosi UCMS di Lovable (bukan aplikasi kliniknya) |
| **Dasar** | Fitur yang sudah dibangun di `main` per 22 Nov 2026 (`docs/Proses-Bisnis-UCMS.md`, `README.md`) |
| **Isi** | Prompt utama (L1) + prompt lanjutan (L2–L5) |

## Cara pakai

1. Buka Lovable → proyek baru → tempel **Prompt L1** utuh (dari ```` ```text ```` sampai penutupnya).
2. Periksa hasilnya di preview, lalu pakai L2–L5 satu per satu bila perlu.
3. **Sebelum publish**, isi tiga hal yang masih berupa tanda `[...]` di prompt: e-mail kontak, nomor WhatsApp
   (boleh dihapus), dan alamat kantor. Jangan pakai e-mail pribadi; sebaiknya alamat kantor seperti `info@…`.
4. **Screenshot:** ambil ulang dari server development dengan **data sintetis** (tampilan "Bento" sekarang;
   gambar di `docs/screenshots/alur-per-peran/` masih tampilan lama "Sky"), lalu unggah lewat Prompt L3.
5. Teks di prompt sengaja **tidak mengklaim** sertifikasi, integrasi BPJS/SATUSEHAT, jumlah klinik, testimoni,
   atau harga final — semua itu belum ada. Kalau Lovable menambahkannya sendiri, hapus.

---

## Prompt L1 — situs lengkap

```text
Build a marketing and information website for UCMS (Universal Clinic Management System), a cloud system for
outpatient clinics made by PT Syntech Mitra Integrasi (Syntechmi), Indonesia.
This is an INFORMATION site only: it does not contain the clinic application itself and has no login.

## Language
- Bahasa Indonesia is the default language; English via a language switch in the header (ID | EN).
- Put all texts in translation files (i18n), no hard-coded strings. The copy below is the Indonesian version;
  translate it faithfully into English. Keep product names and menu names (Visits, Queue, etc.) in English.

## Honesty rules (very important)
- Use ONLY the facts in this prompt. Do NOT invent: testimonials, customer logos, number of clinics or users,
  ratings, awards, certifications (HIPAA, ISO, SATUSEHAT, BPJS, Kemenkes), integrations, uptime figures, prices.
- The product is in development with early access. Show a small, calm status label "Tahap pengembangan — akses awal"
  in the hero, and a "Segera hadir" (coming soon) section for what is not built.
- No stock photos of real doctors or patients with fake names. Use abstract illustrations, icons, or the product
  screenshots I will upload later (leave clearly marked placeholders for them).

## Design
- Style "Bento": cool-grey page background #F1F3F8, flat white tiles with 28–32 px rounded corners and a 1 px hairline
  border, deep-navy brand colour #0F1F3D, ONE sunflower highlight #FFD34E (logo mark, key badges, one hero accent),
  soft tints for tiles: mint #DDF5EA, coral #FFE1DA, periwinkle #E3E6FF. Pill-shaped buttons. Font: Manrope.
- Primary button: navy with white text; secondary: white with navy border.
- Bento grid of tiles of different sizes for features. Generous spacing, clean, calm, professional — a health product,
  not a startup gimmick. No heavy animations; subtle fade-in only, respecting prefers-reduced-motion.
- Fully responsive (360 px phone to wide desktop), no horizontal scroll. WCAG AA contrast. Dark mode optional
  (if added: sunflower becomes the accent, navy surfaces).
- Logo: text logo "UCMS" with a small sunflower square mark until I upload a logo.

## Pages and sections (one long landing page + 3 small pages)

### Header
Logo · Fitur · Alur kerja · Keamanan · Untuk siapa · FAQ · [Hubungi kami] button · language switch.
Sticky, white, pill-shaped on desktop; hamburger menu on mobile.

### 1. Hero
- Label: "Tahap pengembangan — akses awal"
- Headline: "Sistem manajemen klinik rawat jalan, dari pendaftaran sampai kasir."
- Subheadline: "UCMS menghubungkan resepsionis, perawat, dokter, farmasi, dan kasir dalam satu aplikasi web.
  Berbasis cloud, data tiap klinik terpisah dan terlindungi."
- Buttons: "Minta demo" (scrolls to contact form) · "Lihat fitur" (scrolls to features).
- Visual: placeholder for a product screenshot (dashboard) inside a soft browser frame.

### 2. Masalah yang diselesaikan (3 tiles)
- "Catatan tersebar" — Data pasien, rekam medis, resep, dan tagihan ada di buku, Excel, dan aplikasi yang berbeda.
- "Antrean dan alur tidak terlihat" — Sulit mengetahui siapa yang menunggu, siapa yang sedang diperiksa, dan apa yang belum dibayar.
- "Stok dan tagihan sulit dicocokkan" — Obat keluar tanpa tercatat, tagihan penjamin dan piutang terlambat.

### 3. Alur kerja satu kunjungan (horizontal stepper; vertical on mobile)
1. Pendaftaran — cari atau daftarkan pasien, cek data ganda, ambil nomor antrean atau check-in janji temu.
2. Triase — perawat mencatat keluhan dan tanda vital.
3. Pemeriksaan — dokter meninjau alergi, menulis catatan, diagnosis ICD-10, tindakan, dan rencana.
4. Resep & penunjang — resep elektronik, order lab/radiologi, hasil kembali ke kunjungan yang sama.
5. Farmasi — penyerahan obat dengan batch kedaluwarsa terdekat lebih dulu; stok berkurang otomatis.
6. Kasir — tagihan dipecah antara pasien dan penjamin, pembayaran, kuitansi, tutup kasir.
7. Laporan — dasbor harian dan laporan periode.

### 4. Fitur (bento grid, 12 tiles, each with an icon, title, 1–2 lines; 2–3 tiles larger)
- Pasien — Pendaftaran dengan pemeriksaan data ganda, nomor rekam medis otomatis, alergi, persetujuan pasien, dan data penjamin.
- Janji temu — Jadwal praktisi, slot dan kuota, konfirmasi, jadwal ulang, pencatatan tidak hadir, check-in.
- Antrean — Nomor antrean per lokasi per hari, panggil pasien, status menunggu sampai selesai.
- Rekam medis kunjungan — Tanda vital, catatan klinis, diagnosis ICD-10, tindakan; simpan otomatis dan tanda tangan dokter. Setelah ditandatangani, perubahan hanya lewat koreksi atau adendum yang tercatat.
- Gerbang alergi — Layar pemeriksaan terkunci sampai dokter meninjau alergi pasien. Resep dan penyerahan obat juga mewajibkan tinjauan alergi.
- Resep elektronik — Dari katalog obat atau teks bebas, cetak resep dengan kop klinik, resep tambahan bila ada obat yang terlewat.
- Order & hasil penunjang — Order lab dan radiologi dengan kode LOINC, hasil terstruktur dengan penanda rendah/tinggi otomatis, unggah laporan PDF lab luar, tanda "sudah dibaca".
- Farmasi & stok — Penerimaan barang per batch dan tanggal kedaluwarsa, kartu stok, penyesuaian, stock opname, peringatan stok minimum dan kedaluwarsa.
- Kasir & tagihan — Invoice dari kunjungan, pembayaran sebagian atau lunas, berbagai metode bayar, refund dengan otorisasi, tutup kasir.
- Penjamin & klaim — Asuransi atau perusahaan dengan daftar harga dan kontrak sendiri; tagihan otomatis dipecah pasien/penjamin, klaim, dan umur piutang.
- Dasbor & laporan — Ringkasan harian per peran; laporan pendapatan, pembayaran, piutang, pajak, kunjungan, diagnosis terbanyak, dan stok; ekspor CSV, Excel, PDF.
- Pengaturan klinik — Wizard penyiapan, beberapa lokasi, pengguna dan peran, layanan dan tarif, mata uang dan zona waktu, template dokumen cetak, impor data dari Excel/CSV.

### 5. Untuk siapa (7 role cards)
Administrator klinik · Dokter · Perawat · Resepsionis · Farmasi · Kasir · Manajer/Pemilik — each with one line of what
they do in UCMS:
- Administrator klinik: menyiapkan klinik, pengguna, tarif, dan pengaturan.
- Dokter: pemeriksaan, diagnosis, resep, tanda tangan rekam medis.
- Perawat: triase dan tanda vital.
- Resepsionis: pendaftaran, janji temu, antrean.
- Farmasi: penyerahan obat dan stok.
- Kasir: tagihan, pembayaran, tutup kasir.
- Manajer/Pemilik: dasbor dan laporan agregat, tanpa membuka isi rekam medis.
Below: "Setiap pengguna hanya melihat menu sesuai perannya. Peran bisa disesuaikan dan dibatasi per lokasi."

### 6. Keamanan & privasi data (navy section, white text, 6 items)
- Data tiap klinik terpisah — Isolasi dijaga langsung di database (Row Level Security), bukan hanya di aplikasi.
- Jejak audit — Setiap perubahan dan setiap pembukaan rekam medis tercatat: siapa, kapan, apa yang berubah.
- Rekam medis terlindungi — Rekam medis, invoice, dan pembayaran yang sudah final tidak bisa diubah diam-diam atau dihapus.
- Akses sesuai peran — Izin per peran dan per lokasi; batas waktu sesi; verifikasi dua langkah (authenticator).
- Akses darurat terkontrol — Akses darurat wajib alasan, berlaku terbatas, dan diberitahukan ke administrator.
- Uang dihitung tepat — Nilai uang disimpan tanpa pembulatan desimal dan nomor invoice berurutan tanpa celah.
Small note under the section: "Pada tahap pengembangan ini UCMS belum digunakan untuk data pasien sungguhan."

### 7. Standar & fleksibilitas (4 tiles)
- Kode diagnosis ICD-10 (WHO 2019 dan ICD-10-CM) sudah tersedia; klinik juga bisa memakai kodenya sendiri.
- Kode pemeriksaan lab LOINC untuk katalog pemeriksaan.
- Tidak terikat satu negara: mata uang, zona waktu, format tanggal, jenis identitas pasien, dan aturan wajib isi bisa diatur.
- Dua cara pakai: cloud untuk banyak klinik, atau server khusus satu klinik.

### 8. Segera hadir (muted tiles, label "Dalam rencana")
Pengingat janji temu · Layar antrean publik · Booking online pasien · Integrasi SATUSEHAT dan BPJS · Klaim elektronik ·
Penjualan obat bebas (OTC) · Bantuan di dalam aplikasi · Mode luring.
Note: "Urutan dan waktu rilis dapat berubah."

### 9. FAQ (accordion)
- Apa itu UCMS? — Sistem manajemen klinik rawat jalan berbasis web dari Syntechmi, mencakup pendaftaran, rekam medis, farmasi, kasir, dan laporan.
- Apakah perlu instalasi? — Tidak. UCMS dibuka lewat browser. Untuk klinik yang membutuhkan, UCMS juga bisa dipasang di server khusus satu klinik.
- Apakah data klinik saya terpisah dari klinik lain? — Ya. Setiap data diikat ke kliniknya dan pemisahannya dijaga oleh database.
- Apakah bisa untuk klinik dengan beberapa cabang? — Ya. Satu klinik bisa memiliki beberapa lokasi, masing-masing dengan zona waktunya, dan pengguna bisa dibatasi per lokasi.
- Apakah sudah terhubung dengan BPJS atau SATUSEHAT? — Belum. Integrasi ini ada dalam rencana.
- Bisakah data lama dipindahkan? — Ya. Data pasien, layanan, tarif, obat, dan penjamin bisa diimpor dari template Excel/CSV; file dicek dulu sebelum diimpor.
- Berapa biayanya? — Model harga sedang difinalkan. Hubungi kami untuk informasi akses awal.
- Kapan bisa dipakai? — UCMS sedang dalam tahap pengembangan. Daftarkan klinik Anda untuk akses awal dan demo.

### 10. Contact / early access form (id="kontak")
- Title: "Tertarik mencoba UCMS?" — "Tinggalkan kontak Anda, tim kami akan menghubungi untuk demo dan akses awal."
- Fields: Nama (required), Nama klinik (required), Kota (optional), E-mail (required, validated), Nomor WhatsApp (optional),
  Jumlah lokasi/cabang (select: 1, 2–5, >5), Pesan (optional, max 1000 chars),
  consent checkbox (required): "Saya setuju data ini digunakan Syntechmi untuk menghubungi saya terkait UCMS."
- Store submissions in the Lovable Cloud / Supabase table `leads` with created_at. Enable Row Level Security:
  anonymous visitors may INSERT only; nobody may SELECT/UPDATE/DELETE from the public site. Add a honeypot field and a
  simple rate limit against spam. Show a success message; never echo the submitted data back.
- Also show: e-mail [CONTACT_EMAIL] and WhatsApp [WHATSAPP_NUMBER] as links.

### 11. Footer
UCMS · © 2026 PT Syntech Mitra Integrasi (Syntechmi) · [OFFICE_ADDRESS] · links: Kebijakan Privasi, Syarat Penggunaan,
Hubungi kami · small line: "ICD-10 © World Health Organization. LOINC® adalah merek dagang terdaftar Regenstrief Institute, Inc."

### Small pages
- /privasi — Kebijakan Privasi of THIS WEBSITE only (what the contact form collects, purpose, storage, how to ask for deletion via
  [CONTACT_EMAIL]). Mark it at the top as "Draf — menunggu tinjauan legal".
- /syarat — Syarat Penggunaan of this website, same "Draf" label.
- 404 page in the same style.

## Technical
- SEO: title "UCMS — Sistem Manajemen Klinik Rawat Jalan", meta description, Open Graph image (navy with logo), hreflang for id/en,
  sitemap.xml, robots.txt, semantic headings (one h1).
- Performance: optimized images (WebP, lazy loading), Lighthouse ≥ 90 on mobile.
- No cookies or analytics trackers for now; if you add analytics later it must be cookieless.
- Accessible: keyboard navigation, focus rings, alt texts, form labels and error messages.
```

---

## Prompt L2 — periksa kejujuran isi

```text
Review every text on the site against my first prompt. Remove anything I did not provide: testimonials, statistics,
customer counts, certifications, integrations, prices, "trusted by", awards, or claims like "100% secure" or "HIPAA compliant".
List what you removed.
```

## Prompt L3 — pasang screenshot

```text
I uploaded product screenshots (synthetic data). Place them:
- hero: [dashboard.png]
- feature tiles: Rekam medis → [encounter.png], Farmasi & stok → [pharmacy.png], Kasir & tagihan → [invoice.png],
  Dasbor & laporan → [reports.png], Antrean → [queue.png]
- add a "Lihat tampilannya" gallery section after the features with all screenshots in a lightbox.
Use a soft browser frame, rounded corners, WebP, lazy loading, meaningful alt texts in both languages.
```

## Prompt L4 — logo dan warna merek

```text
I uploaded the Syntechmi / UCMS logo [logo.svg]. Use it in the header, footer, favicon and Open Graph image.
Keep the Bento palette unless the logo colours clash; if they do, propose adjusted tokens and show me before applying.
```

## Prompt L5 — e-mail pemberitahuan formulir

```text
When a new row is inserted into `leads`, send a notification e-mail to [CONTACT_EMAIL] with the submitted fields
(use a Supabase edge function and the e-mail service secret stored in project secrets, never in code).
Do not send any e-mail to the visitor.
```
