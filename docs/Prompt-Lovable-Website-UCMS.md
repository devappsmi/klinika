# Prompt Lovable — website informasi UCMS

| | |
|---|---|
| **Untuk** | Firman — situs informasi UCMS di Lovable (bukan aplikasi kliniknya) |
| **Dasar** | Fitur yang sudah dibangun di `main` (`docs/Proses-Bisnis-UCMS.md`); teks dari `docs/Copy-Website-UCMS.md` (draf 2) |
| **Isi** | Prompt utama (L1) + prompt lanjutan (L2–L5) |

## Cara pakai

1. Buka Lovable → proyek baru → tempel **Prompt L1** utuh (dari ```` ```text ```` sampai penutupnya).
2. Periksa hasilnya di preview, lalu pakai L2–L5 satu per satu bila perlu.
3. **Sebelum publish**, isi tanda `[...]` di prompt: e-mail kontak dan alamat kantor. Jangan pakai e-mail pribadi;
   sebaiknya alamat kantor seperti `info@…`.
4. **Screenshot:** ambil ulang dari server development dengan **data sintetis** (tampilan "Bento" sekarang;
   gambar di `docs/screenshots/alur-per-peran/` masih tampilan lama "Sky"), lalu unggah lewat Prompt L3.
5. Situs ini **hanya informasi**: tidak ada daftar fitur yang akan datang dan tidak ada janji waktu balasan.
   Teks juga tidak mengklaim sertifikasi, integrasi BPJS/SATUSEHAT, jumlah klinik, testimoni, atau harga.
   Kalau Lovable menambahkannya sendiri, hapus (Prompt L2).
6. Bila teks diubah, ubah dulu `docs/Copy-Website-UCMS.md`, lalu samakan prompt ini.

---

## Prompt L1 — situs lengkap

```text
Build an information website for UCMS (Universal Clinic Management System), a web application for outpatient
clinics made by PT Syntech Mitra Integrasi (Syntechmi), Indonesia.
This is an INFORMATION site only: it does not contain the clinic application itself and has no login.

## Language
- Bahasa Indonesia is the default language; English via a language switch in the header (ID | EN).
- Put all texts in translation files (i18n), no hard-coded strings.
- The Indonesian copy below is FINAL: use it word for word, do not rewrite, shorten or add sentences.
- Translate it faithfully into English with these fixed terms: lokasi → site, penjamin → payer,
  rekam medis → medical record, kunjungan → visit, tutup kasir → cash closing, akses awal → early access.
  English hero: "From registration to the cashier, in one app." Buttons: "Request a demo" · "See features".
  In English placeholders use neutral examples (Dr. Jane Lee, clinic@example.com).

## Honesty rules (very important)
- Use ONLY the facts in this prompt. Do NOT invent: testimonials, customer logos, number of clinics or users,
  ratings, awards, certifications (HIPAA, ISO, SATUSEHAT, BPJS, Kemenkes), integrations, uptime figures, prices,
  roadmap or "coming soon" items, or promises about response times.
- No stock photos of real doctors or patients with fake names. Use abstract illustrations, icons, or the product
  screenshots I will upload later (leave clearly marked placeholders for them).

## Design
- Style "Bento": cool-grey page background #F1F3F8, flat white tiles with 28–32 px rounded corners and a 1 px hairline
  border, deep-navy brand colour #0F1F3D, ONE sunflower highlight #FFD34E (logo mark, status label, one hero accent),
  soft tints for tiles: mint #DDF5EA, coral #FFE1DA, periwinkle #E3E6FF. Pill-shaped buttons. Font: Manrope.
- Primary button: navy with white text; secondary: white with navy border.
- Bento grid of tiles of different sizes for features. Generous spacing, calm and professional — a health product,
  not a startup gimmick. No heavy animations; subtle fade-in only, respecting prefers-reduced-motion.
- Fully responsive (360 px phone to wide desktop), no horizontal scroll. WCAG AA contrast. Dark mode optional
  (if added: sunflower becomes the accent, navy surfaces).
- Logo: text logo "UCMS" with a small sunflower square mark until I upload a logo.

## Page structure (one landing page + /privasi, /syarat, 404)

### Header (sticky, white, pill-shaped on desktop; hamburger on mobile)
Logo "UCMS" · menu: Fitur · Alur kerja · Keamanan · Untuk siapa · FAQ · button "Minta demo" (scrolls to #kontak) · ID | EN

### 1. Hero
- Small label: "Tahap pengembangan · akses awal"
- h1: "Dari pendaftaran sampai kasir, dalam satu aplikasi."
- Subtitle: "UCMS menghubungkan resepsionis, perawat, dokter, farmasi, dan kasir di klinik rawat jalan Anda. Cukup dibuka lewat browser, dan data klinik Anda terpisah dari klinik lain."
- Buttons: "Minta demo" (primary, to #kontak) · "Lihat fitur" (secondary, to #fitur)
- Visual: placeholder for a dashboard screenshot inside a soft browser frame.

### 2. Problem — heading "Klinik sibuk, catatannya tersebar" (3 tiles)
- "Data di banyak tempat" — "Data pasien, rekam medis, resep, dan tagihan tercatat di buku, Excel, dan aplikasi yang berbeda."
- "Antrean sulit dipantau" — "Siapa yang menunggu, siapa yang sedang diperiksa, dan siapa yang belum membayar sulit dilihat sekaligus."
- "Stok dan tagihan tidak cocok" — "Obat keluar tanpa tercatat, dan tagihan ke penjamin terlambat ditagih."

### 3. Workflow (id="alur") — heading "Satu kunjungan, satu alur"
Intro: "Setiap langkah tercatat dan langsung terlihat oleh petugas berikutnya."
Horizontal numbered stepper on desktop, vertical on mobile:
1. "Pendaftaran" — "Cari atau daftarkan pasien. UCMS memeriksa data ganda, lalu memberi nomor antrean."
2. "Triase" — "Perawat mencatat keluhan dan tanda vital."
3. "Pemeriksaan" — "Dokter meninjau alergi, lalu menulis catatan, diagnosis ICD-10, dan rencana."
4. "Resep & penunjang" — "Resep elektronik dan order lab atau radiologi. Hasilnya kembali ke kunjungan yang sama."
5. "Farmasi" — "Obat diserahkan dari batch yang paling dekat kedaluwarsa. Stok berkurang otomatis."
6. "Kasir" — "Tagihan dipecah antara pasien dan penjamin, dibayar, dan dicetak kuitansinya."
7. "Laporan" — "Ringkasan harian dan laporan per periode untuk pemilik klinik."

### 4. Features (id="fitur") — heading "Semua yang dibutuhkan klinik rawat jalan"
Intro: "Setiap fitur di bawah sudah tersedia di UCMS versi pengembangan."
Bento grid, 12 tiles with an icon each; make "Rekam medis", "Kasir" and "Dasbor & laporan" larger:
- "Pasien" — "Pendaftaran dengan pemeriksaan data ganda, nomor rekam medis otomatis, catatan alergi, persetujuan pasien, dan data penjamin."
- "Janji temu" — "Jadwal dokter dengan slot atau kuota. Konfirmasi, jadwal ulang, pencatatan tidak hadir, dan check-in."
- "Antrean" — "Nomor antrean harian per lokasi. Panggil pasien dan pantau statusnya sampai selesai."
- "Rekam medis" — "Tanda vital, catatan, diagnosis ICD-10, dan tindakan. Tersimpan otomatis dan ditandatangani dokter."
- "Pemeriksaan alergi" — "Layar pemeriksaan terbuka setelah dokter meninjau alergi pasien. Resep dan penyerahan obat juga memeriksanya."
- "Resep elektronik" — "Dari katalog obat atau teks bebas, dicetak dengan kop klinik. Obat yang terlewat bisa ditambahkan dengan alasan."
- "Lab & radiologi" — "Order pemeriksaan dengan kode LOINC, hasil dengan tanda rendah/tinggi otomatis, dan laporan PDF dari lab luar."
- "Farmasi & stok" — "Penerimaan barang per batch, kartu stok, stock opname, serta peringatan stok minimum dan kedaluwarsa."
- "Kasir" — "Tagihan dari kunjungan, pembayaran sebagian atau lunas, refund dengan persetujuan, dan tutup kasir harian."
- "Penjamin & klaim" — "Daftar harga dan kontrak tiap penjamin. Tagihan dipecah otomatis, klaim tercatat, dan umur piutang terpantau."
- "Dasbor & laporan" — "Ringkasan harian sesuai peran. Laporan pendapatan, piutang, pajak, kunjungan, diagnosis, dan stok; ekspor Excel, CSV, PDF."
- "Pengaturan klinik" — "Panduan penyiapan, beberapa lokasi, pengguna dan peran, tarif, template cetak, dan impor data dari Excel."

### 5. Roles (id="peran") — heading "Setiap peran mendapat layar yang dibutuhkannya"
7 cards:
- "Pemilik & manajer" — "Melihat ringkasan dan laporan klinik, tanpa membuka isi rekam medis pasien."
- "Administrator klinik" — "Menyiapkan klinik, pengguna, tarif, dan pengaturan."
- "Dokter" — "Memeriksa, mendiagnosis, meresepkan, dan menandatangani rekam medis."
- "Perawat" — "Mencatat triase dan tanda vital."
- "Resepsionis" — "Mendaftarkan pasien, mengatur janji temu, dan mengelola antrean."
- "Farmasi" — "Menyerahkan obat dan mengelola stok."
- "Kasir" — "Membuat tagihan, menerima pembayaran, dan menutup kasir."
Line below the cards: "Setiap pengguna hanya melihat menu sesuai perannya. Peran bisa diubah dan dibatasi per lokasi."

### 6. Security (id="keamanan", navy background, white text) — heading "Data pasien Anda, terjaga"
Intro: "Keamanan tidak hanya diatur di aplikasi, tetapi juga dijaga langsung oleh database."
6 items:
- "Terpisah dari klinik lain" — "Setiap data terikat ke kliniknya. Pemisahan ini dijaga oleh database (Row Level Security)."
- "Setiap perubahan tercatat" — "Jejak audit mencatat siapa mengubah apa dan kapan, termasuk siapa yang membuka rekam medis."
- "Rekam medis tidak bisa diubah diam-diam" — "Rekam medis, tagihan, dan pembayaran yang sudah final tidak bisa dihapus. Perbaikan tercatat sebagai koreksi."
- "Akses sesuai peran" — "Izin per peran dan per lokasi, batas waktu sesi, dan verifikasi dua langkah dengan aplikasi authenticator."
- "Akses darurat terkendali" — "Akses darurat wajib disertai alasan, berlaku paling lama 4 jam, dan langsung diberitahukan ke administrator."
- "Angka uang yang tepat" — "Nilai uang dihitung tanpa pembulatan desimal, dan nomor invoice berurutan tanpa celah."
Small note: "UCMS masih dalam tahap pengembangan dan belum dipakai untuk data pasien sungguhan."

### 7. Standards — heading "Siap untuk aturan klinik Anda" (4 tiles)
- "ICD-10 tersedia" — "Kode diagnosis ICD-10 WHO dan ICD-10-CM sudah termasuk. Klinik juga bisa memakai kodenya sendiri."
- "Kode lab LOINC" — "Katalog pemeriksaan lab memakai kode LOINC."
- "Sesuai negara Anda" — "Mata uang, zona waktu, format tanggal, jenis identitas pasien, dan isian wajib bisa diatur."
- "Dua cara pakai" — "Di cloud bersama klinik lain dengan data terpisah, atau di server khusus untuk satu klinik."

### 8. FAQ (id="faq", accordion)
- "Apa itu UCMS?" — "Aplikasi web untuk mengelola klinik rawat jalan: pendaftaran, antrean, rekam medis, resep, farmasi, kasir, dan laporan. Dikembangkan oleh Syntechmi."
- "Apakah perlu memasang aplikasi?" — "Tidak. UCMS dibuka lewat browser di komputer atau tablet. Klinik yang membutuhkan juga bisa memakai server khusus."
- "Apakah data klinik saya terpisah dari klinik lain?" — "Ya. Setiap data terikat ke kliniknya, dan pemisahan itu dijaga oleh database, bukan hanya oleh aplikasi."
- "Bisakah dipakai klinik dengan beberapa lokasi?" — "Bisa. Satu klinik dapat memiliki beberapa lokasi, masing-masing dengan zona waktunya. Pengguna bisa dibatasi ke lokasi tertentu."
- "Apakah sudah terhubung dengan BPJS atau SATUSEHAT?" — "Belum. Saat ini UCMS belum terhubung dengan sistem pemerintah atau penjamin mana pun."
- "Bisakah data lama dipindahkan?" — "Bisa. Data pasien, layanan, tarif, obat, dan penjamin diimpor dari template Excel atau CSV. File diperiksa dulu, dan bila ada baris yang salah, tidak ada yang diimpor sampai diperbaiki."
- "Berapa biayanya?" — "Model harga sedang difinalkan. Hubungi kami untuk informasi akses awal."
- "Kapan UCMS bisa dipakai?" — "UCMS sedang dalam tahap pengembangan. Tinggalkan kontak Anda, dan kami akan menghubungi untuk demo dan akses awal."

### 9. Contact form (id="kontak") — heading "Ingin melihat UCMS?"
Intro: "Tinggalkan kontak Anda. Tim kami akan menghubungi Anda untuk menjadwalkan demo."
Fields (label · placeholder · error message):
- "Nama Anda" · "contoh: dr. Rina" · "Isi nama Anda." (required)
- "Nama klinik" · "contoh: Klinik Sehat Bersama" · "Isi nama klinik." (required)
- "Kota (opsional)" · "contoh: Bandung"
- "E-mail" · "nama@klinik.com" · "Periksa lagi alamat e-mail Anda, misalnya nama@klinik.com." (required, validated)
- "Nomor WhatsApp (opsional)" · "contoh: 0812 3456 7890" · "Nomor hanya boleh berisi angka, spasi, atau tanda +."
- "Jumlah lokasi klinik" · select "Pilih": "1 lokasi" / "2–5 lokasi" / "Lebih dari 5" · "Pilih jumlah lokasi." (required)
- "Pesan (opsional)" · "Ceritakan kebutuhan klinik Anda" · "Pesan maksimal 1.000 karakter." (max 1000)
- Checkbox (required): "Saya setuju data ini dipakai Syntechmi untuk menghubungi saya tentang UCMS." · error "Centang persetujuan agar kami bisa menghubungi Anda."
Button: "Kirim permintaan demo" (while sending: "Mengirim…", button disabled, ignore double clicks).
Success: "Terima kasih, permintaan Anda sudah kami terima." (no promise of a response time)
Failure: "Permintaan belum terkirim. Koneksi terputus atau server sedang sibuk. Coba lagi beberapa saat lagi, atau kirim e-mail ke [CONTACT_EMAIL]."
Too many attempts: "Anda sudah mengirim beberapa permintaan. Tunggu beberapa menit sebelum mencoba lagi."
Under the button: "Data Anda hanya dipakai untuk menghubungi Anda tentang UCMS. Baca Kebijakan Privasi." (link to /privasi)
Storage: Lovable Cloud / Supabase table `leads` with created_at. Row Level Security on: anonymous visitors may INSERT only;
nobody may SELECT/UPDATE/DELETE from the public site. Honeypot field and a simple rate limit against spam.
Never echo the submitted data back.

### 10. Footer
- "UCMS — sistem manajemen klinik rawat jalan dari PT Syntech Mitra Integrasi (Syntechmi)."
- [OFFICE_ADDRESS] · [CONTACT_EMAIL]
- Links: "Kebijakan Privasi" · "Syarat Penggunaan" · "Hubungi kami"
- "© 2026 PT Syntech Mitra Integrasi"
- "ICD-10 © World Health Organization. LOINC® adalah merek dagang terdaftar milik Regenstrief Institute, Inc."

### Small pages
- /privasi — privacy policy of THIS WEBSITE only (what the contact form collects, purpose, storage, how to ask for
  deletion via [CONTACT_EMAIL]). Label at the top: "Draf — menunggu tinjauan legal".
- /syarat — terms of use of this website, same "Draf" label.
- 404: heading "Halaman tidak ditemukan", text "Alamat yang Anda buka tidak ada atau sudah dipindahkan.", button "Kembali ke beranda".

## Technical
- SEO: title "UCMS — Aplikasi Manajemen Klinik Rawat Jalan"; meta description "Pendaftaran, antrean, rekam medis, resep,
  farmasi, kasir, dan laporan klinik rawat jalan dalam satu aplikasi web. Data tiap klinik terpisah."; Open Graph title
  "UCMS — dari pendaftaran sampai kasir, dalam satu aplikasi" with a navy OG image and the logo; hreflang id/en;
  sitemap.xml, robots.txt; one h1, semantic headings.
- Performance: optimized images (WebP, lazy loading), Lighthouse ≥ 90 on mobile.
- No cookies or analytics trackers for now; if analytics is added later it must be cookieless.
- Accessible: keyboard navigation, visible focus rings, alt texts, labelled form fields with error messages linked to them.
```

---

## Prompt L2 — periksa kejujuran isi

```text
Compare every visible text on the site with my first prompt. Restore my exact Indonesian copy where you changed it, and
remove anything I did not provide: testimonials, statistics, customer counts, certifications, integrations, prices,
"coming soon" or roadmap items, response-time promises, "trusted by", awards, or claims like "100% secure".
List what you removed or restored.
```

## Prompt L3 — pasang screenshot

```text
I uploaded product screenshots (synthetic data). Place them:
- hero: [dashboard.png]
- feature tiles: Rekam medis → [encounter.png], Farmasi & stok → [pharmacy.png], Kasir → [invoice.png],
  Dasbor & laporan → [reports.png], Antrean → [queue.png]
- add a section "Lihat tampilannya" (EN: "See it in action") after the features with all screenshots in a lightbox.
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
