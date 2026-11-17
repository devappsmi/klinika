# Function List & Rencana Development UCMS

| | |
|---|---|
| **Sumber** | BRD UCMS v1.2 §5 (133 requirement) · ADR-001 cloud · ADR-002 Vue/Nuxt/Vuetify |
| **Total fungsi** | **152** — 133 dari BRD + 11 baru untuk cloud + 8 tambahan PO (16 Nov 2026: Order & hasil penunjang) |
| **Status rekonsiliasi** | 102 tetap · 19 berubah · 12 gugur · 11 baru · 8 tambahan |
| **Status** | Usulan — BRD perlu naik ke v1.3, atau dokumen ini jadi sumber kebenaran |
| **Tanggal** | 23 Okt 2026 · diperbarui 16 Nov 2026 (+8 fungsi `FR-ORD`) |

---

## 1. Kenapa daftar ini bukan salinan BRD

BRD v1.2 ditulis untuk edisi **self-hosted**: klinik mengunduh installer, memasang di servernya
sendiri, dan mengelola backup serta update sendiri. ADR-001 memindahkan UCMS ke **cloud**, dan
ADR-002 mengganti frontend ke Vue/Nuxt/Vuetify. Keduanya belum tercermin di BRD.

Akibatnya terukur:

- **12 requirement gugur seluruhnya** — seluruhnya di `FR-PLT` (platform & distribusi)
- **19 requirement bertahan tetapi isinya bergeser**
- **11 fungsi cloud dibutuhkan yang tidak ada di BRD sama sekali**

Tanpa rekonsiliasi ini, tim akan membangun installer untuk produk yang tidak dipasang di mana pun.

---

## 2. Yang gugur, dan apa penggantinya

| Gugur | Pengganti |
|---|---|
| `FR-PLT-001` Installer | Tidak ada yang dipasang di klinik |
| `FR-PLT-002` System requirements check | Tidak ada perangkat keras klinik untuk diperiksa |
| `FR-PLT-005` Signed updates | Digantikan continuous deployment dengan kontainer bertanda tangan |
| `FR-PLT-006` Safe update with rollback | Digantikan deploy tanpa downtime + rollback otomatis di sisi Syntechmi |
| `FR-PLT-007` Backup scheduler | Digantikan backup terkelola + PITR; tanggung jawab pindah ke Syntechmi |
| `FR-PLT-008` Restore and restore test | Digantikan latihan restore Syntechmi dengan RPO/RTO tercatat |
| `FR-PLT-009` License registration | Tidak ada kunci lisensi luring di cloud |
| `FR-PLT-010` Module entitlement | Entitlement jadi atribut tenant di basis data, bukan kunci lisensi |
| `FR-PLT-011` License grace and non-lock | Tidak ada mode luring yang perlu masa tenggang |
| `FR-PLT-016` Auto-start and recovery | Urusan orkestrator kontainer |
| `FR-PLT-017` Time synchronization check | Jam server dikelola penyedia cloud |
| `FR-PLT-019` Remote access | Seluruh produk kini diakses jarak jauh |

## 3. Yang baru — tidak ada di BRD

| ID | Fungsi | Fase | Catatan |
|---|---|---|---|
| `FR-CLD-001` | Isolasi tenant dengan Row Level Security | Fase 1 | Setiap tabel data klinik membawa organization_id dan site_id; RLS aktif; peran DB tanpa BYPASSRLS. Gerbang G-1 |
| `FR-CLD-002` | Middleware konteks tenant | Fase 1 | SET LOCAL app.tenant_id di awal setiap transaksi; SET tingkat sesi dilarang. Gerbang G-2 |
| `FR-CLD-003` | Harness uji dua tenant di CI | Fase 1 | Setiap endpoint diuji dari dua tenant; endpoint baru yang tidak terdaftar menggagalkan build |
| `FR-CLD-004` | Pendaftaran mandiri + verifikasi surel | Fase 1 | Gerbang G-3 — orang di luar tim mendaftar tanpa bantuan |
| `FR-CLD-005` | Provisioning tenant atomik | Fase 1 | Berhasil seluruhnya atau tidak meninggalkan apa pun; dapat diulang setelah gagal |
| `FR-CLD-006` | Penerimaan ToS + DPA berversi | Fase 1 | Syntechmi kini pemroses data (ADR-001 §7.2); wajib sebelum pasien pertama masuk |
| `FR-CLD-007` | Pencegahan penyalahgunaan pendaftaran | Fase 1 | Gratis + global + tanpa gerbang pembayaran = setiap pendaftaran adalah biaya nyata |
| `FR-CLD-008` | Deploy tanpa downtime + rollback otomatis | Fase 1 | Gerbang G-4 |
| `FR-CLD-009` | Migrasi expand/contract maju-saja | Fase 1 | Di cloud migrasi mengenai semua tenant dalam satu peristiwa |
| `FR-CLD-010` | Metering biaya per tenant | Fase 1 | Gerbang G-9; dibandingkan terhadap ambang OD-16 |
| `FR-CLD-011` | PWA shell + cache luring baca-saja | Fase 1 | Kondisional pada OD-15. Menutup risiko keselamatan: alergi dan riwayat tidak terbaca saat koneksi hilang |

### Tambahan atas permintaan PO — 16 Nov 2026

Delapan fungsi `FR-ORD-001…008` (Order & hasil penunjang) ditambahkan setelah rekonsiliasi di atas. Bukan dari BRD v1.2 dan bukan fungsi cloud; asalnya permintaan PO:

> Order lab/radiologi (internal atau lab rekanan), status order, dan hasil terstruktur dengan nilai rujukan serta flag abnormal (kode LOINC). Hasil eksternal: upload PDF yang ditautkan ke order, lalu dokter menandai "sudah dibaca".

Prioritas dan fase adalah **usulan** (P1, Fase 3) sampai PO memutuskan (OD-22 di BRD §15.2); rinciannya di §5.14.

## 4. Yang berubah isinya

| ID | Fungsi | Apa yang berubah |
|---|---|---|
| `FR-PAT-008` | Consent record | Di cloud, persetujuan pemrosesan data juga menyangkut Syntechmi sebagai pemroses (ADR-001 §7.2), bukan hanya klinik |
| `FR-PAT-010` | Patient document upload | Penyimpanan pindah dari berkas lokal terenkripsi ke object storage S3-compatible |
| `FR-APT-003` | Prevent double booking | Multi-tenant: kunci slot harus ber-scope tenant, dan transaksi harus aman di bawah connection pooler |
| `FR-APT-008` | Appointment reminders | Di cloud ini jadi layanan inti yang mudah, bukan add-on yang sulit — tapi biayanya per tenant |
| `FR-CLN-002` | Record vital signs | Harus disimpan sebagai deret waktu yang bisa di-query, bukan kolom di baris encounter — syarat usulan design 01 dan 02 |
| `FR-CLN-011` | Coding catalogs | Di cloud katalog bisa dibagikan antar-tenant sebagai katalog sistem, bukan diimpor ulang tiap klinik. **Dibangun (OD-05, 26 Okt):** ICD-10 WHO 2019 + ICD-10-CM April 2026 sebagai katalog sistem bersama baca-saja; klinik memilih yang dipakai; impor sendiri tetap ada |
| `FR-CLN-018` | Draft autosave | Di cloud wajib ada cache draft di browser, bukan hanya simpan sisi server — konsultasi yang putus koneksi tidak boleh hilang |
| `FR-BIL-018` | Multi-currency | Di cloud satu instance melayani banyak negara sekaligus, jadi ini naik dari "nanti" ke "cepat atau lambat wajib" |
| `FR-ADM-001` | Clinic setup | Jadi provisioning tenant yang atomik, bukan wizard di mesin klinik |
| `FR-ADM-002` | Multi-branch management | Di cloud ini jauh lebih murah — site sudah ada di model data sejak BR-002 |
| `FR-ADM-005` | Audit trail | Ditambah log akses baca; append-only ditegakkan trigger database, bukan disiplin aplikasi |
| `FR-INT-001` | Integration API | Di cloud API publik terbuka ke internet sejak hari pertama — rate limiting dan scoping jadi wajib, bukan opsional |
| `FR-PLT-003` | First-run setup wizard | Jadi wizard onboarding tenant, hanya 4 langkah pertama di P1 (akun, profil klinik, lokalisasi, parameter regulasi) |
| `FR-PLT-004` | Secure defaults | Standarnya naik: kini menghadap internet publik dengan pendaftaran terbuka |
| `FR-PLT-012` | Opt-in telemetry | Berubah sifat: Syntechmi kini mengoperasikan platform, jadi ini metering dan observability, bukan telemetri sukarela |
| `FR-PLT-013` | System status page | Dari status satu mesin jadi status layanan multi-tenant |
| `FR-PLT-014` | Support bundle | Tidak lagi diekspor klinik; jadi alat dukungan internal yang teraudit |
| `FR-PLT-015` | Full data export | Jauh lebih penting di cloud — satu-satunya jaminan BR-026 bahwa data klinik tidak terkunci |
| `FR-PLT-018` | Managed cloud backup | Naik dari add-on berbayar jadi fungsi inti yang wajib |

---

## 5. Daftar fungsi lengkap

Prioritas adalah prioritas BRD dan tidak diubah (kecuali §5.14, yang usulan). Fase dan status cloud adalah hasil rekonsiliasi.

### 5.1 Patient Management — 13 fungsi

| ID | Fungsi | Prioritas | Fase | Status |
|---|---|---|---|---|
| `FR-PAT-001` | Create patient | P0 | Fase 2 | tetap |
| `FR-PAT-002` | Search patient | P0 | Fase 2 | tetap |
| `FR-PAT-003` | Edit patient profile | P0 | Fase 2 | tetap |
| `FR-PAT-004` | Duplicate warning | P0 | Fase 2 | tetap |
| `FR-PAT-005` | Patient history | P0 | Fase 2 | tetap |
| `FR-PAT-006` | Allergy record | P0 | Fase 2 | tetap |
| `FR-PAT-007` | Patient identifiers | P0 | Fase 2 | tetap |
| `FR-PAT-008` | Consent record | P0 | Fase 2 | berubah |
| `FR-PAT-009` | Merge duplicate patients | P1 | Fase 3 | tetap |
| `FR-PAT-010` | Patient document upload | P1 | Fase 3 | berubah |
| `FR-PAT-011` | Identifier rules | P0 | Fase 2 | tetap |
| `FR-PAT-012` | Minimal-data registration | P0 | Fase 2 | tetap |
| `FR-PAT-013` | Payer enrolment | P0 | Fase 2 | tetap |

### 5.2 Appointment & Queue — 13 fungsi

| ID | Fungsi | Prioritas | Fase | Status |
|---|---|---|---|---|
| `FR-APT-001` | Manage doctor schedules | P0 | Fase 2 | tetap |
| `FR-APT-002` | Create appointment | P0 | Fase 2 | tetap |
| `FR-APT-003` | Prevent double booking | P0 | Fase 2 | berubah |
| `FR-APT-004` | Reschedule / cancel | P0 | Fase 2 | tetap |
| `FR-APT-005` | Walk-in registration | P0 | Fase 2 | tetap |
| `FR-APT-006` | Check-in | P0 | Fase 2 | tetap |
| `FR-APT-007` | Queue view for staff | P0 | Fase 2 | tetap |
| `FR-APT-008` | Appointment reminders | Add-on | Fase 5+ | berubah |
| `FR-APT-009` | Waiting list | P2 | Fase 5+ | tetap |
| `FR-APT-010` | No-show tracking | P1 | Fase 3 | tetap |
| `FR-APT-011` | Public queue display | P1 | Fase 3 | tetap |
| `FR-APT-012` | Queue number generation | P0 | Fase 2 | tetap |
| `FR-APT-013` | Appointment rules | P1 | Fase 3 | tetap |

### 5.3 Clinical / EMR — 18 fungsi

| ID | Fungsi | Prioritas | Fase | Status |
|---|---|---|---|---|
| `FR-CLN-001` | Start encounter | P0 | Fase 2 | tetap |
| `FR-CLN-002` | Record vital signs | P0 | Fase 2 | berubah |
| `FR-CLN-003` | Record clinical notes (SOAP) | P0 | Fase 2 | tetap |
| `FR-CLN-004` | Record diagnosis | P0 | Fase 2 | tetap |
| `FR-CLN-005` | Treatment plan and follow-up | P0 | Fase 2 | tetap |
| `FR-CLN-006` | Allergy visibility | P0 | Fase 2 | tetap |
| `FR-CLN-007` | Clinical sign-off | P0 | Fase 2 | tetap |
| `FR-CLN-008` | Encounter status | P0 | Fase 2 | tetap |
| `FR-CLN-009` | Correction and amendment | P0 | Fase 2 | tetap |
| `FR-CLN-010` | Visit summary | P0 | Fase 2 | tetap |
| `FR-CLN-011` | Coding catalogs | P0 | Fase 2 | berubah |
| `FR-CLN-012` | Clinical alerts | P1 | Fase 3 | tetap |
| `FR-CLN-013` | Chief complaint | P0 | Fase 2 | tetap |
| `FR-CLN-014` | Medical history | P0 | Fase 2 | tetap |
| `FR-CLN-015` | Procedure / treatment record | P0 | Fase 2 | tetap |
| `FR-CLN-016` | Required content validation | P0 | Fase 2 | tetap |
| `FR-CLN-017` | Clinical note templates | P1 | Fase 3 | tetap |
| `FR-CLN-018` | Draft autosave | P0 | Fase 2 | berubah |

### 5.4 Prescription — 9 fungsi

| ID | Fungsi | Prioritas | Fase | Status |
|---|---|---|---|---|
| `FR-RX-001` | Medication catalog | P0 | Fase 2 | tetap |
| `FR-RX-002` | Create prescription | P0 | Fase 2 | tetap |
| `FR-RX-003` | Dosage and instructions | P0 | Fase 2 | tetap |
| `FR-RX-004` | Prescription authorization | P0 | Fase 2 | tetap |
| `FR-RX-005` | Allergy warning | P0 | Fase 2 | tetap |
| `FR-RX-006` | Prescription history | P0 | Fase 2 | tetap |
| `FR-RX-007` | Drug interaction checking | P1 | Fase 5+ | tetap |
| `FR-RX-008` | Prescription print / export | P0 | Fase 2 | tetap |
| `FR-RX-009` | Edit before finalization | P0 | Fase 2 | tetap |

### 5.5 Pharmacy & Stock — 11 fungsi

| ID | Fungsi | Prioritas | Fase | Status |
|---|---|---|---|---|
| `FR-PHM-001` | Drug and consumables master | P0 | Fase 3 | tetap |
| `FR-PHM-002` | Goods receipt | P0 | Fase 3 | tetap |
| `FR-PHM-003` | Dispensing | P0 | Fase 3 | tetap |
| `FR-PHM-004` | No negative stock | P0 | Fase 3 | tetap |
| `FR-PHM-005` | Batch and expiry tracking | P0 | Fase 3 | tetap |
| `FR-PHM-006` | Stock card | P0 | Fase 3 | tetap |
| `FR-PHM-007` | FEFO suggestion | P1 | Fase 3 | tetap |
| `FR-PHM-008` | Minimum stock and near-expiry alerts | P1 | Fase 3 | tetap |
| `FR-PHM-009` | Stock opname and adjustment | P1 | Fase 3 | tetap |
| `FR-PHM-010` | Over-the-counter sale | P1 | Fase 3 | tetap |
| `FR-PHM-011` | Purchase orders and suppliers | P2 | Fase 5+ | tetap |

### 5.6 Billing, Payer & Payment — 18 fungsi

| ID | Fungsi | Prioritas | Fase | Status |
|---|---|---|---|---|
| `FR-BIL-001` | Service catalog | P0 | Fase 3 | tetap |
| `FR-BIL-002` | Price list | P0 | Fase 3 | tetap |
| `FR-BIL-003` | Charge generation | P0 | Fase 3 | tetap |
| `FR-BIL-004` | Invoice generation | P0 | Fase 3 | tetap |
| `FR-BIL-005` | Tax calculation | P0 | Fase 3 | tetap |
| `FR-BIL-006` | Record payment | P0 | Fase 3 | tetap |
| `FR-BIL-007` | Partial payment and deposit | P0 | Fase 3 | tetap |
| `FR-BIL-008` | Receipt generation | P0 | Fase 3 | tetap |
| `FR-BIL-009` | Void / refund | P0 | Fase 3 | tetap |
| `FR-BIL-010` | Cashier closing and reconciliation | P0 | Fase 3 | tetap |
| `FR-BIL-011` | Claim submission to payers | Add-on | Fase 5+ | tetap |
| `FR-BIL-012` | Payment methods | P0 | Fase 3 | tetap |
| `FR-BIL-013` | Payer / guarantor master | P0 | Fase 3 | tetap |
| `FR-BIL-014` | Split billing by payer | P0 | Fase 3 | tetap |
| `FR-BIL-015` | Claim document pack | P0 | Fase 3 | tetap |
| `FR-BIL-016` | Discount with authorization | P1 | Fase 3 | tetap |
| `FR-BIL-017` | Receivables | P0 | Fase 3 | tetap |
| `FR-BIL-018` | Multi-currency | P2 | Fase 5+ | berubah |

### 5.7 Organization, Admin & Reporting — 17 fungsi

| ID | Fungsi | Prioritas | Fase | Status |
|---|---|---|---|---|
| `FR-ADM-001` | Clinic setup | P0 | Fase 1 | berubah |
| `FR-ADM-002` | Multi-branch management | Add-on | Fase 5+ | berubah |
| `FR-ADM-003` | User and role management | P0 | Fase 1 | tetap |
| `FR-ADM-004` | Branch-level access | P1 | Fase 5+ | tetap |
| `FR-ADM-005` | Audit trail | P0 | Fase 1 | berubah |
| `FR-ADM-006` | Localization and regulatory parameters | P0 | Fase 1 | tetap |
| `FR-ADM-007` | Service configuration | P0 | Fase 3 | tetap |
| `FR-ADM-008` | Operational dashboard | P0 | Fase 3 | tetap |
| `FR-ADM-009` | Report export | P1 | Fase 3 | tetap |
| `FR-ADM-010` | Practitioner registry | P0 | Fase 2 | tetap |
| `FR-ADM-011` | Document templates | P0 | Fase 3 | tetap |
| `FR-ADM-012` | Data retention | P0 | Fase 1 | tetap |
| `FR-ADM-013` | Clinical letters | P1 | Fase 5+ | tetap |
| `FR-ADM-014` | Audit log viewer | P0 | Fase 1 | tetap |
| `FR-ADM-015` | Core reports | P0 | Fase 3 | tetap |
| `FR-ADM-016` | Master data import | P0 | Fase 3 | tetap |
| `FR-ADM-017` | Configuration change history | P0 | Fase 1 | tetap |

### 5.8 Localization & Regulatory — 7 fungsi

| ID | Fungsi | Prioritas | Fase | Status |
|---|---|---|---|---|
| `FR-LOC-001` | Language framework | P0 | Fase 1 | tetap |
| `FR-LOC-002` | Regional formats | P0 | Fase 1 | tetap |
| `FR-LOC-003` | Identifier types | P0 | Fase 1 | tetap |
| `FR-LOC-004` | Tax configuration | P0 | Fase 3 | tetap |
| `FR-LOC-005` | Record-keeping parameters | P0 | Fase 1 | tetap |
| `FR-LOC-006` | Code sets | P0 | Fase 2 | tetap |
| `FR-LOC-007` | Additional languages | P2 | Fase 5+ | tetap |

### 5.9 Integration API — 4 fungsi

| ID | Fungsi | Prioritas | Fase | Status |
|---|---|---|---|---|
| `FR-INT-001` | Integration API | P1 | Fase 4 | berubah |
| `FR-INT-002` | Webhooks / events | P2 | Fase 5+ | tetap |
| `FR-INT-003` | Integration credentials | P1 | Fase 4 | tetap |
| `FR-INT-004` | Standards-based export (FHIR) | P2 | Fase 5+ | tetap |

### 5.10 Platform & Distribution — 20 fungsi

| ID | Fungsi | Prioritas | Fase | Status |
|---|---|---|---|---|
| `FR-PLT-001` | Installer | P0 | Gugur | gugur |
| `FR-PLT-002` | System requirements check | P0 | Gugur | gugur |
| `FR-PLT-003` | First-run setup wizard | P0 | Fase 1 | berubah |
| `FR-PLT-004` | Secure defaults | P0 | Fase 1 | berubah |
| `FR-PLT-005` | Signed updates | P0 | Gugur | gugur |
| `FR-PLT-006` | Safe update with rollback | P0 | Gugur | gugur |
| `FR-PLT-007` | Backup scheduler | P0 | Gugur | gugur |
| `FR-PLT-008` | Restore and restore test | P0 | Gugur | gugur |
| `FR-PLT-009` | License registration | P0 | Gugur | gugur |
| `FR-PLT-010` | Module entitlement | P0 | Gugur | gugur |
| `FR-PLT-011` | License grace and non-lock | P0 | Gugur | gugur |
| `FR-PLT-012` | Opt-in telemetry | P0 | Fase 1 | berubah |
| `FR-PLT-013` | System status page | P0 | Fase 1 | berubah |
| `FR-PLT-014` | Support bundle | P0 | Fase 3 | berubah |
| `FR-PLT-015` | Full data export | P0 | Fase 3 | berubah |
| `FR-PLT-016` | Auto-start and recovery | P0 | Gugur | gugur |
| `FR-PLT-017` | Time synchronization check | P1 | Gugur | gugur |
| `FR-PLT-018` | Managed cloud backup | Add-on | Fase 1 | berubah |
| `FR-PLT-019` | Remote access | Add-on | Gugur | gugur |
| `FR-PLT-020` | In-app help | P0 | Fase 3 | tetap |

### 5.12 Notifications — 3 fungsi

| ID | Fungsi | Prioritas | Fase | Status |
|---|---|---|---|---|
| `FR-NTF-001` | In-app notifications | P1 | Fase 3 | tetap |
| `FR-NTF-002` | Patient reminders | Add-on | Fase 5+ | tetap |
| `FR-NTF-003` | Communication consent | P1 | Fase 2 | tetap |

### 5.13 Cloud Platform & Multi-tenancy — 11 fungsi

| ID | Fungsi | Prioritas | Fase | Status |
|---|---|---|---|---|
| `FR-CLD-001` | Isolasi tenant dengan Row Level Security | P0 | Fase 1 | baru |
| `FR-CLD-002` | Middleware konteks tenant | P0 | Fase 1 | baru |
| `FR-CLD-003` | Harness uji dua tenant di CI | P0 | Fase 1 | baru |
| `FR-CLD-004` | Pendaftaran mandiri + verifikasi surel | P0 | Fase 1 | baru |
| `FR-CLD-005` | Provisioning tenant atomik | P0 | Fase 1 | baru |
| `FR-CLD-006` | Penerimaan ToS + DPA berversi | P0 | Fase 1 | baru |
| `FR-CLD-007` | Pencegahan penyalahgunaan pendaftaran | P0 | Fase 1 | baru |
| `FR-CLD-008` | Deploy tanpa downtime + rollback otomatis | P0 | Fase 1 | baru |
| `FR-CLD-009` | Migrasi expand/contract maju-saja | P0 | Fase 1 | baru |
| `FR-CLD-010` | Metering biaya per tenant | P0 | Fase 1 | baru |
| `FR-CLD-011` | PWA shell + cache luring baca-saja | P1 | Fase 1 | baru |

### 5.14 Orders & Diagnostic Results — 8 fungsi

Prioritas dan fase di bagian ini **usulan** (permintaan PO 16 Nov 2026), bukan prioritas BRD. Pemecahan menjadi delapan fungsi dan catatannya adalah usulan penyusun: yang berasal langsung dari permintaan PO ditandai (PO), selebihnya (asumsi) dan perlu dikonfirmasi.

| ID | Fungsi | Prioritas | Fase | Status |
|---|---|---|---|---|
| `FR-ORD-001` | Lab and radiology orders | P1 | Fase 3 | tambahan |
| `FR-ORD-002` | Test catalog with LOINC codes | P1 | Fase 3 | tambahan |
| `FR-ORD-003` | Order destination: internal or partner lab | P1 | Fase 3 | tambahan |
| `FR-ORD-004` | Order status tracking | P1 | Fase 3 | tambahan |
| `FR-ORD-005` | Structured results with reference ranges | P1 | Fase 3 | tambahan |
| `FR-ORD-006` | Abnormal result flags | P1 | Fase 3 | tambahan |
| `FR-ORD-007` | External result upload (PDF) | P1 | Fase 3 | tambahan |
| `FR-ORD-008` | Result acknowledgement by doctor | P1 | Fase 3 | tambahan |

Catatan per fungsi:

- `FR-ORD-001` — (PO) order pemeriksaan laboratorium dan radiologi. (asumsi) dibuat oleh dokter dari kunjungan; siapa yang boleh memesan belum diputuskan.
- `FR-ORD-002` — (PO) hasil berkode LOINC. (asumsi) katalog pemeriksaan klinik sebagai tempat kode itu berada; apakah LOINC dibundel atau dimasukkan klinik: OD-22.
- `FR-ORD-003` — (PO) dikerjakan secara internal atau di lab rekanan. (asumsi) order dicatat ke salah satunya; tanpa integrasi otomatis dengan sistem lab.
- `FR-ORD-004` — (PO) status order. (asumsi) dari dipesan sampai hasil tersedia, termasuk dibatalkan; daftar statusnya belum ditetapkan.
- `FR-ORD-005` — (PO) hasil terstruktur dengan nilai rujukan. (asumsi) dengan satuan.
- `FR-ORD-006` — (PO) flag abnormal terhadap nilai rujukan.
- `FR-ORD-007` — (PO) PDF hasil eksternal ditautkan ke order. BRD §9.2 merencanakan object storage S3-compatible untuk lampiran (seperti `FR-PAT-010`); belum ada penyimpanan berkas di kode maupun di VPS development, jadi cara penyimpanannya diputuskan di OD-22.
- `FR-ORD-008` — (PO) dokter menandai hasil eksternal "sudah dibaca". (asumsi) siapa dan kapan tercatat; apakah berlaku juga untuk hasil internal adalah keputusan PO.

**Dibangun 16 Nov 2026** atas permintaan PO ("kerjakan fungsi-fungsi ini dahulu"; status log `Fase-1-Kickoff-Kode-WS1.md` §0za, README baris *Test orders & results*). Jawaban sementara atas pertanyaan di atas, semuanya bisa diubah: yang memesan dan membaca hasil adalah pemegang izin tulis rekam medis (`clinical.write`; **belum ada izin terpisah**); satu order untuk satu pemeriksaan; PDF disimpan di database klinik (≤ 5 MB, ≤ 10 per order); kode LOINC dicari dari daftar *LOINC Universal Lab Orders* yang dibundel (file resmi LOINC, 17 Nov 2026) atau diketik klinik; tabel LOINC lengkap dan kode radiologi tidak dibundel; "sudah dibaca" berlaku untuk semua hasil, bukan hanya hasil eksternal.

Belum dicakup (tidak ada dalam permintaan): penagihan dari order, izin terpisah untuk pemesan dan pembaca hasil, peringatan hasil abnormal ke dokter, integrasi otomatis dengan sistem lab. **Belum ada alur koreksi hasil** (hasil dan laporan terkunci; hasil yang keliru tidak bisa diperbaiki) dan nilai rujukan hanya satu rentang per parameter (tanpa usia dan jenis kelamin). Terpisah dari itu: ketentuan lisensi LOINC (Regenstrief) belum ditelaah dan ikut tinjauan legal "lisensi terminologi" BRD.

---

## 6. Rencana development

| Fase | Periode | Fungsi | Isi |
|---|---|---|---|
| **Fase 0** | 2 – 20 Nov 2026 | 0 | Keputusan OD-13…OD-16, OD-19, OD-20 · spike infrastruktur |
| **Fase 1** | 23 Nov – 23 Des 2026 | **27** | Platform foundation cloud: isolasi tenant, auth/RBAC, audit, konfigurasi, lokalisasi, delivery |
| **Fase 2** | 4 Jan – 12 Feb 2027 | **46** | Pasien, janji temu & antrean, encounter, diagnosis, prosedur, resep |
| **Fase 3** | Feb – Mar 2027 | **52** (44 + 8 usulan) | Farmasi & stok, tagihan & payer, dasbor & laporan, impor/ekspor data, order & hasil penunjang (8 tambahan 16 Nov, usulan) |
| **Fase 4** | Mar – Apr 2027 | **2** | Integration API · dokumentasi, pentest, pilot, rilis publik |
| **Fase 5+** | pasca-rilis | **13** | Add-on, payer network, multi-branch, FHIR, bahasa tambahan |

### Fase 0 — gerbang, bukan harapan

Enam keputusan harus tertutup sebelum 20 Nov. Lima sudah tercatat; satu sudah diuji:

| # | Keputusan | Memblokir |
|---|---|---|
| OD-13 | Ratifikasi ADR-001 | **Seluruh** pekerjaan backend |
| OD-14 | Penyedia cloud + region | WS-6; tidak ada tempat men-deploy |
| OD-15 | Strategi luring | Apakah `FR-CLD-011` masuk Fase 1 (±1 minggu frontend) |
| OD-16 | Batas biaya per klinik per bulan | Ambang untuk `FR-CLD-010` |
| OD-19 | Nitro atau NestJS untuk API | `FR-CLD-001` isolasi tenant |
| OD-20 | Naik ke Vuetify 4 + Nuxt 4 | **Sudah diuji** — 1 baris Nuxt, 5 perbaikan SCSS Vuetify, 2 pekerjaan CSS tersisa |

**Satu keputusan yang harus dihapus:** `OD-02` matriks OS dan perangkat keras yang didukung.
Di cloud tidak ada perangkat keras klinik yang perlu didukung. Jangan biarkan menghabiskan waktu Fase 0.

### Fase 1 — gerbang G-1 dan G-2 tidak dapat dinegosiasikan

Isolasi tenant terbukti di setiap endpoint, dan kueri tanpa konteks tenant mengembalikan nol baris.
Bila keduanya gagal pada gerbang Rabu 23 Des, Fase 2 tidak dimulai.

### Keputusan skema yang harus diambil di Fase 2

`FR-CLN-002` vital sign harus disimpan sebagai **deret waktu yang bisa di-query**, bukan kolom
di baris encounter. Usulan design 01 Rekam Memanjang dan 02 Berbasis Masalah keduanya mustahil
tanpa itu, dan mengubahnya setelah ada data produksi adalah migrasi yang mengenai seluruh tenant
dalam satu peristiwa.

---

## 7. Beban per fase — pemeriksaan kewarasan

| Fase | Fungsi | Hari kerja | Fungsi/hari | Penilaian |
|---|---|---|---|---|
| Fase 1 | 27 | 23 | 1,2 | Kapasitas backend sudah terlampaui 10% sebelum mulai |
| Fase 2 | 46 | ±30 | 1,5 | Padat; belum pernah diestimasi per fungsi |
| Fase 3 | 52 (44 + 8 usulan) | ±30 | 1,7 | Billing dan stok paling mudah salah secara diam-diam; bila usulan order & hasil penunjang diterima, Fase 3 menjadi yang terpadat |
| Fase 4 | 2 | ±20 | 0,1 | Bukan soal fungsi — dokumentasi, pentest, pilot |

Angka ini bukan estimasi. Yang ditunjukkannya satu hal: **Fase 2 dan 3 membawa beban yang belum
pernah diestimasi sama sekali, sementara Fase 1 sudah diestimasi dan ternyata sudah melebihi
kapasitas.** Pola itu biasanya berakhir dengan fase yang mundur.

---

## 8. Dua konsekuensi komersial

**Dua add-on berbayar kehilangan alasan untuk berbayar.** `FR-PLT-018` managed cloud backup dan
`FR-APT-008` pengingat pasien dulu sulit di self-hosted, jadi wajar dijual. Di cloud keduanya
mudah — backup malah menjadi wajib, bukan opsional. Model monetisasi BRD §2.3 perlu ditinjau ulang.

**Satu add-on jadi jauh lebih murah.** `FR-ADM-002` multi-branch hampir gratis di cloud, karena
`site_id` sudah ada di model data sejak BR-002. Itu mengubah urutan prioritas add-on pasca-rilis.
