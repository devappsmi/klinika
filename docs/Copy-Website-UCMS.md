# Teks Website Informasi UCMS (draf 3)

| | |
|---|---|
| **Untuk** | Situs informasi UCMS (Lovable, lihat `Prompt-Lovable-Website-UCMS.md`) |
| **Pembaca** | Pemilik, manajer, dan dokter klinik rawat jalan; awam teknologi |
| **Nada** | Profesional, hangat, jelas. Tanpa istilah teknis di judul; detail teknis di kalimat pendukung |
| **Bahasa** | **Inggris = bawaan**, Bahasa Indonesia lewat pilihan bahasa (EN · ID) |
| **Sumber fakta** | Fitur yang sudah dibangun di `main` (`Proses-Bisnis-UCMS.md`). Tidak ada klaim di luar itu |
| **Pratinjau** | https://claude.ai/artifact/MpPtEvYjSBcKo4Zu7qCdAC (privat; bagikan lewat menu Share) |

**Riwayat**
- Draf 2 (23 Nov 2026): daftar "yang sedang dipertimbangkan" dan janji waktu balasan dihapus (Firman: situs baru untuk informasi).
- Draf 3 (23 Nov 2026, feedback Firman): tombol/link **"Minta demo" dihapus** (header, hero, menu); **pilihan tema**
  (terang · gelap · sistem); **bahasa bawaan Inggris**; FAQ **BPJS/SATUSEHAT dihapus**.

**Istilah tetap**

| ID | EN |
|---|---|
| klinik | clinic |
| lokasi | site |
| pasien | patient |
| kunjungan | visit |
| rekam medis | medical record |
| resep | prescription |
| penjamin | payer |
| tagihan | bill |
| tutup kasir | cash closing |
| peran | role |
| akses awal | early access |

---

## 1. Header

| Elemen | EN (bawaan) | ID |
|---|---|---|
| Menu | Features · Workflow · Security · Who it's for · FAQ | Fitur · Alur kerja · Keamanan · Untuk siapa · FAQ |
| Pilihan bahasa | EN · ID | EN · ID |
| Pilihan tema (ikon + label untuk pembaca layar) | Light · Dark · System | Terang · Gelap · Sistem |
| Tombol menu (layar kecil) | Menu | Menu |

Tidak ada tombol "Minta demo". Pada layar kecil, pilihan bahasa dan tema ada di dalam menu.

## 2. Hero

| Elemen | EN | ID |
|---|---|---|
| Label status | In development · early access | Tahap pengembangan · akses awal |
| Judul | From registration to the cashier, in one app. | Dari pendaftaran sampai kasir, dalam satu aplikasi. |
| Subjudul | UCMS connects the receptionists, nurses, doctors, pharmacy and cashiers of your outpatient clinic. It runs in the browser, and your clinic's data is kept separate from every other clinic. | UCMS menghubungkan resepsionis, perawat, dokter, farmasi, dan kasir di klinik rawat jalan Anda. Cukup dibuka lewat browser, dan data klinik Anda terpisah dari klinik lain. |
| Tombol | See features | Lihat fitur |
| Keterangan gambar | Illustration. The real dashboard screenshot (synthetic data) will follow. | Ilustrasi. Screenshot dasbor asli (data sintetis) menyusul. |

## 3. Masalah

| | EN | ID |
|---|---|---|
| Label | The problem | Masalah |
| Judul | A busy clinic, records everywhere | Klinik sibuk, catatannya tersebar |
| Kartu 1 | **Data in many places** — Patient details, medical records, prescriptions and bills live in notebooks, spreadsheets and separate apps. | **Data di banyak tempat** — Data pasien, rekam medis, resep, dan tagihan tercatat di buku, Excel, dan aplikasi yang berbeda. |
| Kartu 2 | **A queue that is hard to follow** — Who is waiting, who is with the doctor and who still has to pay is hard to see at a glance. | **Antrean sulit dipantau** — Siapa yang menunggu, siapa yang sedang diperiksa, dan siapa yang belum membayar sulit dilihat sekaligus. |
| Kartu 3 | **Stock and bills that don't match** — Medicines leave the shelf unrecorded, and bills to payers go out late. | **Stok dan tagihan tidak cocok** — Obat keluar tanpa tercatat, dan tagihan ke penjamin terlambat ditagih. |

## 4. Alur kerja

| | EN | ID |
|---|---|---|
| Label | Workflow | Alur kerja |
| Judul | One visit, one flow | Satu kunjungan, satu alur |
| Pengantar | Every step is recorded and visible to the next person straight away. | Setiap langkah tercatat dan langsung terlihat oleh petugas berikutnya. |
| 1 | **Registration** — Find or register the patient. UCMS checks for duplicates, then issues a queue number. | **Pendaftaran** — Cari atau daftarkan pasien. UCMS memeriksa data ganda, lalu memberi nomor antrean. |
| 2 | **Triage** — The nurse records the complaint and vital signs. | **Triase** — Perawat mencatat keluhan dan tanda vital. |
| 3 | **Consultation** — The doctor reviews allergies, then writes notes, ICD-10 diagnoses and the plan. | **Pemeriksaan** — Dokter meninjau alergi, lalu menulis catatan, diagnosis ICD-10, dan rencana. |
| 4 | **Prescriptions & tests** — Electronic prescriptions and lab or radiology orders. Results come back to the same visit. | **Resep & penunjang** — Resep elektronik dan order lab atau radiologi. Hasilnya kembali ke kunjungan yang sama. |
| 5 | **Pharmacy** — Medicines are dispensed from the batch that expires first. Stock goes down automatically. | **Farmasi** — Obat diserahkan dari batch yang paling dekat kedaluwarsa. Stok berkurang otomatis. |
| 6 | **Cashier** — The bill is split between patient and payer, paid, and a receipt is printed. | **Kasir** — Tagihan dipecah antara pasien dan penjamin, dibayar, dan dicetak kuitansinya. |
| 7 | **Reports** — Daily summaries and period reports for the clinic owner. | **Laporan** — Ringkasan harian dan laporan per periode untuk pemilik klinik. |

## 5. Fitur

| | EN | ID |
|---|---|---|
| Label | Features | Fitur |
| Judul | Everything an outpatient clinic needs | Semua yang dibutuhkan klinik rawat jalan |
| Pengantar | Every feature below is already available in the development version of UCMS. | Setiap fitur di bawah sudah tersedia di UCMS versi pengembangan. |
| 1 | **Patients** — Registration with duplicate checks, automatic medical record numbers, allergies, patient consent and payer details. | **Pasien** — Pendaftaran dengan pemeriksaan data ganda, nomor rekam medis otomatis, catatan alergi, persetujuan pasien, dan data penjamin. |
| 2 | **Appointments** — Doctor schedules with timed slots or quotas. Confirmation, rescheduling, no-show tracking and check-in. | **Janji temu** — Jadwal dokter dengan slot atau kuota. Konfirmasi, jadwal ulang, pencatatan tidak hadir, dan check-in. |
| 3 | **Queue** — Daily queue numbers per site. Call patients and follow their status until they are done. | **Antrean** — Nomor antrean harian per lokasi. Panggil pasien dan pantau statusnya sampai selesai. |
| 4 (besar) | **Medical records** — Vital signs, notes, ICD-10 diagnoses and procedures. Saved automatically and signed by the doctor. | **Rekam medis** — Tanda vital, catatan, diagnosis ICD-10, dan tindakan. Tersimpan otomatis dan ditandatangani dokter. |
| 5 | **Allergy check** — The consultation screen opens only after the doctor has reviewed the patient's allergies. Prescribing and dispensing check them too. | **Pemeriksaan alergi** — Layar pemeriksaan terbuka setelah dokter meninjau alergi pasien. Resep dan penyerahan obat juga memeriksanya. |
| 6 | **Electronic prescriptions** — From the medication catalog or free text, printed on the clinic letterhead. A missed medicine can be added later with a reason. | **Resep elektronik** — Dari katalog obat atau teks bebas, dicetak dengan kop klinik. Obat yang terlewat bisa ditambahkan dengan alasan. |
| 7 | **Lab & radiology** — Test orders with LOINC codes, results flagged low or high automatically, and PDF reports from outside labs. | **Lab & radiologi** — Order pemeriksaan dengan kode LOINC, hasil dengan tanda rendah/tinggi otomatis, dan laporan PDF dari lab luar. |
| 8 | **Pharmacy & stock** — Goods received by batch, stock card, stock counts, and alerts for low stock and expiry. | **Farmasi & stok** — Penerimaan barang per batch, kartu stok, stock opname, serta peringatan stok minimum dan kedaluwarsa. |
| 9 (besar) | **Cashier** — Bills from the visit, partial or full payment, refunds with approval, and daily cash closing. | **Kasir** — Tagihan dari kunjungan, pembayaran sebagian atau lunas, refund dengan persetujuan, dan tutup kasir harian. |
| 10 | **Payers & claims** — Each payer's own price list and contracts. Bills split automatically, claims recorded and receivables aged. | **Penjamin & klaim** — Daftar harga dan kontrak tiap penjamin. Tagihan dipecah otomatis, klaim tercatat, dan umur piutang terpantau. |
| 11 (besar) | **Dashboard & reports** — A daily summary for each role. Revenue, receivables, tax, visits, diagnoses and stock reports; export to Excel, CSV or PDF. | **Dasbor & laporan** — Ringkasan harian sesuai peran. Laporan pendapatan, piutang, pajak, kunjungan, diagnosis, dan stok; ekspor Excel, CSV, PDF. |
| 12 | **Clinic settings** — Setup wizard, multiple sites, users and roles, prices, print templates, and data import from Excel. | **Pengaturan klinik** — Panduan penyiapan, beberapa lokasi, pengguna dan peran, tarif, template cetak, dan impor data dari Excel. |

## 6. Untuk siapa

| | EN | ID |
|---|---|---|
| Label | Who it's for | Untuk siapa |
| Judul | Every role gets the screens it needs | Setiap peran mendapat layar yang dibutuhkannya |
| 1 | **Owners & managers** — See clinic summaries and reports without opening patients' medical records. | **Pemilik & manajer** — Melihat ringkasan dan laporan klinik, tanpa membuka isi rekam medis pasien. |
| 2 | **Clinic administrator** — Sets up the clinic, users, prices and settings. | **Administrator klinik** — Menyiapkan klinik, pengguna, tarif, dan pengaturan. |
| 3 | **Doctors** — Examine, diagnose, prescribe and sign medical records. | **Dokter** — Memeriksa, mendiagnosis, meresepkan, dan menandatangani rekam medis. |
| 4 | **Nurses** — Record triage and vital signs. | **Perawat** — Mencatat triase dan tanda vital. |
| 5 | **Receptionists** — Register patients, manage appointments and run the queue. | **Resepsionis** — Mendaftarkan pasien, mengatur janji temu, dan mengelola antrean. |
| 6 | **Pharmacy** — Dispense medicines and manage stock. | **Farmasi** — Menyerahkan obat dan mengelola stok. |
| 7 | **Cashiers** — Create bills, take payments and close the cash register. | **Kasir** — Membuat tagihan, menerima pembayaran, dan menutup kasir. |
| Catatan | Each user only sees the menus of their role. Roles can be changed and limited to a site. | Setiap pengguna hanya melihat menu sesuai perannya. Peran bisa diubah dan dibatasi per lokasi. |

## 7. Keamanan & privasi

| | EN | ID |
|---|---|---|
| Label | Security & privacy | Keamanan & privasi |
| Judul | Your patients' data, protected | Data pasien Anda, terjaga |
| Pengantar | Security is not only handled in the app: the database enforces it as well. | Keamanan tidak hanya diatur di aplikasi, tetapi juga dijaga langsung oleh database. |
| 1 | **Separate from other clinics** — All data belongs to its clinic. The database itself keeps clinics apart (Row Level Security). | **Terpisah dari klinik lain** — Setiap data terikat ke kliniknya. Pemisahan ini dijaga oleh database (Row Level Security). |
| 2 | **Every change recorded** — The audit trail records who changed what and when, including who opened a medical record. | **Setiap perubahan tercatat** — Jejak audit mencatat siapa mengubah apa dan kapan, termasuk siapa yang membuka rekam medis. |
| 3 | **No silent changes to records** — Signed medical records, bills and payments cannot be deleted. Fixes are recorded as corrections. | **Rekam medis tidak bisa diubah diam-diam** — Rekam medis, tagihan, dan pembayaran yang sudah final tidak bisa dihapus. Perbaikan tercatat sebagai koreksi. |
| 4 | **Access by role** — Permissions per role and per site, session time limits, and two-step verification with an authenticator app. | **Akses sesuai peran** — Izin per peran dan per lokasi, batas waktu sesi, dan verifikasi dua langkah dengan aplikasi authenticator. |
| 5 | **Controlled emergency access** — Emergency access needs a written reason, lasts at most 4 hours, and notifies the administrators at once. | **Akses darurat terkendali** — Akses darurat wajib disertai alasan, berlaku paling lama 4 jam, dan langsung diberitahukan ke administrator. |
| 6 | **Exact money figures** — Amounts are calculated without decimal rounding errors, and invoice numbers run in sequence with no gaps. | **Angka uang yang tepat** — Nilai uang dihitung tanpa pembulatan desimal, dan nomor invoice berurutan tanpa celah. |
| Catatan | UCMS is still in development and is not yet used with real patient data. | UCMS masih dalam tahap pengembangan dan belum dipakai untuk data pasien sungguhan. |

## 8. Standar

| | EN | ID |
|---|---|---|
| Label | Standards | Standar |
| Judul | Ready for your clinic's rules | Siap untuk aturan klinik Anda |
| 1 | **ICD-10 included** — ICD-10 (WHO) and ICD-10-CM diagnosis codes are included. Clinics can also use their own codes. | **ICD-10 tersedia** — Kode diagnosis ICD-10 WHO dan ICD-10-CM sudah termasuk. Klinik juga bisa memakai kodenya sendiri. |
| 2 | **LOINC lab codes** — The lab test catalog uses LOINC codes. | **Kode lab LOINC** — Katalog pemeriksaan lab memakai kode LOINC. |
| 3 | **Fits your country** — Currency, time zone, date format, patient ID types and required fields can all be configured. | **Sesuai negara Anda** — Mata uang, zona waktu, format tanggal, jenis identitas pasien, dan isian wajib bisa diatur. |
| 4 | **Two ways to run it** — In the cloud alongside other clinics, with data kept separate, or on a dedicated server for one clinic. | **Dua cara pakai** — Di cloud bersama klinik lain dengan data terpisah, atau di server khusus untuk satu klinik. |

Label kecil contoh di kartu (pratinjau): `J06.9`, `718-7`, `IDR · UTC+7`, `Cloud · Server`.

## 9. FAQ

| EN | ID |
|---|---|
| **What is UCMS?** — A web application for running an outpatient clinic: registration, queue, medical records, prescriptions, pharmacy, cashier and reports. Developed by Syntechmi. | **Apa itu UCMS?** — Aplikasi web untuk mengelola klinik rawat jalan: pendaftaran, antrean, rekam medis, resep, farmasi, kasir, dan laporan. Dikembangkan oleh Syntechmi. |
| **Do I need to install anything?** — No. UCMS runs in the browser on a computer or tablet. Clinics that need it can also use a dedicated server. | **Apakah perlu memasang aplikasi?** — Tidak. UCMS dibuka lewat browser di komputer atau tablet. Klinik yang membutuhkan juga bisa memakai server khusus. |
| **Is my clinic's data separate from other clinics?** — Yes. All data belongs to its clinic, and the database itself keeps clinics apart, not just the application. | **Apakah data klinik saya terpisah dari klinik lain?** — Ya. Setiap data terikat ke kliniknya, dan pemisahan itu dijaga oleh database, bukan hanya oleh aplikasi. |
| **Can a clinic with several sites use it?** — Yes. One clinic can have several sites, each with its own time zone. Users can be limited to particular sites. | **Bisakah dipakai klinik dengan beberapa lokasi?** — Bisa. Satu klinik dapat memiliki beberapa lokasi, masing-masing dengan zona waktunya. Pengguna bisa dibatasi ke lokasi tertentu. |
| **Can we bring our existing data?** — Yes. Patients, services, prices, medicines and payers are imported from Excel or CSV templates. Files are checked first, and if any row is wrong, nothing is imported until it is fixed. | **Bisakah data lama dipindahkan?** — Bisa. Data pasien, layanan, tarif, obat, dan penjamin diimpor dari template Excel atau CSV. File diperiksa dulu, dan bila ada baris yang salah, tidak ada yang diimpor sampai diperbaiki. |
| **How much does it cost?** — Pricing is being finalised. Contact us for early-access information. | **Berapa biayanya?** — Model harga sedang difinalkan. Hubungi kami untuk informasi akses awal. |
| **When can we start using UCMS?** — UCMS is in development. Leave your details and we will contact you about a demo and early access. | **Kapan UCMS bisa dipakai?** — UCMS sedang dalam tahap pengembangan. Tinggalkan kontak Anda, dan kami akan menghubungi untuk demo dan akses awal. |

## 10. Formulir kontak

| | EN | ID |
|---|---|---|
| Label | Contact | Kontak |
| Judul | Want to see UCMS? | Ingin melihat UCMS? |
| Pengantar | Leave your details and our team will contact you to arrange a demo. | Tinggalkan kontak Anda. Tim kami akan menghubungi Anda untuk menjadwalkan demo. |
| E-mail | Or e-mail [CONTACT_EMAIL] | Atau kirim e-mail ke [CONTACT_EMAIL] |

| Field | EN: label · contoh · pesan salah | ID: label · contoh · pesan salah |
|---|---|---|
| Nama | Your name · e.g. Dr. Jane Lee · Enter your name. | Nama Anda · contoh: dr. Rina · Isi nama Anda. |
| Klinik | Clinic name · e.g. Riverside Family Clinic · Enter the clinic name. | Nama klinik · contoh: Klinik Sehat Bersama · Isi nama klinik. |
| Kota | City (optional) · e.g. Jakarta | Kota (opsional) · contoh: Bandung |
| E-mail | E-mail · name@clinic.com · Check your e-mail address, for example name@clinic.com. | E-mail · nama@klinik.com · Periksa lagi alamat e-mail Anda, misalnya nama@klinik.com. |
| WhatsApp | WhatsApp number (optional) · e.g. +62 812 3456 7890 · Use digits, spaces or + only. | Nomor WhatsApp (opsional) · contoh: 0812 3456 7890 · Nomor hanya boleh berisi angka, spasi, atau tanda +. |
| Lokasi | Number of clinic sites · Choose: 1 site / 2–5 sites / More than 5 · Choose the number of sites. | Jumlah lokasi klinik · Pilih: 1 lokasi / 2–5 lokasi / Lebih dari 5 · Pilih jumlah lokasi. |
| Pesan | Message (optional) · Tell us what your clinic needs · Up to 1,000 characters. | Pesan (opsional) · Ceritakan kebutuhan klinik Anda · Pesan maksimal 1.000 karakter. |
| Persetujuan | I agree that Syntechmi may use these details to contact me about UCMS. · Tick the box so we can contact you. | Saya setuju data ini dipakai Syntechmi untuk menghubungi saya tentang UCMS. · Centang persetujuan agar kami bisa menghubungi Anda. |

| Keadaan | EN | ID |
|---|---|---|
| Tombol | Send demo request | Kirim permintaan demo |
| Sedang mengirim | Sending… | Mengirim… |
| Berhasil | Thank you, we have received your request. | Terima kasih, permintaan Anda sudah kami terima. |
| Gagal | Your request was not sent. The connection dropped or the server is busy. Try again in a moment, or e-mail [CONTACT_EMAIL]. | Permintaan belum terkirim. Koneksi terputus atau server sedang sibuk. Coba lagi beberapa saat lagi, atau kirim e-mail ke [CONTACT_EMAIL]. |
| Terlalu sering | You have sent several requests. Wait a few minutes before trying again. | Anda sudah mengirim beberapa permintaan. Tunggu beberapa menit sebelum mencoba lagi. |
| Catatan privasi | Your details are only used to contact you about UCMS. Read the Privacy Policy. | Data Anda hanya dipakai untuk menghubungi Anda tentang UCMS. Baca Kebijakan Privasi. |

## 11. Footer

| EN | ID |
|---|---|
| UCMS — outpatient clinic management system by PT Syntech Mitra Integrasi (Syntechmi). | UCMS — sistem manajemen klinik rawat jalan dari PT Syntech Mitra Integrasi (Syntechmi). |
| [OFFICE_ADDRESS] · [CONTACT_EMAIL] | [OFFICE_ADDRESS] · [CONTACT_EMAIL] |
| Privacy Policy · Terms of Use · Contact us | Kebijakan Privasi · Syarat Penggunaan · Hubungi kami |
| © 2026 PT Syntech Mitra Integrasi | © 2026 PT Syntech Mitra Integrasi |
| ICD-10 © World Health Organization. LOINC® is a registered trademark of Regenstrief Institute, Inc. | ICD-10 © World Health Organization. LOINC® adalah merek dagang terdaftar milik Regenstrief Institute, Inc. |

## 12. Halaman 404

| EN | ID |
|---|---|
| **Page not found** — The page you opened does not exist or has moved. · Button: Back to home | **Halaman tidak ditemukan** — Alamat yang Anda buka tidak ada atau sudah dipindahkan. · Tombol: Kembali ke beranda |

## 13. SEO

| Elemen | EN (bawaan) | ID |
|---|---|---|
| Judul halaman | UCMS — Outpatient Clinic Management Software | UCMS — Aplikasi Manajemen Klinik Rawat Jalan |
| Deskripsi meta | Registration, queue, medical records, prescriptions, pharmacy, cashier and reports for outpatient clinics in one web app. Each clinic's data is kept separate. | Pendaftaran, antrean, rekam medis, resep, farmasi, kasir, dan laporan klinik rawat jalan dalam satu aplikasi web. Data tiap klinik terpisah. |
| Judul Open Graph | UCMS — from registration to the cashier, in one app | UCMS — dari pendaftaran sampai kasir, dalam satu aplikasi |

---

## Alasan pilihan teks

- **Judul hero menyebut cakupan, bukan slogan.** Pemilik klinik langsung tahu UCMS mencakup seluruh alur, dan
  "in one app / dalam satu aplikasi" menjawab masalah utama: catatan yang tersebar.
- **Istilah teknis hanya di kalimat pendukung.** "Row Level Security" muncul sekali dalam kurung.
- **Setiap kalimat bisa dibuktikan dengan fitur yang sudah ada.** Tidak ada "terbaik", "100% aman", testimoni,
  angka pengguna, sertifikasi, rencana fitur, atau janji waktu balasan. Harga disebut "sedang difinalkan".
- **"Allergy check / Pemeriksaan alergi", bukan "gerbang alergi"** (istilah internal tim).
- **Tombol memakai kata kerja dan hasilnya** ("See features", "Send demo request").
- **Pesan kesalahan formulir** menyebut apa yang salah dan cara memperbaikinya, tanpa menyalahkan pengunjung.
- **Bahasa Inggris** ditulis ulang agar terbaca alami, bukan terjemahan kata per kata; teks Indonesia tetap sama dengan draf 2.
