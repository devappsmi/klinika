# UCMS on one server (development VPS)

OD-14, interim decision (25 Oct 2026): the application is deployed on a **development VPS**
of a local cloud provider, with **PostgreSQL on the same server** until the final cloud
platform is chosen. This folder runs the whole stack there with Docker Compose:

| Service | What it does | Reachable from |
|---|---|---|
| `proxy` (Caddy) | One address for everything: `/v1/*` and `/health` → API, the rest → web app. Plain HTTP on port 8080 behind Traefik (or for an IP address), or automatic HTTPS (Let's Encrypt) for a domain of its own | port 8080 — or 80/443 in setup (3) — **the only published ports** |
| `web` | The Nuxt app (served by its Nitro server) | the proxy |
| `api` | The NestJS API (`UCMS_NODE_ENV`: `production` in setups 2 and 3 — Secure cookies, strict configuration; `development` in setup 1, plain HTTP) | the proxy |
| `postgres` | PostgreSQL 18, data in the `ucms_pgdata` volume | the API, the migrations and the backup job only (internal network, no route out) |
| `db-bootstrap`, `db-migrate` | One-shot jobs on every deploy: roles (`NOSUPERUSER NOBYPASSRLS`) and database, then forward-only migrations and the bundled code sets (ICD-10; ~6 s the first time, skipped after) | — |
| `backup` | A dump of the whole database every night, checked readable, checksummed, pruned | — |

Tested end to end (25–26 Oct): fresh deploy, HTTPS through the proxy, sign-up → e-mail
verification → MFA, an import through the web app, a full data export streamed through
the proxy (valid ZIP), backup, restore drill, real restore, rollback; and (26 Oct) the two
setups below: by IP address over plain HTTP, and behind Traefik (HTTPS at Traefik, Secure
cookies, the client's own IP in the audit trail, port 8080 refused to anyone but Traefik).

## Three setups — pick one in `.env`

| | Who terminates HTTPS | Browser address | `.env` |
|---|---|---|---|
| **(1) Now: IP address** | nobody (plain HTTP) — **testing only, never real patient data** | `http://<server-ip>:8080` | the default in `.env.example` |
| **(2) Later: domain through Traefik** on another server | Traefik | `https://ucms-dev.example.com` | block (2), plus `traefik/ucms.yml` on the Traefik server |
| (3) Domain straight to this server | Caddy here (Let's Encrypt) | `https://ucms-dev.example.com` | block (3) |

(1) and (2) publish **one port** (`UCMS_HTTP_PORT`, 8080) through `compose.behind-proxy.yml`
(selected by `COMPOSE_FILE` in `.env`; needs Docker Compose 2.24.4 or newer). Going from (1)
to (2) changes only `.env` values — `bash deploy.sh --no-build` applies them; the data stays.

The full data export for clinics is **off** (`DATA_EXPORT=off`, decision of 26 Oct): no
menu entry, and its API answers 404. `DATA_EXPORT=on` brings it back.

Two-factor sign-in is **off** on the development server (`MFA=off`, decision of 4 Nov): the password
alone signs in, for clinic users and platform staff, and the MFA screens are hidden. Stored
authenticator secrets are kept; `MFA=on` (then `bash deploy.sh --no-build`) asks for codes again.
Set it back to `on` before real clinics use the server.

The server is **one clinic** (`TENANCY=single`, decision of 14 Nov): the first person to open the app sets the
clinic up (the sign-up form, called *Set up your clinic*) and becomes its administrator; after that sign-up is
closed (`409 SETUP_COMPLETE`), sign-in needs no Clinic ID, and the platform console (`/v1/platform/*`, `/platform/*`)
answers 404. There is **no key** on that first page, so until it is done anyone who reaches the server first
owns it: restrict the address with `UCMS_ALLOW_FROM`, or open the port only after you set the clinic up.
The database is the same as in the multi-clinic mode (`organization_id` and row-level security stay), and
`TENANCY=multi` brings the old behaviour back. A server that already holds several clinics keeps working with
the Clinic ID (it is still required to tell them apart); for a clean single-clinic server reset the database.

## What the server needs

- Linux x86-64 with **Docker Engine 24+** and the Compose plugin **2.24.4+** (`docker compose version`).
- **2 vCPU, 4 GB RAM, 20 GB disk** at least. Building the web image takes ~2 GB RAM.
- Setups (1) and (2): port **8080** reachable — from everyone in (1), from the Traefik server
  in (2). Setup (3): a domain whose DNS A record points to this server and ports **80 and 443**
  open to the internet (Let's Encrypt checks port 80).
- Outbound HTTPS while building (Docker Hub, npm registry).

## First deployment

```bash
# 1. The code on the server, e.g. in /opt/ucms (git clone, or copy the folder as a zip:
#    the shell scripts must keep LF line endings).
cd /opt/ucms/deploy/vps

# 2. Settings: generates every password and key into .env (mode 600).
bash init.sh
nano .env          # setup (1): put this server's IP in UCMS_PUBLIC_URL (and SMTP if you have one)

# 3. Build, migrate, start, wait until healthy (first time: a few minutes).
bash deploy.sh
```

**Keep a copy of `.env` away from the server.** `APP_ENCRYPTION_KEY` encrypts the MFA
secrets: a restored database is useless for MFA without it.

### The first platform admin (once)

```bash
. ./lib.sh; load_env    # reads .env without running it as shell code
curl -s -X POST "$UCMS_PUBLIC_URL/v1/platform/staff" \
  -H "x-platform-key: $PLATFORM_API_KEY" -H "content-type: application/json" \
  -d '{"email":"you@example.com","displayName":"Your Name","role":"admin"}'
# The answer holds a temporary password; sign in at $UCMS_PUBLIC_URL/platform/login.
```

### The first clinic

With `TENANCY=single` (the default in `.env.example`) just open `UCMS_PUBLIC_URL`: every page leads to *Set up your
clinic*. Fill it in once; you are signed in as the administrator and continue with the setup wizard. The
description below is for `TENANCY=multi`.

Open `UCMS_PUBLIC_URL` → *Sign up*. With `SIGNUP_EMAIL_VERIFICATION=off` (the default in
`.env.example`, for a development server) the clinic is created and you are signed in at once
— next step: the authenticator (MFA), then the setup wizard. The abuse checks still run: a
suspicious sign-up is held; release it at `/platform/signups` (marked *E-mail not confirmed*).

Without the e-mail, the password is what proves who is asking:

- An address with a registration still waiting (e.g. made while the e-mail was required)
  continues only with the **password chosen then**. Five wrong passwords lock that
  registration (it is purged after `SIGNUP_UNVERIFIED_RETENTION_HOURS`, 72 h by default).
- An address that got a clinic in the last 24 hours gets no second one (*sign in instead*).
- An address a reviewer rejected is held for review again.
- At most 10 sign-ups per address per hour (`SIGNUP_RL_EMAIL`).

While it is `off`, anyone who can open `/signup` creates a clinic with any address: when you
can, let only your own addresses in (`UCMS_ALLOW_FROM`). The API logs a warning at every
start while it is off.

With `SIGNUP_EMAIL_VERIFICATION=on` and `MAIL_TRANSPORT=log`, no e-mail is sent: the
confirmation link is in the API log:

```bash
docker compose logs api | grep -o 'https\?://[^" ]*token=[^" ]*' | tail -1
```

For real e-mail set `MAIL_TRANSPORT=smtp`, `SMTP_URL` and `MAIL_FROM` in `.env` (and
`SIGNUP_EMAIL_VERIFICATION=on` before real clinics), then `bash deploy.sh --no-build`.

`LEGAL_ALLOW_DRAFT=on` lets clinics accept the **draft** ToS/DPA on this development
server. Set it `off` before any real clinic uses the server: sign-up then waits for the
final texts from Legal.

## Setup (2): the domain through Traefik

Traefik runs on another server and terminates HTTPS; it forwards to `http://<this server>:8080`.

**On the Traefik server** — copy [`traefik/ucms.yml`](traefik/ucms.yml) into Traefik's
dynamic-configuration directory (`providers.file.directory`) and set in it:

- the domain in both `rule: Host(...)` lines,
- this server's IP in `url` (`http://<this server>:8080`),
- `entryPoints` and `certResolver` as your Traefik names them (`web`, `websecure`,
  `letsencrypt` are common names, not fixed ones).

Point the domain's DNS at the **Traefik** server. Traefik watches the directory: no restart.
It health-checks `/health` every 10 s and stops sending traffic while UCMS is down.

**On this server** — in `.env`, comment out block (1), uncomment block (2), then:

```dotenv
UCMS_PUBLIC_URL=https://ucms-dev.example.com
UCMS_NODE_ENV=production
UCMS_ALLOW_FROM=198.51.100.10        # the address Traefik connects FROM
UCMS_TRUSTED_PROXIES=198.51.100.10   # the same address
```

```bash
bash deploy.sh --no-build
```

- `UCMS_ALLOW_FROM`: Caddy drops every connection that does not come from Traefik, so port
  8080 cannot be used to go around Traefik. This is checked on the connection's own address,
  inside the proxy container, because **ports published by Docker bypass `ufw`**. Use the
  address Traefik connects *from*: its public IPv4, or its private/tunnel IP when the two
  servers talk over a private network or WireGuard. Traefik must reach this server over
  **IPv4** (over IPv6 Docker's port proxy hides the source address and every request is
  dropped). Addresses or CIDR ranges, separated by spaces — `deploy.sh` checks the syntax
  and refuses a bad value before replacing anything.
- `UCMS_TRUSTED_PROXIES`: only Traefik's `X-Forwarded-For` is believed, so the audit trail and
  the rate limits see the client's own IP, and nobody else can forge one.
- Secure cookies come from `UCMS_NODE_ENV=production`; Traefik must serve the site over HTTPS
  (it does: the router is on `websecure` with a certificate).
- Uploads up to 10 MB (imports) pass Traefik's defaults; nothing to change there.
- Users sign in again once after the switch (the address changed).

> **The hop from Traefik to this server is plain HTTP.** `UCMS_ALLOW_FROM` decides who may
> connect; it does not hide the traffic: passwords, session cookies and clinical data cross
> the network between the two servers unencrypted. Fine for development data. **Before real
> patient data**, put that hop on a private network between the servers (same provider) or a
> WireGuard tunnel, and set `url` in `traefik/ucms.yml` and `UCMS_ALLOW_FROM` to the private
> addresses — or move to the final platform (OD-14).

> **From setup (1) to real data.** Passwords typed over plain HTTP in setup (1) — platform
> staff, clinic admins — and `PLATFORM_API_KEY` should not be trusted afterwards: change them
> once setup (2) is live, or start from an empty database before the first real clinic.

## Setup (1): by IP address, now

`.env.example` is already setup (1): plain HTTP on port 8080, `UCMS_NODE_ENV=development`
(without HTTPS the session cookie cannot be `Secure`, which production mode refuses), open to
everyone, no `X-Forwarded-For` believed (`UCMS_TRUSTED_PROXIES=127.0.0.1/32`: a client cannot
forge its address). Only put this server's IP in `UCMS_PUBLIC_URL`. **Testing only — never
real patient data**, and keep `SIGNUP_ENABLED=on` only while you want people to register.
Clients reaching the server over IPv6 (when it has IPv6) all appear with one Docker address:
they share one rate-limit bucket.

## Updating

```bash
cd /opt/ucms/deploy/vps
bash backup-now.sh                 # a backup first
bash update.sh                     # main only: switches to main, git pull --ff-only, then deploy.sh
                                   # (builds, keeps the running images as :previous, migrates, restarts)
```

The application restarts for a few seconds (one copy of each service: this is not the
zero-downtime deploy of gate G-4). If the new version misbehaves:

```bash
bash rollback.sh                   # the previous images again
```

Rollback changes the **application only**. Migrations are forward-only and each release's
schema works with the previous release (expand/contract), so the database stays as it is.

## Synthetic demo data (development server only)

`scripts/seed-master-data.mjs` fills one clinic with invented master data (staff, licences,
schedules, services and prices, payers, drugs, laboratory and radiology tests with partner labs, patients, optionally an opening stock) through
the API — see "Synthetic master data" in the main README. On the server, without Node
installed, run it in a throw-away Node container that reaches the proxy on this machine:

```bash
cd /opt/ucms
read -rsp 'Admin password: ' UCMS_SEED_PASSWORD; echo; read -rsp 'Demo staff password: ' UCMS_SEED_STAFF_PASSWORD; echo
export UCMS_SEED_PASSWORD UCMS_SEED_STAFF_PASSWORD      # read -s: the passwords stay out of the shell history
docker run --rm --network host -e UCMS_SEED_PASSWORD -e UCMS_SEED_STAFF_PASSWORD \
  -v "$PWD/scripts:/seed:ro" node:22-alpine node /seed/seed-master-data.mjs \
  --url http://127.0.0.1:8080 --new-clinic "Klinik Demo Sehat" --email admin@klinik-demo.example --with-stock
```

For an existing clinic use `--clinic <sign-in code> --email <its administrator>` instead of
`--new-clinic`, and `--dry-run` first. From a PC with Node 22 the same command works with the
domain (setup 2, HTTPS); `--url http://<server-ip>:8080` (setup 1) works too but sends the
passwords unencrypted, so prefer running it on the server. The script refuses a server whose
Terms of Service are final (`LEGAL_ALLOW_DRAFT=off`). **Never on a server with
real patient data**: the records are permanent like any other (they can be deactivated, not deleted).

## Backups and restore (gate G-5)

- Every night at `UCMS_BACKUP_HOUR` (default 02:00 Asia/Jakarta): `backups/daily/ucms-<time>.dump`
  (custom format, compressed) + `.sha256` + the roles; kept 14 days, Sundays also 8 weeks in
  `backups/weekly/`. Taken as the superuser, so it holds **every clinic**.
- Now: `bash backup-now.sh`.
- **The database and its backups are on the same disk.** Losing the server loses both.
  Copy `backups/` and `.env` elsewhere every night, e.g. from another machine:
  `rsync -a --delete user@server:/opt/ucms/deploy/vps/backups/ /safe/ucms-backups/`.
- **Restore drill** (do it monthly, and write the numbers down): `bash restore-drill.sh` restores
  the latest backup into a scratch database, prints how long it took (RTO), the backup's age
  (RPO) and what it holds next to the live database, then drops it. Live data is not touched.
- **Real restore**: `bash restore.sh backups/daily/ucms-<time>.dump` — asks you to type
  `RESTORE`, takes a safety backup of the current state, stops the application, restores,
  migrates and starts again. Everything recorded after that backup is lost.

RPO with nightly dumps is up to 24 hours; point-in-time recovery comes with the final
platform (OD-14).

## Day to day

```bash
docker compose ps                         # what runs, and its health
docker compose logs -f --tail=100 api     # API log (JSON lines)
docker compose exec backup psql -d ucms   # SQL as the superuser (careful: bypasses row-level security)
```

Container logs rotate at 10 MB × 5 per service.

## Security notes

- Only port 8080 (setups 1 and 2) or 80/443 (setup 3) is published; PostgreSQL has no
  published port and no route out. Close everything else with the firewall:
  `ufw allow OpenSSH && ufw enable`. Docker opens its published port itself, past `ufw` —
  which is why setup (2) restricts port 8080 inside Caddy (`UCMS_ALLOW_FROM`).
- `.env` is created with mode 600; keep it out of git (`.gitignore` here).
- The application connects as `ucms_app` (no superuser, no BYPASSRLS); only the bootstrap job
  and the backup job use the `postgres` superuser, on the internal network.

## Not yet (until the final OD-14 platform)

Zero-downtime deploy with automatic rollback (G-4), point-in-time recovery and off-site
backups by default (G-5), metering per clinic (G-9), a status page, managed TLS
certificates for many domains.
