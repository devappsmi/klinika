# Prompt Lovable — website informasi UCMS

| | |
|---|---|
| **Untuk** | Firman — situs informasi UCMS di Lovable (bukan aplikasi kliniknya) |
| **Dasar** | Fitur yang sudah dibangun di `main` (`docs/Proses-Bisnis-UCMS.md`); teks dari `docs/Copy-Website-UCMS.md` (draf 3) |
| **Pratinjau** | https://claude.ai/artifact/MpPtEvYjSBcKo4Zu7qCdAC |
| **Isi** | Prompt utama (L1) + prompt lanjutan (L2–L5) |

## Cara pakai

1. Buka Lovable → proyek baru → tempel **Prompt L1** utuh (dari ```` ```text ```` sampai penutupnya).
2. Periksa hasilnya di preview, lalu pakai L2–L5 satu per satu bila perlu.
3. **Sebelum publish**, isi tanda `[...]` di prompt: e-mail kontak dan alamat kantor. Jangan pakai e-mail pribadi;
   sebaiknya alamat kantor seperti `info@…`.
4. **Screenshot:** ambil ulang dari server development dengan **data sintetis** (tampilan "Bento" sekarang;
   gambar di `docs/screenshots/alur-per-peran/` masih tampilan lama "Sky"), lalu unggah lewat Prompt L3.
5. Situs ini **hanya informasi**: bahasa Inggris bawaan, pilihan Indonesia; pilihan tema; tanpa tombol "Minta demo",
   tanpa daftar fitur yang akan datang, tanpa janji waktu balasan, tanpa FAQ BPJS/SATUSEHAT. Kalau Lovable menambah
   klaim sendiri (testimoni, sertifikasi, harga, integrasi), hapus dengan Prompt L2.
6. Bila teks diubah, ubah dulu `docs/Copy-Website-UCMS.md`, lalu samakan prompt ini.

---

## Prompt L1 — situs lengkap

```text
Build an information website for UCMS (Universal Clinic Management System), a web application for outpatient
clinics made by PT Syntech Mitra Integrasi (Syntechmi), Indonesia.
This is an INFORMATION site only: it does not contain the clinic application itself and has no login.

## Language
- ENGLISH is the default language. Bahasa Indonesia is available through a language switch in the header (EN | ID).
  Remember the visitor's choice (localStorage, wrapped in try/catch); set <html lang> accordingly.
- Put all texts in translation files (i18n: en.json and id.json), no hard-coded strings.
- The English copy and the Indonesian copy below are FINAL: use them word for word. Do not rewrite, shorten or add sentences.

## Themes
- A theme switch in the header with three choices: Light, Dark, System (Indonesian: Terang, Gelap, Sistem).
  Icon buttons (sun, moon, monitor) with the labels as aria-label and tooltip; the active one is highlighted.
- System follows prefers-color-scheme. Remember the choice (localStorage, try/catch).
- Define every colour as a CSS variable; the dark theme redefines the variables (see Design).

## Honesty rules (very important)
- Use ONLY the facts in this prompt. Do NOT invent: testimonials, customer logos, number of clinics or users,
  ratings, awards, certifications (HIPAA, ISO, SATUSEHAT, BPJS, Kemenkes), integrations, uptime figures, prices,
  roadmap or "coming soon" items, or promises about response times.
- Do NOT add "Request a demo" / "Book a demo" buttons or links in the header, hero or menu.
- No stock photos of real doctors or patients with fake names. Use abstract illustrations, icons, or the product
  screenshots I will upload later (leave clearly marked placeholders for them).

## Design
- Style "Bento": cool-grey page background #F1F3F8, flat white tiles with 28–32 px rounded corners and a 1 px hairline
  border, deep-navy brand colour #0F1F3D, ONE sunflower highlight #FFD34E (logo mark, status label, one accent in the
  hero illustration), soft tints for tiles: mint #DDF5EA, coral #FFE1DA, periwinkle #E3E6FF. Pill-shaped buttons. Font: Manrope.
- Dark theme: page #0A1121, tiles #121B2F, hairline #24304A, text #E9EDF6, muted text #A4AFC5; the sunflower #FFD34E
  becomes the brand colour (primary buttons sunflower with navy text); tints become deep versions (mint #16362C,
  coral #3E231D, periwinkle #222A50); the navy band becomes #16233F.
- Primary button: navy with white text (dark theme: sunflower with navy text); secondary: tile colour with an ink border.
- Bento grid of tiles of different sizes for features. Generous spacing, calm and professional — a health product,
  not a startup gimmick. No heavy animations; a subtle rise on load only, never starting invisible, respecting
  prefers-reduced-motion.
- Fully responsive (360 px phone to wide desktop), no horizontal scroll. WCAG AA contrast in both themes.
  Below 640 px the language and theme switches move into the hamburger menu.
- Logo: text logo "UCMS" with a small sunflower square mark until I upload a logo.

## Page structure (one landing page + /privacy, /terms, 404)

### Header (sticky, pill-shaped bar)
Logo "UCMS" · menu: Features · Workflow · Security · Who it's for · FAQ · language switch EN | ID · theme switch.
Hamburger "Menu" below 1000 px. No demo button.

### 1. Hero
- Small label: "In development · early access"
- h1: "From registration to the cashier, in one app."
- Subtitle: "UCMS connects the receptionists, nurses, doctors, pharmacy and cashiers of your outpatient clinic. It runs in the browser, and your clinic's data is kept separate from every other clinic."
- One secondary button: "See features" (scrolls to #features).
- Visual: placeholder for a dashboard screenshot in a navy tile, caption "Illustration. The real dashboard screenshot (synthetic data) will follow."

### 2. Problem — label "The problem", heading "A busy clinic, records everywhere" (3 tinted tiles: coral, periwinkle, mint)
- "Data in many places" — "Patient details, medical records, prescriptions and bills live in notebooks, spreadsheets and separate apps."
- "A queue that is hard to follow" — "Who is waiting, who is with the doctor and who still has to pay is hard to see at a glance."
- "Stock and bills that don't match" — "Medicines leave the shelf unrecorded, and bills to payers go out late."

### 3. Workflow (id="workflow") — label "Workflow", heading "One visit, one flow"
Intro: "Every step is recorded and visible to the next person straight away."
Numbered steps, 7 across on wide screens, 4 per row on tablets, a vertical list on phones:
1. "Registration" — "Find or register the patient. UCMS checks for duplicates, then issues a queue number."
2. "Triage" — "The nurse records the complaint and vital signs."
3. "Consultation" — "The doctor reviews allergies, then writes notes, ICD-10 diagnoses and the plan."
4. "Prescriptions & tests" — "Electronic prescriptions and lab or radiology orders. Results come back to the same visit."
5. "Pharmacy" — "Medicines are dispensed from the batch that expires first. Stock goes down automatically."
6. "Cashier" — "The bill is split between patient and payer, paid, and a receipt is printed."
7. "Reports" — "Daily summaries and period reports for the clinic owner."

### 4. Features (id="features") — label "Features", heading "Everything an outpatient clinic needs"
Intro: "Every feature below is already available in the development version of UCMS."
Bento grid of 3 columns, 12 tiles with a line icon each; "Medical records" (navy), "Cashier" (mint) and
"Dashboard & reports" (periwinkle) span two columns:
- "Patients" — "Registration with duplicate checks, automatic medical record numbers, allergies, patient consent and payer details."
- "Appointments" — "Doctor schedules with timed slots or quotas. Confirmation, rescheduling, no-show tracking and check-in."
- "Queue" — "Daily queue numbers per site. Call patients and follow their status until they are done."
- "Medical records" — "Vital signs, notes, ICD-10 diagnoses and procedures. Saved automatically and signed by the doctor."
- "Allergy check" — "The consultation screen opens only after the doctor has reviewed the patient's allergies. Prescribing and dispensing check them too."
- "Electronic prescriptions" — "From the medication catalog or free text, printed on the clinic letterhead. A missed medicine can be added later with a reason."
- "Lab & radiology" — "Test orders with LOINC codes, results flagged low or high automatically, and PDF reports from outside labs."
- "Pharmacy & stock" — "Goods received by batch, stock card, stock counts, and alerts for low stock and expiry."
- "Cashier" — "Bills from the visit, partial or full payment, refunds with approval, and daily cash closing."
- "Payers & claims" — "Each payer's own price list and contracts. Bills split automatically, claims recorded and receivables aged."
- "Dashboard & reports" — "A daily summary for each role. Revenue, receivables, tax, visits, diagnoses and stock reports; export to Excel, CSV or PDF."
- "Clinic settings" — "Setup wizard, multiple sites, users and roles, prices, print templates, and data import from Excel."

### 5. Roles (id="roles") — label "Who it's for", heading "Every role gets the screens it needs"
7 cards (the first one wider, periwinkle):
- "Owners & managers" — "See clinic summaries and reports without opening patients' medical records."
- "Clinic administrator" — "Sets up the clinic, users, prices and settings."
- "Doctors" — "Examine, diagnose, prescribe and sign medical records."
- "Nurses" — "Record triage and vital signs."
- "Receptionists" — "Register patients, manage appointments and run the queue."
- "Pharmacy" — "Dispense medicines and manage stock."
- "Cashiers" — "Create bills, take payments and close the cash register."
Line below: "Each user only sees the menus of their role. Roles can be changed and limited to a site."

### 6. Security (id="security", navy band) — label "Security & privacy", heading "Your patients' data, protected"
Intro: "Security is not only handled in the app: the database enforces it as well."
- "Separate from other clinics" — "All data belongs to its clinic. The database itself keeps clinics apart (Row Level Security)."
- "Every change recorded" — "The audit trail records who changed what and when, including who opened a medical record."
- "No silent changes to records" — "Signed medical records, bills and payments cannot be deleted. Fixes are recorded as corrections."
- "Access by role" — "Permissions per role and per site, session time limits, and two-step verification with an authenticator app."
- "Controlled emergency access" — "Emergency access needs a written reason, lasts at most 4 hours, and notifies the administrators at once."
- "Exact money figures" — "Amounts are calculated without decimal rounding errors, and invoice numbers run in sequence with no gaps."
Small note: "UCMS is still in development and is not yet used with real patient data."

### 7. Standards — label "Standards", heading "Ready for your clinic's rules" (4 tiles, each with a small grey chip)
- chip "J06.9" · "ICD-10 included" — "ICD-10 (WHO) and ICD-10-CM diagnosis codes are included. Clinics can also use their own codes."
- chip "718-7" · "LOINC lab codes" — "The lab test catalog uses LOINC codes."
- chip "IDR · UTC+7" · "Fits your country" — "Currency, time zone, date format, patient ID types and required fields can all be configured."
- chip "Cloud · Server" · "Two ways to run it" — "In the cloud alongside other clinics, with data kept separate, or on a dedicated server for one clinic."

### 8. FAQ (id="faq") — heading "Frequently asked questions" (accordion, first one open)
- "What is UCMS?" — "A web application for running an outpatient clinic: registration, queue, medical records, prescriptions, pharmacy, cashier and reports. Developed by Syntechmi."
- "Do I need to install anything?" — "No. UCMS runs in the browser on a computer or tablet. Clinics that need it can also use a dedicated server."
- "Is my clinic's data separate from other clinics?" — "Yes. All data belongs to its clinic, and the database itself keeps clinics apart, not just the application."
- "Can a clinic with several sites use it?" — "Yes. One clinic can have several sites, each with its own time zone. Users can be limited to particular sites."
- "Can we bring our existing data?" — "Yes. Patients, services, prices, medicines and payers are imported from Excel or CSV templates. Files are checked first, and if any row is wrong, nothing is imported until it is fixed."
- "How much does it cost?" — "Pricing is being finalised. Contact us for early-access information."
- "When can we start using UCMS?" — "UCMS is in development. Leave your details and we will contact you about a demo and early access."

### 9. Contact (id="contact") — label "Contact", heading "Want to see UCMS?"
Intro tile (mint): "Leave your details and our team will contact you to arrange a demo." and "Or e-mail [CONTACT_EMAIL]".
Form fields (label · placeholder · error):
- "Your name" · "e.g. Dr. Jane Lee" · "Enter your name." (required)
- "Clinic name" · "e.g. Riverside Family Clinic" · "Enter the clinic name." (required)
- "City (optional)" · "e.g. Jakarta"
- "E-mail" · "name@clinic.com" · "Check your e-mail address, for example name@clinic.com." (required, validated)
- "WhatsApp number (optional)" · "e.g. +62 812 3456 7890" · "Use digits, spaces or + only."
- "Number of clinic sites" · select "Choose": "1 site" / "2–5 sites" / "More than 5" · "Choose the number of sites." (required)
- "Message (optional)" · "Tell us what your clinic needs" · "Up to 1,000 characters." (max 1000)
- Checkbox (required): "I agree that Syntechmi may use these details to contact me about UCMS." · "Tick the box so we can contact you."
Button "Send demo request" (while sending: "Sending…", disabled, ignore double clicks).
Success: "Thank you, we have received your request."
Failure: "Your request was not sent. The connection dropped or the server is busy. Try again in a moment, or e-mail [CONTACT_EMAIL]."
Too many attempts: "You have sent several requests. Wait a few minutes before trying again."
Under the button: "Your details are only used to contact you about UCMS. Read the Privacy Policy." (link to /privacy)
Storage: Lovable Cloud / Supabase table `leads` with created_at and the chosen language. Row Level Security on:
anonymous visitors may INSERT only; nobody may SELECT/UPDATE/DELETE from the public site. Honeypot field and a simple
rate limit against spam. Never echo the submitted data back.

### 10. Footer
- "UCMS — outpatient clinic management system by PT Syntech Mitra Integrasi (Syntechmi)."
- [OFFICE_ADDRESS] · [CONTACT_EMAIL]
- Links: "Privacy Policy" · "Terms of Use" · "Contact us"
- "© 2026 PT Syntech Mitra Integrasi"
- "ICD-10 © World Health Organization. LOINC® is a registered trademark of Regenstrief Institute, Inc."

### Small pages
- /privacy — privacy policy of THIS WEBSITE only (what the contact form collects, purpose, storage, how to ask for
  deletion via [CONTACT_EMAIL]). Label at the top: "Draft — awaiting legal review" / "Draf — menunggu tinjauan legal".
- /terms — terms of use of this website, same draft label.
- 404: "Page not found" — "The page you opened does not exist or has moved." — button "Back to home".

## Indonesian copy (id.json) — same order, word for word
Header: Fitur · Alur kerja · Keamanan · Untuk siapa · FAQ · Menu · tema: Terang / Gelap / Sistem · Bahasa / Tema (aria)
Hero: "Tahap pengembangan · akses awal" · "Dari pendaftaran sampai kasir, dalam satu aplikasi." ·
"UCMS menghubungkan resepsionis, perawat, dokter, farmasi, dan kasir di klinik rawat jalan Anda. Cukup dibuka lewat browser, dan data klinik Anda terpisah dari klinik lain." ·
button "Lihat fitur" · caption "Ilustrasi. Screenshot dasbor asli (data sintetis) menyusul."
Problem: "Masalah" · "Klinik sibuk, catatannya tersebar" ·
"Data di banyak tempat" — "Data pasien, rekam medis, resep, dan tagihan tercatat di buku, Excel, dan aplikasi yang berbeda." ·
"Antrean sulit dipantau" — "Siapa yang menunggu, siapa yang sedang diperiksa, dan siapa yang belum membayar sulit dilihat sekaligus." ·
"Stok dan tagihan tidak cocok" — "Obat keluar tanpa tercatat, dan tagihan ke penjamin terlambat ditagih."
Workflow: "Alur kerja" · "Satu kunjungan, satu alur" · "Setiap langkah tercatat dan langsung terlihat oleh petugas berikutnya." ·
1 "Pendaftaran" — "Cari atau daftarkan pasien. UCMS memeriksa data ganda, lalu memberi nomor antrean." ·
2 "Triase" — "Perawat mencatat keluhan dan tanda vital." ·
3 "Pemeriksaan" — "Dokter meninjau alergi, lalu menulis catatan, diagnosis ICD-10, dan rencana." ·
4 "Resep & penunjang" — "Resep elektronik dan order lab atau radiologi. Hasilnya kembali ke kunjungan yang sama." ·
5 "Farmasi" — "Obat diserahkan dari batch yang paling dekat kedaluwarsa. Stok berkurang otomatis." ·
6 "Kasir" — "Tagihan dipecah antara pasien dan penjamin, dibayar, dan dicetak kuitansinya." ·
7 "Laporan" — "Ringkasan harian dan laporan per periode untuk pemilik klinik."
Features: "Fitur" · "Semua yang dibutuhkan klinik rawat jalan" · "Setiap fitur di bawah sudah tersedia di UCMS versi pengembangan." ·
"Pasien" — "Pendaftaran dengan pemeriksaan data ganda, nomor rekam medis otomatis, catatan alergi, persetujuan pasien, dan data penjamin." ·
"Janji temu" — "Jadwal dokter dengan slot atau kuota. Konfirmasi, jadwal ulang, pencatatan tidak hadir, dan check-in." ·
"Antrean" — "Nomor antrean harian per lokasi. Panggil pasien dan pantau statusnya sampai selesai." ·
"Rekam medis" — "Tanda vital, catatan, diagnosis ICD-10, dan tindakan. Tersimpan otomatis dan ditandatangani dokter." ·
"Pemeriksaan alergi" — "Layar pemeriksaan terbuka setelah dokter meninjau alergi pasien. Resep dan penyerahan obat juga memeriksanya." ·
"Resep elektronik" — "Dari katalog obat atau teks bebas, dicetak dengan kop klinik. Obat yang terlewat bisa ditambahkan dengan alasan." ·
"Lab & radiologi" — "Order pemeriksaan dengan kode LOINC, hasil dengan tanda rendah/tinggi otomatis, dan laporan PDF dari lab luar." ·
"Farmasi & stok" — "Penerimaan barang per batch, kartu stok, stock opname, serta peringatan stok minimum dan kedaluwarsa." ·
"Kasir" — "Tagihan dari kunjungan, pembayaran sebagian atau lunas, refund dengan persetujuan, dan tutup kasir harian." ·
"Penjamin & klaim" — "Daftar harga dan kontrak tiap penjamin. Tagihan dipecah otomatis, klaim tercatat, dan umur piutang terpantau." ·
"Dasbor & laporan" — "Ringkasan harian sesuai peran. Laporan pendapatan, piutang, pajak, kunjungan, diagnosis, dan stok; ekspor Excel, CSV, PDF." ·
"Pengaturan klinik" — "Panduan penyiapan, beberapa lokasi, pengguna dan peran, tarif, template cetak, dan impor data dari Excel."
Roles: "Untuk siapa" · "Setiap peran mendapat layar yang dibutuhkannya" ·
"Pemilik & manajer" — "Melihat ringkasan dan laporan klinik, tanpa membuka isi rekam medis pasien." ·
"Administrator klinik" — "Menyiapkan klinik, pengguna, tarif, dan pengaturan." ·
"Dokter" — "Memeriksa, mendiagnosis, meresepkan, dan menandatangani rekam medis." ·
"Perawat" — "Mencatat triase dan tanda vital." ·
"Resepsionis" — "Mendaftarkan pasien, mengatur janji temu, dan mengelola antrean." ·
"Farmasi" — "Menyerahkan obat dan mengelola stok." ·
"Kasir" — "Membuat tagihan, menerima pembayaran, dan menutup kasir." ·
"Setiap pengguna hanya melihat menu sesuai perannya. Peran bisa diubah dan dibatasi per lokasi."
Security: "Keamanan & privasi" · "Data pasien Anda, terjaga" · "Keamanan tidak hanya diatur di aplikasi, tetapi juga dijaga langsung oleh database." ·
"Terpisah dari klinik lain" — "Setiap data terikat ke kliniknya. Pemisahan ini dijaga oleh database (Row Level Security)." ·
"Setiap perubahan tercatat" — "Jejak audit mencatat siapa mengubah apa dan kapan, termasuk siapa yang membuka rekam medis." ·
"Rekam medis tidak bisa diubah diam-diam" — "Rekam medis, tagihan, dan pembayaran yang sudah final tidak bisa dihapus. Perbaikan tercatat sebagai koreksi." ·
"Akses sesuai peran" — "Izin per peran dan per lokasi, batas waktu sesi, dan verifikasi dua langkah dengan aplikasi authenticator." ·
"Akses darurat terkendali" — "Akses darurat wajib disertai alasan, berlaku paling lama 4 jam, dan langsung diberitahukan ke administrator." ·
"Angka uang yang tepat" — "Nilai uang dihitung tanpa pembulatan desimal, dan nomor invoice berurutan tanpa celah." ·
"UCMS masih dalam tahap pengembangan dan belum dipakai untuk data pasien sungguhan."
Standards: "Standar" · "Siap untuk aturan klinik Anda" ·
"ICD-10 tersedia" — "Kode diagnosis ICD-10 WHO dan ICD-10-CM sudah termasuk. Klinik juga bisa memakai kodenya sendiri." ·
"Kode lab LOINC" — "Katalog pemeriksaan lab memakai kode LOINC." ·
"Sesuai negara Anda" — "Mata uang, zona waktu, format tanggal, jenis identitas pasien, dan isian wajib bisa diatur." ·
"Dua cara pakai" — "Di cloud bersama klinik lain dengan data terpisah, atau di server khusus untuk satu klinik."
FAQ: "Pertanyaan yang sering diajukan" ·
"Apa itu UCMS?" — "Aplikasi web untuk mengelola klinik rawat jalan: pendaftaran, antrean, rekam medis, resep, farmasi, kasir, dan laporan. Dikembangkan oleh Syntechmi." ·
"Apakah perlu memasang aplikasi?" — "Tidak. UCMS dibuka lewat browser di komputer atau tablet. Klinik yang membutuhkan juga bisa memakai server khusus." ·
"Apakah data klinik saya terpisah dari klinik lain?" — "Ya. Setiap data terikat ke kliniknya, dan pemisahan itu dijaga oleh database, bukan hanya oleh aplikasi." ·
"Bisakah dipakai klinik dengan beberapa lokasi?" — "Bisa. Satu klinik dapat memiliki beberapa lokasi, masing-masing dengan zona waktunya. Pengguna bisa dibatasi ke lokasi tertentu." ·
"Bisakah data lama dipindahkan?" — "Bisa. Data pasien, layanan, tarif, obat, dan penjamin diimpor dari template Excel atau CSV. File diperiksa dulu, dan bila ada baris yang salah, tidak ada yang diimpor sampai diperbaiki." ·
"Berapa biayanya?" — "Model harga sedang difinalkan. Hubungi kami untuk informasi akses awal." ·
"Kapan UCMS bisa dipakai?" — "UCMS sedang dalam tahap pengembangan. Tinggalkan kontak Anda, dan kami akan menghubungi untuk demo dan akses awal."
Contact: "Kontak" · "Ingin melihat UCMS?" · "Tinggalkan kontak Anda. Tim kami akan menghubungi Anda untuk menjadwalkan demo." · "Atau kirim e-mail ke [CONTACT_EMAIL]" ·
"Nama Anda" · "contoh: dr. Rina" · "Isi nama Anda." ·
"Nama klinik" · "contoh: Klinik Sehat Bersama" · "Isi nama klinik." ·
"Kota (opsional)" · "contoh: Bandung" ·
"E-mail" · "nama@klinik.com" · "Periksa lagi alamat e-mail Anda, misalnya nama@klinik.com." ·
"Nomor WhatsApp (opsional)" · "contoh: 0812 3456 7890" · "Nomor hanya boleh berisi angka, spasi, atau tanda +." ·
"Jumlah lokasi klinik" · "Pilih" / "1 lokasi" / "2–5 lokasi" / "Lebih dari 5" · "Pilih jumlah lokasi." ·
"Pesan (opsional)" · "Ceritakan kebutuhan klinik Anda" · "Pesan maksimal 1.000 karakter." ·
"Saya setuju data ini dipakai Syntechmi untuk menghubungi saya tentang UCMS." · "Centang persetujuan agar kami bisa menghubungi Anda." ·
"Kirim permintaan demo" · "Mengirim…" · "Terima kasih, permintaan Anda sudah kami terima." ·
"Permintaan belum terkirim. Koneksi terputus atau server sedang sibuk. Coba lagi beberapa saat lagi, atau kirim e-mail ke [CONTACT_EMAIL]." ·
"Anda sudah mengirim beberapa permintaan. Tunggu beberapa menit sebelum mencoba lagi." ·
"Data Anda hanya dipakai untuk menghubungi Anda tentang UCMS. Baca Kebijakan Privasi."
Footer: "UCMS — sistem manajemen klinik rawat jalan dari PT Syntech Mitra Integrasi (Syntechmi)." · "Kebijakan Privasi" · "Syarat Penggunaan" · "Hubungi kami" ·
"ICD-10 © World Health Organization. LOINC® adalah merek dagang terdaftar milik Regenstrief Institute, Inc."
404: "Halaman tidak ditemukan" — "Alamat yang Anda buka tidak ada atau sudah dipindahkan." — "Kembali ke beranda"

## Technical
- SEO per language: EN title "UCMS — Outpatient Clinic Management Software", EN description "Registration, queue, medical
  records, prescriptions, pharmacy, cashier and reports for outpatient clinics in one web app. Each clinic's data is kept
  separate."; ID title "UCMS — Aplikasi Manajemen Klinik Rawat Jalan", ID description "Pendaftaran, antrean, rekam medis,
  resep, farmasi, kasir, dan laporan klinik rawat jalan dalam satu aplikasi web. Data tiap klinik terpisah.";
  Open Graph image navy with the logo; hreflang en/id; sitemap.xml, robots.txt; one h1, semantic headings.
- Performance: optimized images (WebP, lazy loading), Lighthouse ≥ 90 on mobile.
- No cookies or analytics trackers for now; if analytics is added later it must be cookieless.
- Accessible: keyboard navigation, visible focus rings, alt texts, labelled form fields with error messages linked to them,
  aria-pressed on the language and theme buttons.
```

---

## Prompt L2 — periksa kejujuran isi

```text
Compare every visible text on the site, in English and in Indonesian, with my first prompt. Restore my exact copy where
you changed it, and remove anything I did not provide: testimonials, statistics, customer counts, certifications,
integrations, prices, "coming soon" or roadmap items, response-time promises, "Request a demo" buttons in the header or
hero, "trusted by", awards, or claims like "100% secure". List what you removed or restored.
```

## Prompt L3 — pasang screenshot

```text
I uploaded product screenshots (synthetic data). Place them:
- hero: [dashboard.png] (replace the illustration and its caption)
- feature tiles: Medical records → [encounter.png], Pharmacy & stock → [pharmacy.png], Cashier → [invoice.png],
  Dashboard & reports → [reports.png], Queue → [queue.png]
- add a section "See it in action" (ID: "Lihat tampilannya") after the features with all screenshots in a lightbox.
Use a soft browser frame, rounded corners, WebP, lazy loading, meaningful alt texts in both languages.
```

## Prompt L4 — logo dan warna merek

```text
I uploaded the Syntechmi / UCMS logo [logo.svg]. Use it in the header, footer, favicon and Open Graph image.
Keep the Bento palette in both themes unless the logo colours clash; if they do, propose adjusted tokens and show me before applying.
```

## Prompt L5 — e-mail pemberitahuan formulir

```text
When a new row is inserted into `leads`, send a notification e-mail to [CONTACT_EMAIL] with the submitted fields
(use a Supabase edge function and the e-mail service secret stored in project secrets, never in code).
Do not send any e-mail to the visitor.
```
