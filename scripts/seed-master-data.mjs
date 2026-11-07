#!/usr/bin/env node
/**
 * Fills one clinic with SYNTHETIC master data — for development and demo servers only.
 *
 *   staff accounts (doctors, nurses, midwife, pharmacy, front desk, cashiers, manager)
 *   practitioner registry (invented licence numbers) and doctors' weekly schedules
 *   service catalogue + self-pay prices, payers + contracts + their price lists
 *   drugs and consumables with prices, patients (some enrolled with a payer)
 *   favourite ICD-10 diagnoses for the new doctors, optionally an opening stock
 *
 * Everything goes through the clinic's own API, signed in as its Clinic Administrator: the
 * same path as the screens and the master data import (FR-ADM-016), so tenant isolation,
 * validation, the database guards and the audit trail all apply. Nothing touches SQL.
 *
 * Re-running is safe: what is already there (same e-mail, code, drug name, patient name +
 * date of birth) is skipped, so a second run only adds what is missing.
 *
 * Node 22+, no dependencies. Usage: see --help.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { DRUGS, FAVOURITE_DIAGNOSES, PAYERS, SERVICES, STAFF, licenceFor, patientKey, patients as makePatients, rng } from './seed-master-data/data.mjs';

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
  --staff-password <pw>    password for the new staff accounts; better: env UCMS_SEED_STAFF_PASSWORD
                           (default: one random password, printed at the end)
  --email-domain <domain>  staff e-mail domain (default klinik-demo.example — reserved, no real inbox)
  --patients <n>           synthetic patients (default 200, max 5000)
  --with-stock             also receive an opening stock of every drug (a goods receipt: stock
                           movements are permanent and cannot be deleted afterwards)
  --seed <n>               random seed (default 2026): the same seed gives the same data
  --dry-run                show what would be created, change nothing
  --help`;

// ---- arguments -------------------------------------------------------------------------------

function parseArgs(argv) {
  const flags = new Set(['with-stock', 'dry-run', 'any-currency', 'help']);
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new Error(`Unexpected argument: ${a}`);
    const [k, inline] = a.slice(2).split(/=(.*)/s, 2);
    if (flags.has(k)) out[k] = true;
    else {
      const v = inline ?? argv[++i];
      if (v === undefined) throw new Error(`--${k} needs a value`);
      out[k] = v;
    }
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

  async login(slug, email, password) {
    const r = await this.post('/v1/auth/login', { organizationSlug: slug, email, password });
    if (r?.mfaRequired || r?.mfaToken) throw new Error(`${email}: the server asks for an authenticator code (MFA=on). Run with an account without MFA, or on a server with MFA=off.`);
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

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) return log(HELP);
  const base = args.url ?? 'http://localhost:3001';
  const dryRun = Boolean(args['dry-run']);
  const patientCount = Math.min(Math.max(Number(args.patients ?? 200) || 0, 0), 5000);
  const domain = (args['email-domain'] ?? 'klinik-demo.example').toLowerCase();
  const seed = Number(args.seed ?? 2026);
  const email = args.email;
  if (!email) throw new Error('--email is required (see --help)');
  if (!args.clinic && !args['new-clinic']) throw new Error('--clinic <slug> or --new-clinic <name> is required (see --help)');
  const password = args.password ?? process.env.UCMS_SEED_PASSWORD ?? (await askHidden(`Password for ${email}: `));
  const staffPassword = args['staff-password'] ?? process.env.UCMS_SEED_STAFF_PASSWORD ?? `Demo-${randomBytes(9).toString('base64url')}`;
  const staffPasswordGenerated = !args['staff-password'] && !process.env.UCMS_SEED_STAFF_PASSWORD;
  // One stream per section: what a section draws never shifts another (a re-run finds the same patients).
  const r = rng(seed);
  const rPayers = rng(seed + 1);
  const rPatients = rng(seed + 2);
  const rEnrol = rng(seed + 3);
  const rStock = rng(seed + 4);

  log(`UCMS synthetic master data → ${base}${dryRun ? '  (dry run: nothing is changed)' : ''}`);
  const admin = new Client(base);
  let slug = args.clinic;

  // 1. The session (and the clinic, when asked for a new one).
  if (args['new-clinic']) {
    if (dryRun) throw new Error('--dry-run needs an existing clinic (--clinic)');
    const docs = await admin.get('/v1/legal/current');
    const tos = docs.find((d) => d.kind === 'tos');
    const dpa = docs.find((d) => d.kind === 'dpa');
    if (!tos || !dpa) throw new Error('The server has no current Terms of Service / DPA (LEGAL_ALLOW_DRAFT=on on a development server)');
    const res = await admin.post('/v1/signup', { email, password, displayName: 'Admin Klinik Demo', clinicName: args['new-clinic'], countryCode: 'ID', timezone: 'Asia/Jakarta', locale: 'en', tosDocumentId: tos.id, dpaDocumentId: dpa.id, acceptTerms: true });
    if (res.status !== 'provisioned' || !res.signedIn) throw new Error(`Sign-up did not create the clinic at once (status ${res.status}): the server needs SIGNUP_EMAIL_VERIFICATION=off, or the sign-up is held for review at /platform/signups`);
    slug = res.organizationSlug;
    log(`Clinic created: ${args['new-clinic']} (sign-in code: ${slug})`);
  } else {
    await admin.login(slug, email, password);
  }
  const me = await admin.get('/v1/auth/me');
  log(`Signed in as ${me.user?.displayName ?? me.displayName ?? email} at "${slug}"`);

  const loc = await admin.get('/v1/config/localization');
  if (loc.currency !== 'IDR' && !args['any-currency']) throw new Error(`The clinic's currency is ${loc.currency}; the synthetic prices are rupiah. Use a clinic in IDR (or pass --any-currency to load the same numbers anyway).`);
  const decimals = loc.currencyDecimals ?? 0;
  const money = (idr) => (decimals ? Number(idr).toFixed(decimals) : String(Math.round(idr)));

  // 2. A new clinic: profile and setup wizard, so it can be used at once.
  if (args['new-clinic']) {
    await admin.patch('/v1/organization', { legalName: `${args['new-clinic']} (demo)`, address: { line1: 'Jl. Contoh Raya No. 1', city: 'Bandung', region: 'Jawa Barat', postalCode: '40111', countryCode: 'ID' }, phone: '+62 22 555 0100', email: `info@${domain}` });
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
  const created = [];
  for (const s of staff) {
    const existing = byEmail.get(s.email);
    if (existing) {
      s.userId = existing.id;
      continue;
    }
    const roleId = roles.get(s.role);
    if (!roleId) throw new Error(`The clinic has no role "${s.role}"`);
    if (dryRun) {
      created.push(s);
      continue;
    }
    const res = await admin.post('/v1/users', { email: s.email, displayName: s.name, assignments: [{ roleId, siteId: null }] });
    s.userId = res.user.id;
    s.temporaryPassword = res.temporaryPassword;
    created.push(s);
  }
  log(`  ${dryRun ? 'would create' : 'created'} ${created.length}, already there ${staff.length - created.length}`);

  // New accounts must change the temporary password: sign in as each one and set the staff password.
  // A new doctor also gets the everyday ICD-10 diagnoses as favourites.
  for (const s of dryRun ? [] : created) {
    const c = new Client(base);
    await c.login(slug, s.email, s.temporaryPassword);
    await c.post('/v1/auth/password/change', { currentPassword: s.temporaryPassword, newPassword: staffPassword });
    if (s.role === 'doctor') {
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
          /* a favourite is a convenience: never stop the run for it */
        }
      }
      s.favourites = n;
    }
    await c.post('/v1/auth/logout', {}).catch(() => {});
  }
  if (!dryRun && created.length) log(`  passwords set; ICD-10 favourites for ${created.filter((s) => s.role === 'doctor').map((s) => `${s.name} (${s.favourites})`).join(', ') || 'no new doctor'}`);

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

  // 5. Doctors' weekly schedules.
  log('Schedules');
  const sched = await admin.get(`/v1/schedules?siteId=${site.id}`);
  const withSessions = new Set((sched.sessions ?? []).map((x) => x.practitionerUserId));
  let sCount = 0;
  for (const s of staff) {
    if (!s.schedule || (!s.userId && !dryRun) || (s.userId && withSessions.has(s.userId))) continue;
    for (const weekday of s.schedule.days) {
      if (!dryRun) await admin.post('/v1/schedules/sessions', { practitionerUserId: s.userId, siteId: site.id, weekday, startTime: s.schedule.start, endTime: s.schedule.end, slotMinutes: s.schedule.slot, capacity: s.schedule.capacity, validFrom: today, note: 'Synthetic demo schedule' });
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
  const payerList = await admin.get('/v1/billing/payers?all=true');
  const payerCodes = new Set((payerList.payers ?? payerList).map((x) => x.code.toLowerCase()));
  const newPayers = PAYERS.filter((p) => !payerCodes.has(p.code.toLowerCase())).map((p) => ({ code: p.code, name: p.name, kind: p.kind, price_list: p.priceList, contact_name: p.contact, phone: `+62 21 ${rPayers.int(500, 599)} ${rPayers.int(1000, 9999)}`, email: `klaim@${p.code.toLowerCase()}.example`, address: 'Alamat fiktif untuk data demo', note: 'Synthetic payer for testing — not a real company' }));
  await importFile(admin, 'payers', ['code', 'name', 'kind', 'price_list', 'contact_name', 'phone', 'email', 'address', 'note'], newPayers, dryRun);
  if (!dryRun) {
    const payers = (await admin.get('/v1/billing/payers?all=true')).payers;
    let cCount = 0;
    for (const p of PAYERS) {
      const row = payers.find((x) => x.code === p.code);
      if (!row) continue;
      const detail = await admin.get(`/v1/billing/payers/${row.id}`);
      if ((detail.contracts ?? []).length) continue;
      await admin.post(`/v1/billing/payers/${row.id}/contracts`, { contractNumber: `PKS/${p.code}/${today.slice(0, 4)}`, validFrom: `${today.slice(0, 4)}-01-01`, validTo: `${Number(today.slice(0, 4)) + 1}-12-31`, covered: p.covered, note: 'Synthetic contract' });
      cCount++;
    }
    log(`  contracts added: ${cCount}`);
  }

  // Payer price lists: every synthetic service without its own price on that list yet, priced
  // from its self-pay price (an item without one is charged at the self-pay price anyway).
  const lists = [...new Map(PAYERS.filter((p) => p.priceList !== 'self_pay').map((p) => [p.priceList, p.factor]))];
  const newTariffs = [];
  for (const [list, factor] of lists) {
    const onList = dryRun && newServices.length ? [] : await admin.get(`/v1/billing/services?all=true&priceList=${list}`);
    const hasPrice = new Set(onList.filter((x) => x.priceMinor !== null || x.nextPrice).map((x) => x.code.toLowerCase()));
    for (const [code, , , , price] of SERVICES) if (!hasPrice.has(code.toLowerCase())) newTariffs.push({ service_code: code, price_list: list, price: money(roundTo(price * factor, 100)) });
  }
  await importFile(admin, 'tariffs', ['service_code', 'price_list', 'price'], newTariffs, dryRun);

  // 8. Drugs and consumables with prices.
  log('Drugs and consumables');
  const medNames = await medicationNames(admin);
  const newDrugs = DRUGS.filter(([name]) => !medNames.has(name.toLowerCase())).map(([name, generic, form, strength, unit, route, type, min, price]) => ({ name, generic_name: generic, form, strength: strength === '-' ? '' : strength, dispense_unit: unit, default_route: route, item_type: type, min_stock: min, price: money(price) }));
  await importFile(admin, 'drugs', ['name', 'generic_name', 'form', 'strength', 'dispense_unit', 'default_route', 'item_type', 'min_stock', 'price'], newDrugs, dryRun);

  // 9. Patients.
  log('Patients');
  // The API has no "list every patient": the import's own duplicate check (same name and date
  // of birth, or same phone) tells which synthetic patients a clinic already has — they are left
  // out, so a re-run adds only the missing ones.
  const generated = makePatients(rPatients, patientCount, today);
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

  // Some new patients are covered by a payer (member number on their card).
  if (!dryRun && newPatients.length) {
    const payers = (await admin.get('/v1/billing/payers?all=true')).payers.filter((p) => PAYERS.some((x) => x.code === p.code));
    let eCount = 0;
    for (const p of newPatients) {
      if (!payers.length || !rEnrol.chance(0.3)) continue;
      const hits = await admin.get(`/v1/patients?q=${encodeURIComponent(`${p.given_name} ${p.family_name}`.trim())}&limit=50`);
      const row = hits.find((h) => patientKey({ given_name: h.givenName ?? '', family_name: h.familyName ?? '', date_of_birth: h.dateOfBirth ?? '' }) === patientKey(p));
      if (!row) continue;
      const payer = rEnrol.pick(payers);
      try {
        await admin.post(`/v1/patients/${row.id}/payers`, { payerId: payer.id, memberId: `${payer.code.split('-')[0]}${rEnrol.int(10000000, 99999999)}`, plan: rEnrol.pick(['Silver', 'Gold', 'Platinum', null]), validFrom: `${today.slice(0, 4)}-01-01`, validTo: addYears(`${today.slice(0, 4)}-12-31`, 1) });
        eCount++;
      } catch (e) {
        if (e.status !== 409) throw e;
      }
    }
    log(`  payer enrolments: ${eCount}`);
  }

  // 10. Opening stock (optional).
  if (args['with-stock']) {
    log('Opening stock');
    // Receiving goods is pharmacy work (pharmacy.stock), not the administrator's: done as the
    // synthetic pharmacist, with the staff password.
    const pharmacist = staff.find((s) => s.profession === 'pharmacist');
    const pc = new Client(base);
    if (!dryRun) {
      try {
        await pc.login(slug, pharmacist.email, staffPassword);
      } catch (e) {
        if (e.status === 401 || e.status === 403) throw new Error(`Cannot sign in as the pharmacist ${pharmacist.email} for the opening stock: give the staff password of the earlier run (UCMS_SEED_STAFF_PASSWORD or --staff-password)`);
        throw e;
      }
    }
    const stock = dryRun ? { items: [] } : await pc.get(`/v1/pharmacy/stock?siteId=${site.id}`);
    const byName = new Map(stock.items.map((x) => [x.name.toLowerCase(), x]));
    const lines = [];
    for (const [name, , , , , , , min, price] of DRUGS) {
      const m = byName.get(name.toLowerCase());
      if (!dryRun && (!m || Number(m.batches) > 0)) continue; // not in the catalogue, or already received once
      const qty = Math.max(Number(min) * 3, 10);
      const exp = `${Number(today.slice(0, 4)) + rStock.int(1, 3)}-${String(rStock.int(1, 12)).padStart(2, '0')}-28`;
      lines.push({ medicationId: m?.medicationId, batchNo: `DEMO-${rStock.int(100000, 999999)}`, expiryDate: exp, quantity: String(qty), totalCostMinor: Math.round(qty * price * 0.7 * 10 ** decimals) });
    }
    for (let i = 0; i < lines.length && !dryRun; i += 100) {
      await pc.post('/v1/pharmacy/receipts', { requestId: randomUUID(), siteId: site.id, supplierName: 'PBF Demo Farma (fiktif)', supplierRef: `SJ-DEMO-${i / 100 + 1}`, receivedOn: today, note: 'Synthetic opening stock', lines: lines.slice(i, i + 100) });
    }
    if (!dryRun) await pc.post('/v1/auth/logout', {}).catch(() => {});
    log(`  ${dryRun ? 'would receive' : 'received'} ${lines.length} item(s)`);
  }

  await admin.post('/v1/auth/logout', {}).catch(() => {});

  log('\nDone.');
  if (created.length && !dryRun) {
    log(`\nNew staff accounts (sign-in code "${slug}"), password: ${staffPasswordGenerated ? staffPassword : '(the one you gave)'}`);
    for (const s of created) log(`  ${s.role.padEnd(13)} ${s.email.padEnd(40)} ${s.name}`);
  }
}

main().catch((e) => {
  console.error(`\nStopped: ${e.message}`);
  const detail = e.body?.problems ?? e.body?.params ?? e.body?.report ?? e.body?.errors;
  if (detail) console.error(JSON.stringify(detail, null, 2));
  process.exit(1);
});
