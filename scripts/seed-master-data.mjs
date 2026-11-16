#!/usr/bin/env node
/**
 * Fills one clinic with SYNTHETIC master data — for development and demo servers only.
 *
 *   staff accounts (doctors, nurses, midwife, pharmacy, front desk, cashiers, manager)
 *   practitioner registry (invented licence numbers) and doctors' weekly schedules
 *   service catalogue + self-pay prices, payers + contracts + their price lists
 *   drugs and consumables with prices, laboratory and radiology tests (with LOINC codes and reference
 *   ranges) and two partner labs, patients (some enrolled with a payer)
 *   favourite ICD-10 diagnoses for the new doctors, optionally an opening stock
 *
 * Everything goes through the clinic's own API, signed in as its Clinic Administrator: the
 * same path as the screens and the master data import (FR-ADM-016), so tenant isolation,
 * validation, the database guards and the audit trail all apply. Nothing touches SQL.
 *
 * Re-running is safe: what is already there (same e-mail, code, drug name, test code, partner lab name, patient name +
 * date of birth, the opening stock receipt) is skipped, so a second run only adds what is missing.
 *
 * It refuses a server whose Terms of Service are final (not drafts): drafts are accepted only
 * with LEGAL_ALLOW_DRAFT=on, a development-server setting — real clinics never get this data.
 *
 * Node 22+, no dependencies. Usage: see --help.
 */
import { createHash, randomBytes } from 'node:crypto';
import { DIAGNOSTIC_TESTS, DRUGS, FAVOURITE_DIAGNOSES, PARTNER_LABS, PAYERS, SERVICES, STAFF, applyPatientRules, licenceFor, patientKey, patients as makePatients, rng } from './seed-master-data/data.mjs';

const HELP = `Seed a clinic with synthetic master data (development / demo servers only).

Existing clinic (sign in as its Clinic Administrator):
  node scripts/seed-master-data.mjs --url http://<server>:8080 --clinic <slug> --email <admin e-mail>

New clinic (needs SIGNUP_EMAIL_VERIFICATION=off and LEGAL_ALLOW_DRAFT=on on the server):
  node scripts/seed-master-data.mjs --url http://<server>:8080 --new-clinic "Klinik Demo Sehat" --email <admin e-mail>

Options
  --url <url>              API base: the public URL (proxy) or http://localhost:3001 (default)
  --clinic <slug>          the clinic's sign-in code (organization slug)
  --new-clinic <name>      sign up a new clinic instead (Indonesia, Asia/Jakarta, IDR)
  --email <e-mail>         Clinic Administrator
  --password <pw>          their password; better: env UCMS_SEED_PASSWORD (asked for if missing)
  --totp <code>            the administrator's authenticator code, on a server with MFA=on
  --staff-password <pw>    password for the new staff accounts; better: env UCMS_SEED_STAFF_PASSWORD
                           (default: one random password, printed BEFORE any account is created)
  --email-domain <domain>  staff e-mail domain (default klinik-demo.example); only reserved
                           domains (.example .test .invalid .localhost, example.com/.net/.org)
  --patients <n>           synthetic patients (default 200, max 5000)
  --with-stock             also receive an opening stock of every drug (a goods receipt: stock
                           movements are permanent and cannot be deleted afterwards)
  --seed <n>               random seed, an integer (default 2026): the same seed gives the same data
  --dry-run                show what would be created; changes no clinic data (it still signs in
                           and runs the import's dry-run check, both of which are audited)
  --any-currency           load the rupiah numbers into a clinic that is not in IDR
  --help
  --help`;

// ---- arguments -------------------------------------------------------------------------------

const FLAGS = new Set(['with-stock', 'dry-run', 'any-currency', 'help']);
const VALUES = new Set(['url', 'clinic', 'new-clinic', 'email', 'password', 'totp', 'staff-password', 'email-domain', 'patients', 'seed']);

/** Known options only: a typo or a missing value stops the run instead of changing its meaning. */
function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new Error(`Unexpected argument: ${a}`);
    const [k, inline] = a.slice(2).split(/=(.*)/s, 2);
    if (FLAGS.has(k)) {
      if (inline !== undefined) throw new Error(`--${k} takes no value`);
      out[k] = true;
    } else if (VALUES.has(k)) {
      const v = inline ?? argv[++i];
      if (v === undefined || (inline === undefined && v.startsWith('--'))) throw new Error(`--${k} needs a value`);
      out[k] = v;
    } else throw new Error(`Unknown option --${k} (see --help)`);
  }
  return out;
}

async function askHidden(prompt) {
  if (!process.stdin.isTTY) throw new Error('No password: pass --password or set UCMS_SEED_PASSWORD');
  process.stdout.write(prompt);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  let s = '';
  return new Promise((resolve, reject) => {
    const onData = (buf) => {
      for (const ch of buf.toString('utf8')) {
        if (ch === '\r' || ch === '\n') {
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stdin.off('data', onData);
          process.stdout.write('\n');
          return resolve(s);
        }
        if (ch === '\u0003') return reject(new Error('cancelled'));
        if (ch === '\u007f') s = s.slice(0, -1);
        else s += ch;
      }
    };
    process.stdin.on('data', onData);
  });
}

// ---- HTTP --------------------------------------------------------------------------------------

class ApiError extends Error {
  constructor(method, path, status, body) {
    super(`${method} ${path} → ${status} ${body?.code ?? ''} ${body?.message ?? (typeof body === 'string' ? body.slice(0, 300) : '')}`.trim());
    this.status = status;
    this.body = body;
  }
}

/** One signed-in user: a cookie jar of one session cookie, and the CSRF header the API wants. */
class Client {
  constructor(base) {
    this.base = base.replace(/\/+$/, '');
    this.cookies = new Map();
  }

  async request(method, path, { json, body, contentType, headers = {}, raw = false } = {}) {
    for (let attempt = 0; ; attempt++) {
      const h = { 'x-requested-with': 'UCMS', accept: 'application/json', ...headers };
      if (this.cookies.size) h.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
      let payload = body;
      if (json !== undefined) {
        h['content-type'] = 'application/json';
        payload = JSON.stringify(json);
      } else if (body !== undefined) h['content-type'] = contentType ?? 'application/octet-stream';
      const res = await fetch(this.base + path, { method, headers: h, body: payload });
      for (const c of res.headers.getSetCookie?.() ?? []) {
        const [pair] = c.split(';');
        const eq = pair.indexOf('=');
        const name = pair.slice(0, eq).trim();
        const value = pair.slice(eq + 1).trim();
        if (/expires=Thu, 01 Jan 1970/i.test(c) || value === '') this.cookies.delete(name);
        else this.cookies.set(name, value);
      }
      // Sign-in and other limits: wait as told, a few times.
      if (res.status === 429 && attempt < 6) {
        const wait = Math.min(Number(res.headers.get('retry-after')) || 15, 120);
        log(`    (rate limited, waiting ${wait} s)`);
        await new Promise((r) => setTimeout(r, wait * 1000));
        continue;
      }
      const text = await res.text();
      let data = text;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        /* not JSON */
      }
      if (!res.ok) throw new ApiError(method, path, res.status, data);
      return raw ? { data, headers: res.headers } : data;
    }
  }

  get(path) {
    return this.request('GET', path);
  }
  post(path, json) {
    return this.request('POST', path, { json });
  }
  put(path, json) {
    return this.request('PUT', path, { json });
  }
  patch(path, json) {
    return this.request('PATCH', path, { json });
  }

  /** Signs in; an authenticator code is used when the server asks for one (MFA=on). */
  async login(slug, email, password, totp) {
    let r = await this.post('/v1/auth/login', { organizationSlug: slug, email, password });
    if (r?.mfaRequired) {
      if (!totp) throw new Error(`${email}: the server asks for an authenticator code (MFA=on): pass --totp <code>`);
      r = await this.post('/v1/auth/mfa/verify', { mfaToken: r.mfaToken, code: totp });
    }
    return r;
  }
}

// ---- helpers -------------------------------------------------------------------------------------

const log = (...a) => console.log(...a);
const csvCell = (v) => {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const toCsv = (columns, rows) => [columns.join(','), ...rows.map((r) => columns.map((c) => csvCell(r[c])).join(','))].join('\r\n') + '\r\n';
const roundTo = (n, step) => Math.max(step, Math.round(n / step) * step);
const addYears = (day, n) => `${Number(day.slice(0, 4)) + n}${day.slice(4)}`;

/** The medication list returns at most 200: a larger catalogue is searched name by name. */
async function medicationsNamed(client, names) {
  const all = await client.get('/v1/medications?all=true&limit=200');
  if (all.length < 200) return all;
  const out = [];
  for (const name of names) out.push(...(await client.get(`/v1/medications?all=true&limit=200&q=${encodeURIComponent(name)}`)).filter((m) => m.name.toLowerCase() === name.toLowerCase()));
  return out;
}
const medicationNames = async (client) => new Set((await medicationsNamed(client, DRUGS.map(([name]) => name))).map((m) => m.name.toLowerCase()));

/** The master data import (FR-ADM-016): check, then commit the same file with its warnings accepted. */
async function importFile(client, entity, columns, rows, dryRun) {
  if (!rows.length) return log(`  ${entity}: nothing new`);
  if (dryRun) return log(`  ${entity}: would import ${rows.length}`);
  const fileName = `seed-${entity}.csv`;
  const body = Buffer.from(toCsv(columns, rows), 'utf8');
  const q = `fileName=${encodeURIComponent(fileName)}`;
  const report = await client.request('POST', `/v1/imports/${entity}/check?${q}`, { body });
  if (!report.ready) {
    console.error(JSON.stringify(report.errors.slice(0, 10), null, 2));
    throw new Error(`${entity}: the import check found ${report.errorCount} error(s); nothing was imported`);
  }
  const done = await client.request('POST', `/v1/imports/${entity}?${q}&sha256=${report.sha256}&acceptWarnings=true`, { body });
  log(`  ${entity}: imported ${done.rows}${report.warningCount ? ` (${report.warningCount} warning(s) accepted)` : ''}`);
  return done;
}

// ---- the run -------------------------------------------------------------------------------------

const RESERVED_DOMAIN = /(^|\.)(example|test|invalid|localhost)$|(^|\.)example\.(com|net|org)$/;
const isLocal = (u) => ['localhost', '127.0.0.1', '[::1]'].includes(new URL(u).hostname);
/** A UUID that is the same for the same input: a retried goods receipt is posted only once. */
const stableUuid = (text) => {
  const h = createHash('sha256').update(text).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) return log(HELP);
  const base = (args.url ?? 'http://localhost:3001').replace(/\/+$/, '');
  const dryRun = Boolean(args['dry-run']);
  if (!/^\d+$/.test(args.patients ?? '200')) throw new Error('--patients takes a whole number');
  const patientCount = Math.min(Number(args.patients ?? 200), 5000);
  if (!/^-?\d+$/.test(args.seed ?? '2026')) throw new Error('--seed takes an integer');
  const seed = Number(args.seed ?? 2026);
  const domain = (args['email-domain'] ?? 'klinik-demo.example').toLowerCase();
  if (!RESERVED_DOMAIN.test(domain)) throw new Error(`--email-domain ${domain} is not a reserved domain: the staff invitation e-mails could reach real inboxes. Use e.g. klinik-demo.example`);
  const email = args.email;
  if (!email) throw new Error('--email is required (see --help)');
  if (!args.clinic && !args['new-clinic']) throw new Error('--clinic <slug> or --new-clinic <name> is required (see --help)');
  if (args.clinic && args['new-clinic']) throw new Error('--clinic or --new-clinic, not both');
  if (args['new-clinic'] && dryRun) throw new Error('--dry-run needs an existing clinic (--clinic)');
  if (base.startsWith('http://') && !isLocal(base)) log(`Warning: ${base} is plain HTTP — the passwords cross the network unencrypted. Prefer running on the server itself (see deploy/vps/README.md).`);
  const password = args.password ?? process.env.UCMS_SEED_PASSWORD ?? (await askHidden(`Password for ${email}: `));
  const staffPasswordGiven = args['staff-password'] ?? process.env.UCMS_SEED_STAFF_PASSWORD;
  const staffPassword = staffPasswordGiven ?? `Demo-${randomBytes(9).toString('base64url')}`;
  // One stream per section: what a section draws never shifts another (a re-run finds the same patients).
  const r = rng(seed);
  const rPayers = rng(seed + 1);
  const rPatients = rng(seed + 2);
  const rEnrol = rng(seed + 3);
  const rStock = rng(seed + 4);

  log(`UCMS synthetic master data → ${base}${dryRun ? '  (dry run: no clinic data is changed)' : ''}`);
  const admin = new Client(base);

  // 0. Development servers only: the Terms of Service in force must be drafts (LEGAL_ALLOW_DRAFT=on).
  const docs = await admin.get('/v1/legal/current');
  if (!docs.length || docs.some((d) => !d.isDraft)) throw new Error('This server has final Terms of Service (LEGAL_ALLOW_DRAFT is off): it may hold real clinics. Synthetic data is for development servers only — nothing was changed.');

  // 1. The session (and the clinic, when asked for a new one).
  let slug = args.clinic;
  if (args['new-clinic']) {
    const tos = docs.find((d) => d.kind === 'tos');
    const dpa = docs.find((d) => d.kind === 'dpa');
    if (!tos || !dpa) throw new Error('The server has no current Terms of Service / DPA');
    const res = await admin.post('/v1/signup', { email, password, displayName: 'Admin Klinik Demo', clinicName: args['new-clinic'], countryCode: 'ID', timezone: 'Asia/Jakarta', locale: 'en', tosDocumentId: tos.id, dpaDocumentId: dpa.id, acceptTerms: true });
    if (res.status !== 'provisioned' || !res.signedIn) throw new Error(`Sign-up did not create the clinic at once (status ${res.status}): the server needs SIGNUP_EMAIL_VERIFICATION=off, or the sign-up is held for review at /platform/signups`);
    slug = res.organizationSlug;
    log(`Clinic created: ${args['new-clinic']} (sign-in code: ${slug})`);
  } else {
    const res = await admin.login(slug, email, password, args.totp);
    if (res.mustChangePassword) throw new Error(`${email} must change the temporary password first: sign in once in the web app, then run this again`);
  }
  const me = await admin.get('/v1/auth/me');
  if (me.mfaEnrollmentRequired) throw new Error(`${email} must enrol an authenticator first (MFA=on): do it in the web app, then run this again with --totp`);
  log(`Signed in as ${me.user?.displayName ?? me.displayName ?? email} at "${slug}"`);

  const loc = await admin.get('/v1/config/localization');
  if (loc.currency !== 'IDR' && !args['any-currency']) throw new Error(`The clinic's currency is ${loc.currency}; the synthetic prices are rupiah. Use a clinic in IDR (or pass --any-currency to load the same numbers anyway).`);
  const decimals = loc.currencyDecimals ?? 0;
  const money = (idr) => (decimals ? Number(idr).toFixed(decimals) : String(Math.round(idr)));

  // 2. A new clinic: profile and setup wizard, so it can be used at once.
  if (args['new-clinic']) {
    await admin.patch('/v1/organization', { legalName: `${args['new-clinic']} (demo)`, address: { line1: 'Jl. Contoh Raya No. 1', city: 'Bandung', region: 'Jawa Barat', postalCode: '40111', countryCode: 'ID' }, phone: '+62 000 0000 0100', email: `info@${domain}` });
    for (const step of ['account', 'profile', 'localization', 'regulatory']) {
      try {
        await admin.post(`/v1/onboarding/steps/${step}/complete`, {});
      } catch (e) {
        log(`  setup wizard step ${step}: ${e.message}`);
      }
    }
    log('  clinic profile filled in, setup wizard completed');
  }

  const today = (await admin.get('/v1/schedules')).today;
  const sites = await admin.get('/v1/sites');
  const site = sites.find((s) => s.isDefault) ?? sites[0];

  // 3. Staff accounts.
  log('Staff');
  const roles = new Map((await admin.get('/v1/roles')).map((x) => [x.key, x.id]));
  const users = await admin.get('/v1/users');
  const byEmail = new Map(users.map((u) => [u.email.toLowerCase(), u]));
  const staff = STAFF.map((s) => ({ ...s, email: `${s.local}@${domain}` }));
  for (const s of staff) if (!roles.has(s.role)) throw new Error(`The clinic has no role "${s.role}"`);
  const toCreate = staff.filter((s) => !byEmail.has(s.email));
  for (const s of staff) if (byEmail.has(s.email)) s.userId = byEmail.get(s.email).id;
  const stuck = staff.filter((s) => byEmail.get(s.email)?.mustChangePassword);
  if (stuck.length) log(`  note: ${stuck.map((s) => s.email).join(', ')} still have a temporary password (an earlier run stopped): reset it under Settings → Users`);

  const created = [];
  if (toCreate.length && !dryRun) {
    // Check the staff password BEFORE any account exists (the clinic's password policy), and show a
    // generated one now: an account whose password nobody knows cannot be fixed by a re-run.
    const policy = await admin.get('/v1/signup/config').catch(() => ({ minPasswordLength: 12 }));
    if (staffPassword.length < (policy.minPasswordLength ?? 12)) throw new Error(`The staff password is shorter than ${policy.minPasswordLength} characters`);
    const inside = staff.find((s) => staffPassword.toLowerCase().includes(s.local.split('.')[0]) || staffPassword.toLowerCase().includes(s.local));
    if (inside) throw new Error(`The staff password contains a staff e-mail name (${inside.local}): the password policy refuses that`);
    if (!staffPasswordGiven) log(`  >>> password of the new staff accounts: ${staffPassword}   (write it down now)`);
  }
  for (const s of toCreate) {
    if (dryRun) {
      created.push(s);
      continue;
    }
    // Create, then at once sign in as the new user and replace the temporary password.
    const res = await admin.post('/v1/users', { email: s.email, displayName: s.name, assignments: [{ roleId: roles.get(s.role), siteId: null }] });
    s.userId = res.user.id;
    created.push(s);
    const c = new Client(base);
    try {
      await c.login(slug, s.email, res.temporaryPassword);
      await c.post('/v1/auth/password/change', { currentPassword: res.temporaryPassword, newPassword: staffPassword });
    } catch (e) {
      throw new Error(`${s.email} was created but its password could not be set (${e.message}). Its temporary password is: ${res.temporaryPassword}`);
    }
    // A new doctor gets the everyday ICD-10 diagnoses as favourites (a convenience: never stops the run).
    if (s.role === 'doctor' && s.profession !== 'midwife') {
      let n = 0;
      for (const code of FAVOURITE_DIAGNOSES) {
        try {
          const hits = await c.get(`/v1/codes?kind=diagnosis&q=${encodeURIComponent(code)}&limit=5`);
          const list = Array.isArray(hits) ? hits : (hits?.items ?? []);
          const hit = list.find((h) => h.code === code) ?? list.find((h) => h.code?.replace('.', '') === code.replace('.', ''));
          if (hit) {
            await c.put(`/v1/codes/favourites/${hit.id}`, {});
            n++;
          }
        } catch {
          /* ignore */
        }
      }
      s.favourites = n;
    }
    await c.post('/v1/auth/logout', {}).catch(() => {});
  }
  log(`  ${dryRun ? 'would create' : 'created'} ${created.length}, already there ${staff.length - toCreate.length}`);
  const favs = created.filter((s) => s.favourites !== undefined);
  if (favs.length) log(`  ICD-10 favourites: ${favs.map((s) => `${s.name} (${s.favourites})`).join(', ')}`);

  // 4. Practitioner registry.
  log('Practitioners');
  const registered = new Map((await admin.get('/v1/practitioners')).map((p) => [p.userId, p]));
  let pCount = 0;
  for (const [i, s] of staff.entries()) {
    const lic = licenceFor(r, s.profession, i); // drawn for everyone: keeps the sequence stable
    if (!s.profession || (!s.userId && !dryRun) || (s.userId && registered.get(s.userId)?.profession)) continue;
    if (!dryRun) await admin.put(`/v1/practitioners/${s.userId}`, { profession: s.profession, ...lic });
    pCount++;
  }
  log(`  ${dryRun ? 'would register' : 'registered'} ${pCount}`);

  // 5. Weekly schedules: each weekday on its own, so a run that stopped half-way completes later.
  log('Schedules');
  const sched = await admin.get(`/v1/schedules?siteId=${site.id}`);
  const has = new Set((sched.sessions ?? []).map((x) => `${x.practitionerUserId}|${x.weekday}|${String(x.startTime).slice(0, 5)}`));
  let sCount = 0;
  for (const s of staff) {
    if (!s.schedule || (!s.userId && !dryRun)) continue;
    for (const weekday of s.schedule.days) {
      if (s.userId && has.has(`${s.userId}|${weekday}|${s.schedule.start}`)) continue;
      if (!dryRun) {
        try {
          await admin.post('/v1/schedules/sessions', { practitionerUserId: s.userId, siteId: site.id, weekday, startTime: s.schedule.start, endTime: s.schedule.end, slotMinutes: s.schedule.slot, capacity: s.schedule.capacity, validFrom: today, note: 'Synthetic demo schedule' });
        } catch (e) {
          if (e.body?.code === 'SESSION_OVERLAP') log(`  ${s.name}, weekday ${weekday}: overlaps an existing session, skipped`);
          // An account made by an earlier version (e.g. the midwife with the nurse role) cannot sign encounters.
          else if (e.body?.code === 'PRACTITIONER_INVALID') {
            log(`  ${s.name}: cannot sign encounters with the current role, no schedule (give the role Doctor under Settings → Users)`);
            break;
          } else throw e;
          continue;
        }
      }
      sCount++;
    }
  }
  log(`  ${dryRun ? 'would add' : 'added'} ${sCount} weekly session(s)`);

  // 6. Service catalogue with self-pay prices.
  log('Services and prices');
  const services = await admin.get('/v1/billing/services?all=true');
  const serviceCodes = new Set(services.map((x) => x.code.toLowerCase()));
  const newServices = SERVICES.filter(([code]) => !serviceCodes.has(code.toLowerCase())).map(([code, name, category, unit, price, every]) => ({ code, name, category, unit, add_to_every_encounter: every ? 'yes' : 'no', price: money(price) }));
  await importFile(admin, 'services', ['code', 'name', 'category', 'unit', 'add_to_every_encounter', 'price'], newServices, dryRun);

  // 7. Payers, their contracts, and their price lists.
  log('Payers');
  const sameCode = (a, b) => a.toLowerCase() === b.toLowerCase();
  const payerCodes = new Set((await admin.get('/v1/billing/payers?all=true')).payers.map((x) => x.code.toLowerCase()));
  const newPayers = PAYERS.filter((p) => !payerCodes.has(p.code.toLowerCase())).map((p) => ({ code: p.code, name: p.name, kind: p.kind, price_list: p.priceList, contact_name: p.contact, phone: `+62 000 21 ${rPayers.int(1000, 9999)}`, email: `klaim@${p.code.toLowerCase()}.example`, address: 'Alamat fiktif untuk data demo', note: 'Synthetic payer for testing — not a real company' }));
  await importFile(admin, 'payers', ['code', 'name', 'kind', 'price_list', 'contact_name', 'phone', 'email', 'address', 'note'], newPayers, dryRun);
  const payersNow = dryRun ? [] : (await admin.get('/v1/billing/payers?all=true')).payers;
  if (!dryRun) {
    let cCount = 0;
    for (const p of PAYERS) {
      const row = payersNow.find((x) => sameCode(x.code, p.code));
      if (!row) continue;
      const detail = await admin.get(`/v1/billing/payers/${row.id}`);
      if ((detail.contracts ?? []).length) continue;
      await admin.post(`/v1/billing/payers/${row.id}/contracts`, { contractNumber: `PKS/${p.code}/${today.slice(0, 4)}`, validFrom: `${today.slice(0, 4)}-01-01`, validTo: `${Number(today.slice(0, 4)) + 1}-12-31`, covered: p.covered, note: 'Synthetic contract' });
      cCount++;
    }
    log(`  contracts added: ${cCount}`);
  }

  // Payer price lists: the synthetic services without a price on that list yet, priced from the
  // clinic's own current self-pay price (an item without one is charged at the self-pay price anyway).
  const lists = [...new Map(PAYERS.filter((p) => p.priceList !== 'self_pay').map((p) => [p.priceList, p.factor]))];
  const ours = new Set(SERVICES.map(([code]) => code.toLowerCase()));
  const newTariffs = [];
  for (const [list, factor] of lists) {
    if (dryRun && newServices.length) {
      for (const [code, , , , price] of SERVICES) newTariffs.push({ service_code: code, price_list: list, price: money(roundTo(price * factor, 100)) });
      continue;
    }
    for (const x of await admin.get(`/v1/billing/services?all=true&priceList=${list}`)) {
      if (!ours.has(x.code.toLowerCase()) || x.priceMinor !== null || x.nextPrice || x.selfPayMinor === null) continue;
      const selfPay = x.selfPayMinor / 10 ** decimals;
      newTariffs.push({ service_code: x.code, price_list: list, price: money(decimals ? Math.round(selfPay * factor * 10 ** decimals) / 10 ** decimals : roundTo(selfPay * factor, 100)) });
    }
  }
  await importFile(admin, 'tariffs', ['service_code', 'price_list', 'price'], newTariffs, dryRun);

  // 8. Drugs and consumables with prices.
  log('Drugs and consumables');
  const medNames = await medicationNames(admin);
  const newDrugs = DRUGS.filter(([name]) => !medNames.has(name.toLowerCase())).map(([name, generic, form, strength, unit, route, type, min, price]) => ({ name, generic_name: generic, form, strength: strength === '-' ? '' : strength, dispense_unit: unit, default_route: route, item_type: type, min_stock: min, price: money(price) }));
  await importFile(admin, 'drugs', ['name', 'generic_name', 'form', 'strength', 'dispense_unit', 'default_route', 'item_type', 'min_stock', 'price'], newDrugs, dryRun);

  // 8b. Laboratory and radiology tests and partner labs: the catalog test orders are made from.
  // There is no import for them; the screens' own routes are used. A server that does not have test orders yet is skipped.
  log('Tests and partner labs');
  try {
    const haveTests = new Set((await admin.get('/v1/diagnostic-tests?all=true')).map((x) => x.code.toLowerCase()));
    const haveLabs = new Set((await admin.get('/v1/partner-labs?all=true')).map((x) => x.name.toLowerCase()));
    const newTests = DIAGNOSTIC_TESTS.filter((x) => !haveTests.has(x.code.toLowerCase()));
    const newLabs = PARTNER_LABS.filter((x) => !haveLabs.has(x.name.toLowerCase()));
    if (!dryRun) {
      for (const x of newTests) await admin.post('/v1/diagnostic-tests', x);
      for (const x of newLabs) await admin.post('/v1/partner-labs', x);
    }
    log(`  tests: ${dryRun ? 'would create' : 'created'} ${newTests.length}, already there ${DIAGNOSTIC_TESTS.length - newTests.length}`);
    log(`  partner labs: ${dryRun ? 'would create' : 'created'} ${newLabs.length}, already there ${PARTNER_LABS.length - newLabs.length}`);
  } catch (e) {
    if (e.status !== 404) throw e;
    log('  skipped: this server has no test orders yet (update it first)');
  }

  // 9. Patients.
  log('Patients');
  // The API has no "list every patient": the import's own duplicate check (same name and date
  // of birth, or same phone) tells which synthetic patients a clinic already has — they are left
  // out, so a re-run adds only the missing ones.
  const patientRules = await admin.get('/v1/patients/rules');
  const generated = applyPatientRules(makePatients(rPatients, patientCount), patientRules);
  const unsupported = (patientRules.requiredFields ?? []).filter((f) => !['given_name', 'family_name', 'date_of_birth', 'sex', 'phone', 'address', 'identifier'].includes(f));
  if (unsupported.length) log(`  note: the clinic also requires ${unsupported.join(', ')}; the import will say if a row lacks it`);
  if (generated[0]?.identity_incomplete === 'yes') log('  note: the clinic requires an identifier; no synthetic ID is invented, so the patients are marked "identity incomplete"');
  // Who is covered by a payer is drawn per generated patient, so it does not depend on the run.
  const enrolPlan = generated.map(() => ({ enrol: rEnrol.chance(0.3), payer: rEnrol.int(0, 999), member: rEnrol.int(10000000, 99999999), plan: rEnrol.pick(['Silver', 'Gold', 'Platinum', null]) }));
  const pColumns = Object.keys(generated[0] ?? {});
  const newPatients = [];
  for (let i = 0; i < generated.length; i += 1000) {
    let chunk = generated.slice(i, i + 1000);
    for (let round = 0; chunk.length && round < 20; round++) {
      const report = await admin.request('POST', '/v1/imports/patients/check?fileName=seed-patients.csv', { body: Buffer.from(toCsv(pColumns, chunk), 'utf8') });
      if (!report.ready) {
        console.error(JSON.stringify(report.errors.slice(0, 10), null, 2));
        throw new Error(`patients: the import check found ${report.errorCount} error(s); nothing was imported`);
      }
      // A row's number is its line in the file: line 1 is the header.
      const dup = new Set(report.warnings.filter((w) => w.code === 'POSSIBLE_DUPLICATE' && w.row).map((w) => w.row - 2));
      if (!dup.size) break;
      chunk = chunk.filter((_, k) => !dup.has(k));
    }
    newPatients.push(...chunk);
  }
  log(`  already there ${generated.length - newPatients.length}`);
  for (let i = 0; i < newPatients.length; i += 1000) await importFile(admin, 'patients', pColumns, newPatients.slice(i, i + 1000), dryRun);
  if (!newPatients.length) log('  patients: nothing new');

  // Some patients are covered by a payer (member number on their card): chosen among all the
  // synthetic patients, so an enrolment a stopped run missed is made on the next one.
  const ourPayers = payersNow.filter((p) => PAYERS.some((x) => sameCode(x.code, p.code)));
  const toEnrol = generated.map((p, k) => ({ p, plan: enrolPlan[k] })).filter((x) => x.plan.enrol);
  if (dryRun) log(`  payer enrolments: up to ${toEnrol.length}`);
  else if (ourPayers.length) {
    let eCount = 0;
    for (const { p, plan } of toEnrol) {
      const hits = await admin.get(`/v1/patients?q=${encodeURIComponent(`${p.given_name} ${p.family_name}`.trim())}&limit=50`);
      const row = hits.find((h) => patientKey({ given_name: h.givenName ?? '', family_name: h.familyName ?? '', date_of_birth: h.dateOfBirth ?? '' }) === patientKey(p));
      if (!row) continue;
      const current = await admin.get(`/v1/patients/${row.id}/payers`);
      if ((Array.isArray(current) ? current : (current?.enrolments ?? current?.items ?? [])).length) continue;
      const payer = ourPayers[plan.payer % ourPayers.length];
      try {
        await admin.post(`/v1/patients/${row.id}/payers`, { payerId: payer.id, memberId: `${payer.code.split('-')[0].toUpperCase()}${plan.member}`, plan: plan.plan, validFrom: `${today.slice(0, 4)}-01-01`, validTo: addYears(`${today.slice(0, 4)}-12-31`, 1) });
        eCount++;
      } catch (e) {
        if (e.status !== 409) throw e;
      }
    }
    log(`  payer enrolments added: ${eCount}`);
  }

  // 10. Opening stock (optional).
  if (args['with-stock']) {
    log('Opening stock');
    // Receiving goods is pharmacy work (pharmacy.stock), not the administrator's: done as the
    // synthetic pharmacist, with the staff password. The receipt's request id is derived from the
    // site, so it is posted once: a re-run (even after the stock was dispensed) adds nothing.
    const pharmacist = staff.find((s) => s.profession === 'pharmacist');
    const pc = new Client(base);
    if (!dryRun) {
      try {
        const res = await pc.login(slug, pharmacist.email, staffPassword);
        if (res.mustChangePassword || res.mfaEnrollmentRequired) throw new Error('the account is not ready (temporary password or authenticator enrolment pending)');
      } catch (e) {
        throw new Error(`Cannot work as the pharmacist ${pharmacist.email} for the opening stock (${e.message}): give the staff password of the earlier run (UCMS_SEED_STAFF_PASSWORD or --staff-password)`);
      }
    }
    const stock = dryRun ? { items: [] } : await pc.get(`/v1/pharmacy/stock?siteId=${site.id}`);
    const byName = new Map(stock.items.map((x) => [x.name.toLowerCase(), x]));
    const lines = [];
    for (const [name, , , , , , , min, price] of DRUGS) {
      const m = byName.get(name.toLowerCase());
      const qty = Math.max(Number(min) * 3, 10);
      const exp = `${Number(today.slice(0, 4)) + rStock.int(1, 3)}-${String(rStock.int(1, 12)).padStart(2, '0')}-28`;
      const batchNo = `DEMO-${rStock.int(100000, 999999)}`;
      if (!dryRun && !m) continue; // not in the catalogue
      lines.push({ medicationId: m?.medicationId, batchNo, expiryDate: exp, quantity: String(qty), totalCostMinor: Math.round(qty * price * 0.7 * 10 ** decimals) });
    }
    let received = 0;
    const earlier = dryRun ? [] : await pc.get(`/v1/pharmacy/receipts?siteId=${site.id}&limit=200`);
    for (let i = 0; i < lines.length && !dryRun; i += 100) {
      const requestId = stableUuid(`ucms-seed-opening-stock|${site.id}|${i / 100}`);
      const prior = earlier.find((x) => x.requestId === requestId);
      if (prior) {
        log(`  receipt ${prior.number} was already received by an earlier run`);
        continue;
      }
      try {
        await pc.post('/v1/pharmacy/receipts', { requestId, siteId: site.id, supplierName: 'PBF Demo Farma (fiktif)', supplierRef: `SJ-DEMO-${i / 100 + 1}`, receivedOn: today, note: 'Synthetic opening stock', lines: lines.slice(i, i + 100) });
        received += Math.min(100, lines.length - i);
      } catch (e) {
        // The same request id with other content (another day, a longer drug list): received before.
        if (e.body?.code !== 'REQUEST_ID_REUSED') throw e;
        log(`  receipt SJ-DEMO-${i / 100 + 1} was already received by an earlier run`);
      }
    }
    if (!dryRun) await pc.post('/v1/auth/logout', {}).catch(() => {});
    log(`  ${dryRun ? 'would receive' : 'received'} ${dryRun ? lines.length : received} item(s)`);
  }

  await admin.post('/v1/auth/logout', {}).catch(() => {});

  log('\nDone.');
  if (created.length && !dryRun) {
    log(`\nNew staff accounts (sign-in code "${slug}"), password: ${staffPasswordGiven ? '(the one you gave)' : staffPassword}`);
    for (const s of created) log(`  ${s.role.padEnd(13)} ${s.email.padEnd(40)} ${s.name}`);
  }
}

main().catch((e) => {
  console.error(`\nStopped: ${e.message}`);
  const detail = e.body?.problems ?? e.body?.params ?? e.body?.report ?? e.body?.errors;
  if (detail) console.error(JSON.stringify(detail, null, 2));
  process.exit(1);
});
