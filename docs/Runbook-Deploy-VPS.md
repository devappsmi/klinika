# Runbook — Deploy UCMS ke VPS Development (lewat IP)

| | |
|---|---|
| **Tanggal** | 26 Okt 2026 |
| **Setup** | (1) **lewat IP**, HTTP biasa di port 8080 — khusus uji, **tanpa data pasien sungguhan** |
| **Paket** | `D:\SOURCE CODE\UCMS\_incoming\ucms-deploy-20261026c.tar.gz` (376 berkas, 1,7 MB) · SHA-256 `c543012ac9e965a6b933a56b70aad9d266d3dd492dd5e72def2314bf18b85e86` — versi **c**: pendaftaran klinik tanpa konfirmasi e-mail (`SIGNUP_EMAIL_VERIFICATION=off`), sudah termasuk perbaikan hasil review. Paket `…20261026b` di folder yang sama **jangan dipakai** |
| **Build image** | **Di VPS sendiri** — `deploy.sh` membangun image API dan web dari kode yang diekstrak; tidak ada image yang dikirim dari luar, tidak perlu registry |
| **Rujukan** | `deploy/vps/README.md` (English, lengkap) · kickoff §0g, §0i |

Ganti `<IP>` dengan IP publik VPS dan `<user>` dengan user SSH Anda.

## 0. Yang disiapkan

- VPS Linux x86-64 (Ubuntu 22.04/24.04), **min. 2 vCPU, 4 GB RAM, 20 GB disk**, akses SSH dengan sudo.
- Firewall penyedia cloud (security group) membuka **TCP 22** dan **TCP 8080**.
- VPS bisa keluar ke internet (HTTPS) saat build: **Docker Hub** (`node:26-bookworm-slim`, `postgres:18`, `caddy:2`) dan **registry npm** (`registry.npmjs.org`, termasuk pnpm).
- Di HP: aplikasi authenticator (Google Authenticator, Authy, dll.) — MFA wajib untuk admin.

## 1. Siapkan VPS (sekali)

```bash
ssh <user>@<IP>

# Docker Engine + Compose plugin
curl -fsSL https://get.docker.com | sudo sh
docker compose version            # harus 2.24.4 atau lebih baru

# Bila RAM ≤ 4 GB: swap 2 GB (build web butuh ±2 GB RAM)
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab

# Firewall OS (port 8080 dibuka Docker sendiri)
sudo ufw allow OpenSSH && sudo ufw --force enable
```

## 2. Kirim kode dari PC ke VPS

Di **PowerShell** PC Windows:

```powershell
scp "D:\SOURCE CODE\UCMS\_incoming\ucms-deploy-20261026c.tar.gz" <user>@<IP>:/tmp/
```

(Atau WinSCP: unggah file yang sama ke `/tmp/`.)

Di VPS:

```bash
sha256sum /tmp/ucms-deploy-20261026c.tar.gz    # harus c543012a…5e86
sudo mkdir -p /opt/ucms
sudo tar -xzf /tmp/ucms-deploy-20261026c.tar.gz -C /opt/ucms
cd /opt/ucms/deploy/vps
```

## 3. Buat pengaturan (`.env`)

```bash
sudo bash init.sh          # membuat .env, semua sandi & kunci dibangkitkan acak
sudo nano .env
```

Ubah **satu baris** (blok setup 1 sudah aktif):

```dotenv
UCMS_PUBLIC_URL=http://<IP>:8080
```

Biarkan yang lain. Penting: alamat ini harus **persis** alamat yang dibuka di browser — kalau beda, login ditolak.

**Simpan salinan `.env` di luar VPS** (`sudo cat .env`, simpan di password manager). `APP_ENCRYPTION_KEY` di dalamnya dibutuhkan untuk restore.

## 4. Deploy

```bash
sudo bash deploy.sh
```

Yang terjadi: image `ucms-api` dan `ucms-web` **dibangun di VPS** (unduh base image + paket npm, kompilasi API dan web), lalu database disiapkan, migrasi dijalankan, code set ICD-10 dimuat, dan semua layanan dinyalakan. Build pertama 5–15 menit (2 vCPU); build berikutnya lebih cepat karena cache. Selesai bila muncul:

```
code sets: 2 loaded, 0 already loaded
== up: http://<IP>:8080
```

Cek:

```bash
sudo docker compose ps                       # api, web, postgres sehat; proxy & backup jalan
curl -s http://127.0.0.1:8080/health         # {"status":"ok",...}
```

Buka `http://<IP>:8080` di browser.

Ruang disk: image ±1,5 GB + cache build beberapa GB. Bila disk mulai penuh setelah beberapa kali update: `sudo docker builder prune -f` (menghapus cache build saja; image `:previous` untuk rollback tetap ada).

## 5. Admin platform pertama (sekali) — hanya bila `TENANCY=multi`

> Dengan `TENANCY=single` (bawaan `.env.example` sejak 14 Nov 2026) **tidak ada konsol platform**: lewati langkah ini dan lanjut ke langkah 6.

```bash
cd /opt/ucms/deploy/vps
sudo bash -c '. ./lib.sh; load_env; curl -s -X POST "http://127.0.0.1:8080/v1/platform/staff" \
  -H "x-platform-key: $PLATFORM_API_KEY" -H "content-type: application/json" \
  -d "{\"email\":\"<email-anda>\",\"displayName\":\"<nama-anda>\",\"role\":\"admin\"}"'
```

Jawabannya berisi **sandi sementara**. Masuk di `http://<IP>:8080/platform/login` → ganti sandi → daftarkan authenticator.

## 6. Klinik pertama

**Server satu klinik (`TENANCY=single`, bawaan):** buka `http://<IP>:8080` — semua halaman mengarah ke *Set up your clinic*. Isi nama klinik, data admin dan **sandi**, setujui syarat, klik *Set up clinic*. Anda langsung masuk sebagai admin → wizard setup klinik. Setelah itu halaman ini **tertutup** (sign-up menjawab 409), login tidak meminta Clinic ID, dan konsol platform tidak ada. **Halaman pertama ini tanpa kunci**: sebelum klinik dibuat, siapa pun yang membuka server lebih dulu menjadi admin. Isi `UCMS_ALLOW_FROM` di `.env` dengan IP Anda, atau buat klinik segera setelah server menyala. Bagian di bawah ini untuk `TENANCY=multi`.

Selama pengembangan, **konfirmasi e-mail dilewati** (`SIGNUP_EMAIL_VERIFICATION=off`, sudah tertulis di `.env` dari `init.sh`):

1. Buka `http://<IP>:8080/signup`, isi data klinik, admin klinik **dan sandi**, klik *Create clinic*.
2. Langsung masuk → daftarkan authenticator (MFA) → wizard setup klinik. Tidak ada e-mail, tidak ada tautan.
3. Bila muncul "pendaftaran sedang ditinjau" (sistem anti-penyalahgunaan tetap berjalan), setujui di `http://<IP>:8080/platform/signups` sebagai admin platform.
4. Tanpa e-mail, **sandi** yang membuktikan siapa yang mendaftar:
   - *"A registration with this e-mail is already waiting"*: ada pendaftaran lama yang belum dikonfirmasi untuk e-mail itu → daftar ulang dengan **sandi yang sama** seperti saat itu (atau pakai e-mail lain). Sandi salah dihitung; **5 kali salah → pendaftaran itu terkunci** (*"Too many wrong passwords"*) dan baru hilang setelah 72 jam — pakai e-mail lain.
   - *"A clinic was created with this e-mail in the last 24 hours"*: klinik untuk e-mail itu sudah ada → masuk saja di `http://<IP>:8080/auth/login` dengan Clinic ID-nya. Klinik kedua dengan e-mail yang sama baru bisa setelah 24 jam.
   - E-mail yang pernah **ditolak** admin platform selalu masuk antrean tinjauan lagi.
   - Maksimal 10 pendaftaran per e-mail per jam.
5. Di `/platform/signups`, pendaftaran tanpa konfirmasi ditandai *E-mail not confirmed*.

Bila flag dinyalakan lagi (`SIGNUP_EMAIL_VERIFICATION=on`) tanpa SMTP, e-mail hanya ditulis ke log (`MAIL_TRANSPORT=log`); tautannya diambil dengan:

```bash
sudo docker compose logs api | grep -o 'https\?://[^" ]*token=[^" ]*' | tail -1
```

## 7. Backup & latihan restore (gerbang G-5)

Backup otomatis tiap malam pukul 02:00 WIB ke `/opt/ucms/deploy/vps/backups/`. Sekarang:

```bash
sudo bash backup-now.sh
sudo bash restore-drill.sh        # catat waktu restore (RTO) dan umur backup (RPO)
```

Salin backup + `.env` ke luar VPS secara berkala (backup dan database ada di disk yang sama):

```bash
sudo tar -czf /tmp/ucms-backup.tgz -C /opt/ucms/deploy/vps backups .env && sudo chown <user> /tmp/ucms-backup.tgz
```
```powershell
scp <user>@<IP>:/tmp/ucms-backup.tgz "D:\Backup\UCMS\"
```

## 8. Update versi berikutnya

**Server selalu mengikuti branch `main`** (keputusan PO, 7 Nov). Cara biasa, dari folder checkout git (di server ini `/home/klinika`; di runbook lama `/opt/ucms`):

```bash
cd /home/klinika/deploy/vps
sudo bash backup-now.sh
sudo bash update.sh          # pindah ke main bila perlu, git pull --ff-only, lalu deploy.sh (build ulang)
# hanya mengubah .env, tanpa kode baru: sudo bash deploy.sh --no-build
# bila versi baru bermasalah: sudo bash rollback.sh
```

`update.sh` menolak bila folder ini bukan checkout git, atau bila `main` lokal menyimpang dari GitHub (jangan mengubah file kode langsung di server). Clone pertama kali: `git clone https://github.com/devappsmi/klinika.git`; karena repo private, saat diminta password isi **Personal Access Token** GitHub (akses baca saja). Perubahan baru masuk ke server setelah PR-nya di-merge ke `main`.

Cara lama dengan paket tar (bila server tidak bisa mengakses GitHub):

```bash
# paket baru sudah di /tmp
cd /opt/ucms/deploy/vps
sudo bash backup-now.sh
sudo tar -xzf /tmp/ucms-deploy-<tanggal>.tar.gz -C /opt/ucms     # .env dan backups tidak tersentuh
sudo bash deploy.sh          # build ulang di VPS; image lama disimpan sebagai :previous
# hanya mengubah .env, tanpa kode baru: sudo bash deploy.sh --no-build
# bila versi baru bermasalah:
sudo bash rollback.sh
```

`.env` yang sudah ada **tidak ikut diperbarui** oleh paket baru. Bila sebuah versi membawa pengaturan baru, tambahkan barisnya sendiri sebelum `deploy.sh`. Contoh versi **20261026c** (VPS yang dipasang dengan paket 20261026):

```bash
cd /opt/ucms/deploy/vps
grep -q '^SIGNUP_EMAIL_VERIFICATION=' .env || echo 'SIGNUP_EMAIL_VERIFICATION=off' | sudo tee -a .env
grep '^SIGNUP_EMAIL_VERIFICATION=' .env           # SIGNUP_EMAIL_VERIFICATION=off
```

Tanpa baris itu nilai bawaan adalah `on` (konfirmasi e-mail tetap diminta).

Versi **20261104** menambah `MFA` (verifikasi dua langkah). Bawaan aplikasi `on`; untuk server development ini isi `off`:

```bash
cd /opt/ucms/deploy/vps
grep -q '^MFA=' .env || echo 'MFA=off' | sudo tee -a .env
grep '^MFA=' .env                                 # MFA=off
sudo bash deploy.sh --no-build
```

Saat `off`, login hanya memakai sandi (juga untuk staf platform); layar MFA disembunyikan. Rahasia authenticator yang sudah tersimpan tidak dihapus: `MFA=on` meminta kode lagi.

Versi **20261114** menambah `TENANCY` (satu klinik per server). Bawaan aplikasi `multi` (perilaku lama); untuk server development ini isi `single`:

```bash
cd /opt/ucms/deploy/vps
grep -q '^TENANCY=' .env || echo 'TENANCY=single' | sudo tee -a .env
grep '^TENANCY=' .env                              # TENANCY=single
sudo bash deploy.sh --no-build
```

Server yang **sudah berisi beberapa klinik** (mis. klinik uji dari sebelumnya) tetap jalan, tetapi login masih meminta Clinic ID untuk membedakannya, dan API menulis peringatan saat start. Untuk server satu klinik yang bersih, **reset database** (data uji akan hilang): `sudo docker compose down -v` lalu `sudo bash deploy.sh`, kemudian buat klinik lewat halaman *Set up your clinic*. Saat `TENANCY=multi` kembali, semuanya seperti semula.

## 9. Bila ada masalah

| Gejala | Penyebab & langkah |
|---|---|
| Browser tidak bisa membuka `http://<IP>:8080` | Port 8080 belum dibuka di firewall penyedia cloud; `sudo docker compose ps` |
| Login/daftar gagal "origin" | `UCMS_PUBLIC_URL` tidak sama persis dengan alamat di browser → perbaiki, `sudo bash deploy.sh --no-build` |
| Build berhenti / "Killed" | RAM kurang → buat swap (langkah 1), ulangi `sudo bash deploy.sh` |
| `toomanyrequests` saat build | Batas unduh Docker Hub → `sudo docker login` (akun gratis), ulangi |
| `!! the proxy configuration is invalid` | Nilai di `.env` salah (alamat dipisah **spasi**, bukan koma) |
| User lupa password | Admin klinik: **Settings → Users → ⋮ → Reset password**; password sementara baru tampil sekali, serahkan ke user (wajib diganti saat login). Akun terkunci: **Unlock account**. Alternatif: user memakai *Forgot your password?* dan tautannya diambil dari log API dengan perintah di langkah 6 (`MAIL_TRANSPORT=log`) |
| Lainnya | `sudo docker compose logs --tail=100 api web proxy` |

## 10. Batasan setup ini

- **HTTP tanpa enkripsi**: hanya untuk uji, **jangan dipakai untuk data pasien sungguhan**.
- Ekspor data penuh mati (`DATA_EXPORT=off`); teks ToS/DPA masih draf (`LEGAL_ALLOW_DRAFT=on`).
- **Verifikasi dua langkah mati** (`MFA=off`): login cukup sandi. Set `MFA=on` sebelum klinik sungguhan memakai server.
- **Server satu klinik, halaman pertama tanpa kunci** (`TENANCY=single`): selama klinik belum dibuat, pengunjung pertama menjadi admin. Batasi dengan `UCMS_ALLOW_FROM` atau buat kliniknya segera.
- Pendaftaran klinik **tanpa konfirmasi e-mail** (`SIGNUP_EMAIL_VERIFICATION=off`): siapa pun yang membuka `/signup` bisa membuat klinik dengan e-mail apa saja. Bila bisa, batasi siapa yang boleh membuka server: isi `UCMS_ALLOW_FROM` di `.env` dengan IP kantor/rumah Anda (dipisah spasi), lalu `sudo bash deploy.sh --no-build`. Log API menampilkan peringatan setiap kali start selama flag ini `off`. Sebelum klinik sungguhan memakai server: pasang SMTP, set `SIGNUP_EMAIL_VERIFICATION=on`, `sudo bash deploy.sh --no-build`.
- Deploy membuat aplikasi restart beberapa detik; backup harian (RPO ≤ 24 jam), belum PITR.
- Nanti pindah ke **domain lewat Traefik**: `deploy/vps/README.md` bagian *Setup (2)* — sebelum data pasien sungguhan, jalur Traefik → VPS lewat jaringan privat/WireGuard, dan sandi masa uji diganti.
