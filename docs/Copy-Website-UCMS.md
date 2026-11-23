# Teks Website Informasi UCMS (draf 1)

| | |
|---|---|
| **Untuk** | Situs informasi UCMS (Lovable, lihat `Prompt-Lovable-Website-UCMS.md`) |
| **Pembaca** | Pemilik, manajer, dan dokter klinik rawat jalan; awam teknologi |
| **Nada** | Profesional, hangat, jelas. Menyapa dengan "Anda". Tanpa istilah teknis di judul; detail teknis di kalimat pendukung |
| **Sumber fakta** | Fitur yang sudah dibangun di `main` (`Proses-Bisnis-UCMS.md`). Tidak ada klaim di luar itu |
| **Status** | Draf untuk disetujui Firman. Setelah disetujui, Prompt L1 Lovable diperbarui dengan teks ini |

**Istilah tetap** (dipakai sama di seluruh situs): *klinik*, *lokasi* (bukan cabang/site), *pasien*, *kunjungan*,
*rekam medis*, *resep*, *penjamin* (asuransi/perusahaan), *tagihan*, *kasir*, *peran*. Nama produk selalu **UCMS**.

---

## 1. Header

| Elemen | Teks |
|---|---|
| Menu | Fitur · Alur kerja · Keamanan · Untuk siapa · FAQ |
| Tombol | **Minta demo** |
| Pilihan bahasa | ID · EN |

## 2. Hero

**Label status:** Tahap pengembangan · akses awal

**Judul (rekomendasi):** Dari pendaftaran sampai kasir, dalam satu aplikasi.

**Subjudul:** UCMS menghubungkan resepsionis, perawat, dokter, farmasi, dan kasir di klinik rawat jalan Anda.
Cukup dibuka lewat browser, dan data klinik Anda terpisah dari klinik lain.

**Tombol:** **Minta demo** · Lihat fitur

| Opsi | Judul | Nada | Cocok bila |
|---|---|---|---|
| A (rekomendasi) | Dari pendaftaran sampai kasir, dalam satu aplikasi. | Lugas, konkret | Pembaca perlu langsung paham cakupannya |
| B | Klinik lebih tertib, dari meja depan sampai kasir. | Hangat, berorientasi hasil | Ingin menonjolkan manfaat, bukan fitur |
| C | Satu tempat untuk pasien, rekam medis, obat, dan tagihan. | Deskriptif | Pembaca membandingkan dengan aplikasi lain |

## 3. Masalah yang kami selesaikan

**Judul seksi:** Klinik sibuk, catatannya tersebar

| Judul kartu | Isi |
|---|---|
| Data di banyak tempat | Data pasien, rekam medis, resep, dan tagihan tercatat di buku, Excel, dan aplikasi yang berbeda. |
| Antrean sulit dipantau | Siapa yang menunggu, siapa yang sedang diperiksa, dan siapa yang belum membayar sulit dilihat sekaligus. |
| Stok dan tagihan tidak cocok | Obat keluar tanpa tercatat, dan tagihan ke penjamin terlambat ditagih. |

## 4. Alur kerja

**Judul seksi:** Satu kunjungan, satu alur
**Pengantar:** Setiap langkah tercatat dan langsung terlihat oleh petugas berikutnya.

| # | Langkah | Isi |
|---|---|---|
| 1 | Pendaftaran | Cari atau daftarkan pasien. UCMS memeriksa data ganda, lalu memberi nomor antrean. |
| 2 | Triase | Perawat mencatat keluhan dan tanda vital. |
| 3 | Pemeriksaan | Dokter meninjau alergi, lalu menulis catatan, diagnosis ICD-10, dan rencana. |
| 4 | Resep & penunjang | Resep elektronik dan order lab atau radiologi. Hasilnya kembali ke kunjungan yang sama. |
| 5 | Farmasi | Obat diserahkan dari batch yang paling dekat kedaluwarsa. Stok berkurang otomatis. |
| 6 | Kasir | Tagihan dipecah antara pasien dan penjamin, dibayar, dan dicetak kuitansinya. |
| 7 | Laporan | Ringkasan harian dan laporan per periode untuk pemilik klinik. |

## 5. Fitur

**Judul seksi:** Semua yang dibutuhkan klinik rawat jalan
**Pengantar:** Setiap fitur di bawah sudah tersedia di UCMS versi pengembangan.

| Fitur | Isi (maks. ±150 karakter) |
|---|---|
| Pasien | Pendaftaran dengan pemeriksaan data ganda, nomor rekam medis otomatis, catatan alergi, persetujuan pasien, dan data penjamin. |
| Janji temu | Jadwal dokter dengan slot atau kuota. Konfirmasi, jadwal ulang, pencatatan tidak hadir, dan check-in. |
| Antrean | Nomor antrean harian per lokasi. Panggil pasien dan pantau statusnya sampai selesai. |
| Rekam medis | Tanda vital, catatan, diagnosis ICD-10, dan tindakan. Tersimpan otomatis dan ditandatangani dokter. |
| Pemeriksaan alergi | Layar pemeriksaan terbuka setelah dokter meninjau alergi pasien. Resep dan penyerahan obat juga memeriksanya. |
| Resep elektronik | Dari katalog obat atau teks bebas, dicetak dengan kop klinik. Obat yang terlewat bisa ditambahkan dengan alasan. |
| Lab & radiologi | Order pemeriksaan dengan kode LOINC, hasil dengan tanda rendah/tinggi otomatis, dan laporan PDF dari lab luar. |
| Farmasi & stok | Penerimaan barang per batch, kartu stok, stock opname, serta peringatan stok minimum dan kedaluwarsa. |
| Kasir | Tagihan dari kunjungan, pembayaran sebagian atau lunas, refund dengan persetujuan, dan tutup kasir harian. |
| Penjamin & klaim | Daftar harga dan kontrak tiap penjamin. Tagihan dipecah otomatis, klaim tercatat, dan umur piutang terpantau. |
| Dasbor & laporan | Ringkasan harian sesuai peran. Laporan pendapatan, piutang, pajak, kunjungan, diagnosis, dan stok; ekspor Excel, CSV, PDF. |
| Pengaturan klinik | Panduan penyiapan, beberapa lokasi, pengguna dan peran, tarif, template cetak, dan impor data dari Excel. |

## 6. Untuk siapa

**Judul seksi:** Setiap peran mendapat layar yang dibutuhkannya

| Peran | Isi |
|---|---|
| Pemilik & manajer | Melihat ringkasan dan laporan klinik, tanpa membuka isi rekam medis pasien. |
| Administrator klinik | Menyiapkan klinik, pengguna, tarif, dan pengaturan. |
| Dokter | Memeriksa, mendiagnosis, meresepkan, dan menandatangani rekam medis. |
| Perawat | Mencatat triase dan tanda vital. |
| Resepsionis | Mendaftarkan pasien, mengatur janji temu, dan mengelola antrean. |
| Farmasi | Menyerahkan obat dan mengelola stok. |
| Kasir | Membuat tagihan, menerima pembayaran, dan menutup kasir. |

**Catatan di bawah kartu:** Setiap pengguna hanya melihat menu sesuai perannya. Peran bisa diubah dan dibatasi per lokasi.

## 7. Keamanan & privasi

**Judul seksi:** Data pasien Anda, terjaga
**Pengantar:** Keamanan tidak hanya diatur di aplikasi, tetapi juga dijaga langsung oleh database.

| Judul | Isi |
|---|---|
| Terpisah dari klinik lain | Setiap data terikat ke kliniknya. Pemisahan ini dijaga oleh database (Row Level Security). |
| Setiap perubahan tercatat | Jejak audit mencatat siapa mengubah apa dan kapan, termasuk siapa yang membuka rekam medis. |
| Rekam medis tidak bisa diubah diam-diam | Rekam medis, tagihan, dan pembayaran yang sudah final tidak bisa dihapus. Perbaikan tercatat sebagai koreksi. |
| Akses sesuai peran | Izin per peran dan per lokasi, batas waktu sesi, dan verifikasi dua langkah dengan aplikasi authenticator. |
| Akses darurat terkendali | Akses darurat wajib disertai alasan, berlaku paling lama 4 jam, dan langsung diberitahukan ke administrator. |
| Angka uang yang tepat | Nilai uang dihitung tanpa pembulatan desimal, dan nomor invoice berurutan tanpa celah. |

**Catatan kecil:** UCMS masih dalam tahap pengembangan dan belum dipakai untuk data pasien sungguhan.

## 8. Standar & fleksibilitas

**Judul seksi:** Siap untuk aturan klinik Anda

| Judul | Isi |
|---|---|
| ICD-10 tersedia | Kode diagnosis ICD-10 WHO dan ICD-10-CM sudah termasuk. Klinik juga bisa memakai kodenya sendiri. |
| Kode lab LOINC | Katalog pemeriksaan lab memakai kode LOINC. |
| Sesuai negara Anda | Mata uang, zona waktu, format tanggal, jenis identitas pasien, dan isian wajib bisa diatur. |
| Dua cara pakai | Di cloud bersama klinik lain dengan data terpisah, atau di server khusus untuk satu klinik. |

## 9. Belum tersedia

**Judul seksi:** Yang sedang kami pertimbangkan
**Pengantar:** Fitur berikut belum ada di UCMS. Urutan dan waktunya belum ditetapkan.

Pengingat janji temu · Layar antrean untuk ruang tunggu · Booking online oleh pasien · Integrasi SATUSEHAT · Integrasi BPJS · Penjualan obat bebas

> **Perlu keputusan Firman:** pilih item yang boleh ditampilkan. Menampilkannya di situs publik dibaca orang sebagai janji.
> "Mode luring" sengaja tidak saya cantumkan karena masih menunggu keputusan OD-15.

## 10. FAQ

| Pertanyaan | Jawaban |
|---|---|
| Apa itu UCMS? | Aplikasi web untuk mengelola klinik rawat jalan: pendaftaran, antrean, rekam medis, resep, farmasi, kasir, dan laporan. Dikembangkan oleh Syntechmi. |
| Apakah perlu memasang aplikasi? | Tidak. UCMS dibuka lewat browser di komputer atau tablet. Klinik yang membutuhkan juga bisa memakai server khusus. |
| Apakah data klinik saya terpisah dari klinik lain? | Ya. Setiap data terikat ke kliniknya, dan pemisahan itu dijaga oleh database, bukan hanya oleh aplikasi. |
| Bisakah dipakai klinik dengan beberapa lokasi? | Bisa. Satu klinik dapat memiliki beberapa lokasi, masing-masing dengan zona waktunya. Pengguna bisa dibatasi ke lokasi tertentu. |
| Apakah sudah terhubung dengan BPJS atau SATUSEHAT? | Belum. Saat ini UCMS belum terhubung dengan sistem pemerintah atau penjamin mana pun. |
| Bisakah data lama dipindahkan? | Bisa. Data pasien, layanan, tarif, obat, dan penjamin diimpor dari template Excel atau CSV. File diperiksa dulu, dan bila ada baris yang salah, tidak ada yang diimpor sampai diperbaiki. |
| Berapa biayanya? | Model harga sedang difinalkan. Hubungi kami untuk informasi akses awal. |
| Kapan UCMS bisa dipakai? | UCMS sedang dalam tahap pengembangan. Tinggalkan kontak Anda, dan kami akan menghubungi untuk demo dan akses awal. |

## 11. Formulir kontak

**Judul:** Ingin melihat UCMS?
**Pengantar:** Tinggalkan kontak Anda. Tim kami akan menghubungi Anda untuk menjadwalkan demo.

| Field | Label | Placeholder | Pesan bila salah |
|---|---|---|---|
| Nama | Nama Anda | contoh: dr. Rina | Isi nama Anda. |
| Klinik | Nama klinik | contoh: Klinik Sehat Bersama | Isi nama klinik. |
| Kota | Kota *(opsional)* | contoh: Bandung | — |
| E-mail | E-mail | nama@klinik.com | Periksa lagi alamat e-mail Anda, misalnya nama@klinik.com. |
| WhatsApp | Nomor WhatsApp *(opsional)* | contoh: 0812 3456 7890 | Nomor hanya boleh berisi angka, spasi, atau tanda +. |
| Lokasi | Jumlah lokasi klinik | Pilih | Pilih jumlah lokasi. |
| Pesan | Pesan *(opsional)* | Ceritakan kebutuhan klinik Anda | Pesan maksimal 1.000 karakter. |
| Persetujuan | Saya setuju data ini dipakai Syntechmi untuk menghubungi saya tentang UCMS. | — | Centang persetujuan agar kami bisa menghubungi Anda. |

Pilihan *Jumlah lokasi*: 1 lokasi · 2–5 lokasi · Lebih dari 5

| Keadaan | Teks |
|---|---|
| Tombol | **Kirim permintaan demo** |
| Sedang mengirim | Mengirim… |
| Berhasil | **Terima kasih, permintaan Anda sudah kami terima.** Kami akan menghubungi Anda lewat e-mail atau WhatsApp dalam 2 hari kerja. |
| Gagal | **Permintaan belum terkirim.** Koneksi terputus atau server sedang sibuk. Coba lagi beberapa saat lagi, atau kirim e-mail ke [CONTACT_EMAIL]. |
| Terlalu sering | Anda sudah mengirim beberapa permintaan. Tunggu beberapa menit sebelum mencoba lagi. |
| Catatan privasi di bawah tombol | Data Anda hanya dipakai untuk menghubungi Anda tentang UCMS. Baca [Kebijakan Privasi](/privasi). |

> **Perlu keputusan Firman:** janji "dalam 2 hari kerja" hanya dipakai bila tim sanggup. Bila tidak, ganti dengan
> "Kami akan menghubungi Anda segera."

## 12. Footer

- UCMS — sistem manajemen klinik rawat jalan dari PT Syntech Mitra Integrasi (Syntechmi).
- [OFFICE_ADDRESS] · [CONTACT_EMAIL]
- Tautan: Kebijakan Privasi · Syarat Penggunaan · Hubungi kami
- © 2026 PT Syntech Mitra Integrasi
- ICD-10 © World Health Organization. LOINC® adalah merek dagang terdaftar milik Regenstrief Institute, Inc.

## 13. Halaman 404

**Judul:** Halaman tidak ditemukan
**Isi:** Alamat yang Anda buka tidak ada atau sudah dipindahkan.
**Tombol:** Kembali ke beranda

## 14. SEO

| Elemen | Teks | Panjang |
|---|---|---|
| Judul halaman | UCMS — Aplikasi Manajemen Klinik Rawat Jalan | 45 karakter |
| Deskripsi meta | Pendaftaran, antrean, rekam medis, resep, farmasi, kasir, dan laporan klinik rawat jalan dalam satu aplikasi web. Data tiap klinik terpisah. | 147 karakter |
| Judul Open Graph | UCMS — dari pendaftaran sampai kasir, dalam satu aplikasi | — |

---

## Alasan pilihan teks

- **Judul hero menyebut cakupan, bukan slogan.** Pemilik klinik langsung tahu UCMS mencakup seluruh alur, dan
  "dalam satu aplikasi" menjawab masalah utama: catatan yang tersebar.
- **Istilah teknis hanya di kalimat pendukung.** "Row Level Security" muncul sekali dalam kurung sebagai bukti untuk
  pembaca teknis, sedangkan pembaca awam cukup membaca "dijaga oleh database".
- **Setiap kalimat bisa dibuktikan dengan fitur yang sudah ada.** Tidak ada "terbaik", "100% aman", testimoni,
  angka pengguna, atau sertifikasi. Hal yang belum ada disebut terang-terangan (BPJS/SATUSEHAT, harga).
- **"Pemeriksaan alergi", bukan "gerbang alergi".** Kata *gerbang* adalah istilah internal tim; pembaca klinik lebih
  cepat menangkap "layar pemeriksaan terbuka setelah dokter meninjau alergi".
- **Tombol memakai kata kerja dan hasilnya:** "Minta demo", "Kirim permintaan demo", bukan "Kirim" atau "Submit".
- **Pesan kesalahan formulir** menyebut apa yang salah dan cara memperbaikinya, tanpa menyalahkan pengunjung.

## Catatan untuk versi bahasa Inggris

- Terjemahkan dari teks ini setelah disetujui, bukan dari Prompt L1 lama.
- Padanan istilah tetap: *lokasi* → site · *penjamin* → payer · *rekam medis* → medical record ·
  *kunjungan* → visit · *tutup kasir* → cash closing · *akses awal* → early access.
- Hero (EN): **From registration to the cashier, in one app.** Tombol: **Request a demo** · See features.
- Teks Inggris biasanya 10–20% lebih pendek, tetapi label tombol dan kartu fitur tetap perlu dicek di layar 360 px.
- Contoh di placeholder (dr. Rina, Bandung, nomor 0812…) khas Indonesia; versi Inggris memakai contoh netral
  (Dr. Jane Lee, clinic@example.com, +62 812 3456 7890).
