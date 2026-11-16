import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { InjectOptions, LightMyRequestResponse } from 'fastify';
import { totpNow } from '../../src/auth/totp.js';
import { createApp, type RegisteredRoute } from '../../src/create-app.js';
import { MailDispatcher } from '../../src/mail/mail-dispatcher.service.js';
import type { LogTransport, OutgoingMail } from '../../src/mail/mail-transport.js';
import { CSRF_HEADER, CSRF_HEADER_VALUE, PLATFORM_KEY_HEADER } from '../../src/tenant/tenant-scope.guard.js';

export const COOKIE = 'ucms_session';
export const PLATFORM_COOKIE = 'ucms_platform';
/** Credentials of the run's bootstrap platform admin (the key can create only the first admin). */
export const STAFF_BOOTSTRAP_FILE = join(tmpdir(), 'ucms-test-platform-admin.json');

export interface StaffUser {
  id: string;
  email: string;
  password: string;
  totpSecret: string;
  role: 'admin' | 'reviewer';
  /** Raw platform session cookie value (MFA verified). */
  cookie: string;
}

export interface TestUser {
  userId: string;
  email: string;
  password: string;
  roleKey: string;
  totpSecret?: string;
  /** Raw session cookie value after login. */
  cookie: string;
}

export interface Tenant {
  id: string;
  slug: string;
  name: string;
  siteId: string;
  /** A marker string that appears in records of this tenant — used to detect leaks. */
  marker: string;
  admin: TestUser;
  /** Low-privilege user (registration role) for cross-role tests. */
  staff: TestUser;
  /** A practitioner (doctor role, registered licence) — the caller for clinical routes. */
  doctor: TestUser;
  /** Cashier role — the caller for payment and closing routes. */
  cashier: TestUser;
  /** Pharmacy role — the caller for dispensing and stock routes. */
  pharmacist: TestUser;
  roleIds: Record<string, string>;
  /** Clinical records seeded for this tenant (Phase 2 MVP slice); names carry the marker. */
  clinical: ClinicalSeed;
  /** Billing records seeded for this tenant (cashier MVP slice). */
  billing: BillingSeed;
  /** Schedule and appointment records seeded for this tenant. */
  appointments: AppointmentSeed;
  /** Stock and dispensing records seeded for this tenant. */
  pharmacy: PharmacySeed;
  /** Payer, enrolment, split invoice and claim seeded for this tenant. */
  payers: PayerSeed;
  /** Consent form and a patient's consent seeded for this tenant (0013). */
  consents: ConsentSeed;
  /** Diagnostic catalog, partner lab, orders and a report seeded for this tenant (0017). */
  orders: OrdersSeed;
}

export interface OrdersSeed {
  /** A haemoglobin test (LOINC 718-7) with one measure (12–16 g/dL), and a partner lab. */
  testId: string;
  analyteId: string;
  labId: string;
  /** An order of the signed visit, still open (ordered). */
  orderId: string;
  /** An order of the signed visit with a result and a PDF report; not yet marked as read. */
  resultedOrderId: string;
  attachmentId: string;
}

export interface PayerSeed {
  /** An insurer with its own price list ('insurer_test') covering consultations and medication. */
  payerId: string;
  contractId: string;
  /** The consultation's price on the insurer's list (12 000). */
  tariffId: string;
  /** An administrative service (self-pay only, 3 000) — never covered. */
  adminServiceId: string;
  /** A patient enrolled with the insurer (member MBR-<marker>), and the enrolment. */
  patientId: string;
  enrolmentId: string;
  /** The insured patient's signed visit, its finalized split invoice and the claim it made. */
  encounterId: string;
  invoiceId: string;
  claimId: string;
  /** The insurer paid 2 000 of the claim; the claim was submitted. */
  payerPaymentId: string;
  /** A draft invoice of the insured patient with the consultation on the insurer. */
  draftInvoiceId: string;
  draftLineId: string;
}

export interface PharmacySeed {
  /** The clinical seed's catalog medication, priced and stocked. */
  medicationId: string;
  tariffId: string;
  /** Goods receipt of one batch (100 units, far expiry). */
  receiptId: string;
  batchId: string;
  /** A visit (signed) with a finalized prescription of the medication (15 units). */
  encounterId: string;
  prescriptionId: string;
  prescriptionItemId: string;
  /** 5 units dispensed from the batch; the prescription stays partly dispensed. */
  dispenseId: string;
  /** An adjustment of −1 (damaged) on the batch. */
  adjustmentId: string;
}

export interface AppointmentSeed {
  /** Weekly sessions of the doctor, every day 07:00–21:00, 15-minute slots. */
  sessionIds: string[];
  /** A booked appointment of the clinical patient, in the future. */
  appointmentId: string;
  appointmentStartsAt: string;
  /** A day of leave of the doctor, three weeks ahead. */
  blockId: string;
}

export interface ConsentSeed {
  /** The data-processing consent form (v1, with the tenant's marker) and the clinical patient's grant. */
  formId: string;
  consentId: string;
}

export interface BillingSeed {
  /** Consultation service added to every encounter, priced. */
  serviceId: string;
  tariffId: string;
  /** Finalized invoice of the signed encounter, partly paid. */
  invoiceId: string;
  invoiceNumber: string;
  paymentId: string;
  receiptNumber: string;
  /** Draft invoice (manual, for the patient) with one line. */
  draftInvoiceId: string;
  lineId: string;
  closingId: string;
}

export interface ClinicalSeed {
  patientId: string;
  allergyId: string;
  historyId: string;
  medicationId: string;
  diagnosisSystemId: string;
  diagnosisCodeId: string;
  procedureSystemId: string;
  ticketId: string;
  /** Open encounter (in progress) with vitals, a coded diagnosis, a procedure and a draft prescription. */
  encounterId: string;
  panelId: string;
  diagnosisId: string;
  procedureId: string;
  prescriptionId: string;
  /** A signed encounter (finalized), for summary / addendum / correction routes. */
  signedEncounterId: string;
}

export interface Harness {
  app: NestFastifyApplication;
  routes: RegisteredRoute[];
  tenantA: Tenant;
  tenantB: Tenant;
  /** Request as a signed-in user (cookie + CSRF header). `null` = anonymous. */
  as(user: TestUser | null, opts: InjectOptions): Promise<LightMyRequestResponse>;
  asPlatform(opts: InjectOptions): Promise<LightMyRequestResponse>;
  login(tenant: Pick<Tenant, 'slug'> & Partial<Tenant>, user: Pick<TestUser, 'email' | 'password' | 'totpSecret'>): Promise<string>;
  /** Platform staff: the run's bootstrap admin and a reviewer created for this spec file. */
  staffAdmin: StaffUser;
  staffReviewer: StaffUser;
  /** Request as a platform staff member (platform cookie + CSRF header). */
  asStaff(staff: StaffUser | null, opts: InjectOptions): Promise<LightMyRequestResponse>;
  /** Full staff sign-in (password + TOTP) → platform cookie. */
  staffLogin(staff: Pick<StaffUser, 'email' | 'password' | 'totpSecret'>): Promise<string>;
  /** Creates a staff member as `by` and takes them through password change + MFA enrolment. */
  createStaff(by: StaffUser | 'key', input: { email: string; role: 'admin' | 'reviewer'; displayName?: string }): Promise<StaffUser>;
  /** Runs one mail delivery pass and returns every e-mail sent so far (log transport). */
  deliverMail(): Promise<OutgoingMail[]>;
  /** Accepts every pending ToS/DPA version for the user's organization. */
  acceptLegal(user: TestUser): Promise<void>;
  /** Full self sign-up (form → e-mail → verify) — returns the verify response + admin cookie. */
  signUp(input: SignUpInput): Promise<{ status: number; body: Record<string, unknown>; cookie?: string; mail: OutgoingMail }>;
  close(): Promise<void>;
}

export interface SignUpInput {
  email: string;
  password: string;
  clinicName: string;
  displayName?: string;
  countryCode?: string;
  timezone?: string;
  ip?: string;
  fingerprint?: string;
}

/** Pulls the one-time token out of a verification e-mail. */
export function tokenFromMail(mail: OutgoingMail): string {
  const m = /token=([A-Za-z0-9_%-]+)/.exec(mail.text);
  if (!m) throw new Error(`no token in mail: ${mail.subject}`);
  return decodeURIComponent(m[1]!);
}

let shared: Harness | undefined;

export function cookieOf(res: LightMyRequestResponse, name = COOKIE): string | undefined {
  const c = res.cookies.find((x) => x.name === name);
  return c && c.value ? c.value : undefined;
}

/** One app + two fully provisioned tenants (admin with MFA, one staff user), shared per spec file. */
export async function getHarness(): Promise<Harness> {
  if (shared) return shared;
  const { app, routes } = await createApp();

  const asPlatform = (opts: InjectOptions) =>
    app.inject({ ...opts, headers: { ...(opts.headers ?? {}), [PLATFORM_KEY_HEADER]: process.env.PLATFORM_API_KEY! } });

  const as = (user: TestUser | null, opts: InjectOptions) =>
    app.inject({
      ...opts,
      headers: { ...(opts.headers ?? {}), [CSRF_HEADER]: CSRF_HEADER_VALUE },
      cookies: { ...(opts.cookies ?? {}), ...(user ? { [COOKIE]: user.cookie } : {}) },
    });

  const login: Harness['login'] = async (tenant, user) => {
    const res = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { organizationSlug: tenant.slug, email: user.email, password: user.password } });
    if (res.statusCode !== 200) throw new Error(`login ${user.email} failed: ${res.statusCode} ${res.body}`);
    const body = res.json() as { mfaRequired: boolean; mfaToken?: string };
    if (!body.mfaRequired) return cookieOf(res)!;
    if (!user.totpSecret) throw new Error(`login ${user.email}: MFA required but no secret known`);
    const r2 = await app.inject({ method: 'POST', url: '/v1/auth/mfa/verify', payload: { mfaToken: body.mfaToken, code: totpNow(user.totpSecret) } });
    if (r2.statusCode !== 200) throw new Error(`mfa verify ${user.email} failed: ${r2.statusCode} ${r2.body}`);
    return cookieOf(r2)!;
  };

  const asStaff = (staff: StaffUser | null, opts: InjectOptions) =>
    app.inject({
      ...opts,
      headers: { ...(opts.headers ?? {}), [CSRF_HEADER]: CSRF_HEADER_VALUE },
      cookies: { ...(opts.cookies ?? {}), ...(staff ? { [PLATFORM_COOKIE]: staff.cookie } : {}) },
    });

  const staffLogin: Harness['staffLogin'] = async (staff) => {
    const r = await app.inject({ method: 'POST', url: '/v1/platform/auth/login', payload: { email: staff.email, password: staff.password } });
    if (r.statusCode !== 200) throw new Error(`staff login ${staff.email} failed: ${r.statusCode} ${r.body}`);
    const body = r.json() as { mfaRequired: boolean; mfaToken?: string };
    if (!body.mfaRequired) return cookieOf(r, PLATFORM_COOKIE)!;
    const v = await app.inject({ method: 'POST', url: '/v1/platform/auth/mfa/verify', payload: { mfaToken: body.mfaToken, code: totpNow(staff.totpSecret) } });
    if (v.statusCode !== 200) throw new Error(`staff mfa ${staff.email} failed: ${v.statusCode} ${v.body}`);
    return cookieOf(v, PLATFORM_COOKIE)!;
  };

  const createStaff: Harness['createStaff'] = async (by, input) => {
    const res =
      by === 'key'
        ? await asPlatform({ method: 'POST', url: '/v1/platform/staff', payload: { email: input.email, displayName: input.displayName ?? input.email, role: input.role } })
        : await asStaff(by, { method: 'POST', url: '/v1/platform/staff', payload: { email: input.email, displayName: input.displayName ?? input.email, role: input.role } });
    if (res.statusCode !== 201) throw new Error(`create staff ${input.email} failed: ${res.statusCode} ${res.body}`);
    const body = res.json() as { user: { id: string }; temporaryPassword: string };
    const staff: StaffUser = { id: body.user.id, email: input.email, password: body.temporaryPassword, totpSecret: '', role: input.role, cookie: '' };
    const login = await app.inject({ method: 'POST', url: '/v1/platform/auth/login', payload: { email: staff.email, password: staff.password } });
    staff.cookie = cookieOf(login, PLATFORM_COOKIE)!;
    const newPw = `Platform-${input.role}-${Math.random().toString(36).slice(2)}-passphrase`;
    let r = await asStaff(staff, { method: 'POST', url: '/v1/platform/auth/password/change', payload: { currentPassword: staff.password, newPassword: newPw } });
    if (r.statusCode !== 204) throw new Error(`staff password change failed: ${r.statusCode} ${r.body}`);
    staff.password = newPw;
    r = await asStaff(staff, { method: 'POST', url: '/v1/platform/auth/mfa/enroll' });
    if (r.statusCode !== 200) throw new Error(`staff mfa enroll failed: ${r.statusCode} ${r.body}`);
    staff.totpSecret = (r.json() as { secret: string }).secret;
    r = await asStaff(staff, { method: 'POST', url: '/v1/platform/auth/mfa/enroll/confirm', payload: { code: totpNow(staff.totpSecret) } });
    if (r.statusCode !== 204) throw new Error(`staff mfa confirm failed: ${r.statusCode} ${r.body}`);
    return staff;
  };

  // The key can only bootstrap the very first admin; later spec files sign that admin in.
  let staffAdmin: StaffUser;
  if (existsSync(STAFF_BOOTSTRAP_FILE)) {
    staffAdmin = JSON.parse(readFileSync(STAFF_BOOTSTRAP_FILE, 'utf8')) as StaffUser;
    staffAdmin.cookie = await staffLogin(staffAdmin);
  } else {
    staffAdmin = await createStaff('key', { email: 'root-admin@platform.test', role: 'admin', displayName: 'Root Admin' });
    writeFileSync(STAFF_BOOTSTRAP_FILE, JSON.stringify({ ...staffAdmin, cookie: '' }));
  }

  const dispatcher = app.get(MailDispatcher);
  const deliverMail = async () => {
    await dispatcher.runOnce();
    return (dispatcher.transport as LogTransport).sent;
  };

  const acceptLegal = async (user: TestUser) => {
    const st = await as(user, { method: 'GET', url: '/v1/legal/status' });
    if (st.statusCode !== 200) throw new Error(`legal status failed: ${st.statusCode} ${st.body}`);
    const pending = (st.json() as { pending: { id: string }[] }).pending;
    if (!pending.length) return;
    const r = await as(user, { method: 'POST', url: '/v1/legal/accept', payload: { documentIds: pending.map((d) => d.id), locale: 'en' } });
    if (r.statusCode !== 200) throw new Error(`legal accept failed: ${r.statusCode} ${r.body}`);
  };

  const signUp: Harness['signUp'] = async (input) => {
    const legal = (await app.inject({ method: 'GET', url: '/v1/legal/current' })).json() as { id: string; kind: string }[];
    const headers = input.ip ? { 'x-forwarded-for': input.ip } : {};
    const before = (await deliverMail()).length;
    const r = await app.inject({
      method: 'POST',
      url: '/v1/signup',
      headers,
      payload: {
        email: input.email,
        password: input.password,
        displayName: input.displayName ?? 'Owner',
        clinicName: input.clinicName,
        countryCode: input.countryCode ?? 'ID',
        timezone: input.timezone ?? 'Asia/Jakarta',
        locale: 'en',
        tosDocumentId: legal.find((d) => d.kind === 'tos')!.id,
        dpaDocumentId: legal.find((d) => d.kind === 'dpa')!.id,
        acceptTerms: true,
        ...(input.fingerprint ? { fingerprint: input.fingerprint } : {}),
      },
    });
    if (r.statusCode !== 202) throw new Error(`signup failed: ${r.statusCode} ${r.body}`);
    const sent = await deliverMail();
    const mail = sent.slice(before).reverse().find((m) => m.to === input.email && /token=/.test(m.text));
    if (!mail) throw new Error(`no verification e-mail for ${input.email}`);
    const v = await app.inject({ method: 'POST', url: '/v1/signup/verify', headers, payload: { token: tokenFromMail(mail), password: input.password } });
    return { status: v.statusCode, body: v.json() as Record<string, unknown>, cookie: cookieOf(v), mail };
  };

  const suffix = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;

  /** Tenant A: platform-assisted (temporary password → forced change → MFA → ToS/DPA). */
  const provision = async (letter: 'a' | 'b'): Promise<Tenant> => {
    const marker = `ZZ${letter.toUpperCase()}${suffix}`;
    const slug = `clinic-${letter}-${suffix}`;
    const adminEmail = `admin-${letter}-${suffix}@example.test`;
    const res = await asPlatform({
      method: 'POST',
      url: '/v1/platform/organizations',
      payload: {
        slug,
        name: `Clinic ${marker}`,
        countryCode: 'ID',
        timezone: 'Asia/Jakarta',
        defaultSite: { code: 'MAIN', name: `Main ${marker}` },
        admin: { email: adminEmail, displayName: `Admin ${marker}` },
      },
    });
    if (res.statusCode !== 201) throw new Error(`provision ${letter} failed: ${res.statusCode} ${res.body}`);
    const body = res.json() as { organization: { id: string }; site: { id: string }; admin: { userId: string; email: string; temporaryPassword: string } };
    const tenant: Tenant = {
      id: body.organization.id,
      slug,
      name: `Clinic ${marker}`,
      siteId: body.site.id,
      marker,
      admin: { userId: body.admin.userId, email: adminEmail, password: body.admin.temporaryPassword, roleKey: 'clinic_admin', cookie: '' },
      staff: { userId: '', email: `staff-${letter}-${suffix}@example.test`, password: '', roleKey: 'registration', cookie: '' },
      doctor: { userId: '', email: `doctor-${letter}-${suffix}@example.test`, password: '', roleKey: 'doctor', cookie: '' },
      cashier: { userId: '', email: `cashier-${letter}-${suffix}@example.test`, password: '', roleKey: 'cashier', cookie: '' },
      pharmacist: { userId: '', email: `pharmacist-${letter}-${suffix}@example.test`, password: '', roleKey: 'pharmacy', cookie: '' },
      roleIds: {},
      clinical: {} as ClinicalSeed,
      billing: {} as BillingSeed,
      payers: {} as PayerSeed,
      appointments: {} as AppointmentSeed,
      pharmacy: {} as PharmacySeed,
      consents: {} as ConsentSeed,
      orders: {} as OrdersSeed,
    };

    // 1. First login with the temporary password → forced change.
    tenant.admin.cookie = await login(tenant, tenant.admin);
    const newPw = `Str0ng-${marker}-passphrase!`;
    let r = await as(tenant.admin, { method: 'POST', url: '/v1/auth/password/change', payload: { currentPassword: tenant.admin.password, newPassword: newPw } });
    if (r.statusCode !== 204) throw new Error(`password change failed: ${r.statusCode} ${r.body}`);
    tenant.admin.password = newPw;

    // 2. Clinic Admin must enrol MFA before doing anything else.
    r = await as(tenant.admin, { method: 'POST', url: '/v1/auth/mfa/enroll' });
    if (r.statusCode !== 200) throw new Error(`mfa enroll failed: ${r.statusCode} ${r.body}`);
    tenant.admin.totpSecret = (r.json() as { secret: string }).secret;
    r = await as(tenant.admin, { method: 'POST', url: '/v1/auth/mfa/enroll/confirm', payload: { code: totpNow(tenant.admin.totpSecret) } });
    if (r.statusCode !== 200) throw new Error(`mfa confirm failed: ${r.statusCode} ${r.body}`);

    // 3. Platform-provisioned tenants accept the current ToS/DPA at first sign-in (WS-5).
    await acceptLegal(tenant.admin);
    await populate(tenant);
    return tenant;
  };

  /** Tenant B: public self sign-up (hpv AC-5: a tenant created by the sign-up path is in the harness). */
  const selfSignUp = async (letter: 'a' | 'b'): Promise<Tenant> => {
    const marker = `ZZ${letter.toUpperCase()}${suffix}`;
    const adminEmail = `admin-${letter}-${suffix}@example.test`;
    const password = `Str0ng-${marker}-passphrase!`;
    const res = await signUp({ email: adminEmail, password, clinicName: `Clinic ${marker}`, displayName: `Admin ${marker}` });
    if (res.status !== 201 || !res.cookie) throw new Error(`self sign-up ${letter} failed: ${res.status} ${JSON.stringify(res.body)}`);
    const admin: TestUser = { userId: '', email: adminEmail, password, roleKey: 'clinic_admin', cookie: res.cookie };
    let r = await as(admin, { method: 'POST', url: '/v1/auth/mfa/enroll' });
    if (r.statusCode !== 200) throw new Error(`mfa enroll failed: ${r.statusCode} ${r.body}`);
    admin.totpSecret = (r.json() as { secret: string }).secret;
    r = await as(admin, { method: 'POST', url: '/v1/auth/mfa/enroll/confirm', payload: { code: totpNow(admin.totpSecret) } });
    if (r.statusCode !== 200) throw new Error(`mfa confirm failed: ${r.statusCode} ${r.body}`);
    const me = (await as(admin, { method: 'GET', url: '/v1/auth/me' })).json() as { organizationId: string; userId: string };
    admin.userId = me.userId;
    const sites = (await as(admin, { method: 'GET', url: '/v1/sites' })).json() as { id: string; isDefault: boolean }[];
    const tenant: Tenant = {
      id: me.organizationId,
      slug: String(res.body.organizationSlug),
      name: `Clinic ${marker}`,
      siteId: sites.find((s) => s.isDefault)!.id,
      marker,
      admin,
      staff: { userId: '', email: `staff-${letter}-${suffix}@example.test`, password: '', roleKey: 'registration', cookie: '' },
      doctor: { userId: '', email: `doctor-${letter}-${suffix}@example.test`, password: '', roleKey: 'doctor', cookie: '' },
      cashier: { userId: '', email: `cashier-${letter}-${suffix}@example.test`, password: '', roleKey: 'cashier', cookie: '' },
      pharmacist: { userId: '', email: `pharmacist-${letter}-${suffix}@example.test`, password: '', roleKey: 'pharmacy', cookie: '' },
      roleIds: {},
      clinical: {} as ClinicalSeed,
      billing: {} as BillingSeed,
      payers: {} as PayerSeed,
      appointments: {} as AppointmentSeed,
      pharmacy: {} as PharmacySeed,
      consents: {} as ConsentSeed,
      orders: {} as OrdersSeed,
    };
    await populate(tenant);
    return tenant;
  };

  /** Roles + a low-privilege staff user, + a second site so lists have >1 row. */
  const populate = async (tenant: Tenant): Promise<void> => {
    const marker = tenant.marker;
    let r: LightMyRequestResponse;
    // The tests count money in cents (2 minor digits), but the default for a currency comes from the ICU data
    // of whatever Node runs the suite: rupiah has 2 digits in older data and 0 in newer. Pin it, so no test
    // depends on the runtime. (Done before any price or invoice exists: the setting is locked afterwards.)
    r = await as(tenant.admin, { method: 'PUT', url: '/v1/config/localization.currency_decimals', payload: { value: 2 } });
    if (r.statusCode !== 200) throw new Error(`pin currency decimals failed: ${r.statusCode} ${r.body}`);
    r = await as(tenant.admin, { method: 'GET', url: '/v1/roles' });
    for (const role of r.json() as { id: string; key: string }[]) tenant.roleIds[role.key] = role.id;
    r = await as(tenant.admin, { method: 'POST', url: '/v1/users', payload: { email: tenant.staff.email, displayName: `Staff ${marker}`, roleIds: [tenant.roleIds.registration] } });
    if (r.statusCode !== 201) throw new Error(`create staff failed: ${r.statusCode} ${r.body}`);
    const staffBody = r.json() as { user: { id: string }; temporaryPassword: string };
    tenant.staff.userId = staffBody.user.id;
    tenant.staff.password = staffBody.temporaryPassword;
    tenant.staff.cookie = await login(tenant, tenant.staff);
    const staffPw = `Staff-${marker}-passphrase!`;
    r = await as(tenant.staff, { method: 'POST', url: '/v1/auth/password/change', payload: { currentPassword: tenant.staff.password, newPassword: staffPw } });
    if (r.statusCode !== 204) throw new Error(`staff password change failed: ${r.statusCode} ${r.body}`);
    tenant.staff.password = staffPw;

    r = await as(tenant.admin, { method: 'POST', url: '/v1/sites', payload: { code: 'BR2', name: `Branch ${marker}` } });
    if (r.statusCode !== 201) throw new Error(`seed site failed: ${r.statusCode} ${r.body}`);

    // A practitioner: doctor role + a registered licence.
    r = await as(tenant.admin, { method: 'POST', url: '/v1/users', payload: { email: tenant.doctor.email, displayName: `Dr ${marker}`, roleIds: [tenant.roleIds.doctor] } });
    if (r.statusCode !== 201) throw new Error(`create doctor failed: ${r.statusCode} ${r.body}`);
    const docBody = r.json() as { user: { id: string }; temporaryPassword: string };
    tenant.doctor.userId = docBody.user.id;
    tenant.doctor.password = docBody.temporaryPassword;
    tenant.doctor.cookie = await login(tenant, tenant.doctor);
    const docPw = `Doctor-${marker}-passphrase!`;
    r = await as(tenant.doctor, { method: 'POST', url: '/v1/auth/password/change', payload: { currentPassword: tenant.doctor.password, newPassword: docPw } });
    if (r.statusCode !== 204) throw new Error(`doctor password change failed: ${r.statusCode} ${r.body}`);
    tenant.doctor.password = docPw;

    r = await as(tenant.admin, { method: 'POST', url: '/v1/users', payload: { email: tenant.cashier.email, displayName: `Cashier ${marker}`, roleIds: [tenant.roleIds.cashier] } });
    if (r.statusCode !== 201) throw new Error(`create cashier failed: ${r.statusCode} ${r.body}`);
    const cashBody = r.json() as { user: { id: string }; temporaryPassword: string };
    tenant.cashier.userId = cashBody.user.id;
    tenant.cashier.password = cashBody.temporaryPassword;
    tenant.cashier.cookie = await login(tenant, tenant.cashier);
    const cashPw = `Cashier-${marker}-passphrase!`;
    r = await as(tenant.cashier, { method: 'POST', url: '/v1/auth/password/change', payload: { currentPassword: tenant.cashier.password, newPassword: cashPw } });
    if (r.statusCode !== 204) throw new Error(`cashier password change failed: ${r.statusCode} ${r.body}`);
    tenant.cashier.password = cashPw;

    r = await as(tenant.admin, { method: 'POST', url: '/v1/users', payload: { email: tenant.pharmacist.email, displayName: `Pharmacist ${marker}`, roleIds: [tenant.roleIds.pharmacy] } });
    if (r.statusCode !== 201) throw new Error(`create pharmacist failed: ${r.statusCode} ${r.body}`);
    const phBody = r.json() as { user: { id: string }; temporaryPassword: string };
    tenant.pharmacist.userId = phBody.user.id;
    tenant.pharmacist.password = phBody.temporaryPassword;
    tenant.pharmacist.cookie = await login(tenant, tenant.pharmacist);
    const phPw = `Pharmacist-${marker}-passphrase!`;
    r = await as(tenant.pharmacist, { method: 'POST', url: '/v1/auth/password/change', payload: { currentPassword: tenant.pharmacist.password, newPassword: phPw } });
    if (r.statusCode !== 204) throw new Error(`pharmacist password change failed: ${r.statusCode} ${r.body}`);
    tenant.pharmacist.password = phPw;

    await seedClinical(tenant);
    await seedBilling(tenant);
    await seedAppointments(tenant);
    await seedPharmacy(tenant);
    await seedPayers(tenant);
    await seedConsents(tenant);
    await seedOrders(tenant);
  };

  /** Clinical fixtures (Phase 2 MVP slice). Every name carries the tenant marker so a leak is visible. */
  const seedClinical = async (t: Tenant): Promise<void> => {
    const m = t.marker;
    const ok = (r: LightMyRequestResponse, what: string, code = 201) => {
      if (r.statusCode !== code) throw new Error(`seed ${what} failed: ${r.statusCode} ${r.body}`);
      return r.json() as Record<string, unknown>;
    };
    const c = t.clinical;
    ok(await as(t.admin, { method: 'PUT', url: `/v1/practitioners/${t.doctor.userId}`, payload: { profession: 'physician', licenseNumber: `LIC-${m}`, licenseExpiresOn: '2099-12-31' } }), 'practitioner', 200);
    c.medicationId = ok(await as(t.admin, { method: 'POST', url: '/v1/medications', payload: { name: `Amoxicillin ${m}`, genericName: 'amoxicillin', form: 'capsule', strength: '500 mg', dispenseUnit: 'capsule', defaultRoute: 'oral' } }), 'medication').id as string;
    c.diagnosisSystemId = ok(await as(t.admin, { method: 'POST', url: '/v1/code-systems', payload: { kind: 'diagnosis', key: 'icd-test', name: `Diagnoses ${m}`, version: '2026' } }), 'code system').id as string;
    ok(await as(t.admin, { method: 'POST', url: `/v1/code-systems/${c.diagnosisSystemId}/codes`, payload: { rows: [{ code: 'J06.9', display: `Acute upper respiratory infection ${m}` }, { code: 'I10', display: 'Essential hypertension' }] } }), 'codes', 200);
    c.procedureSystemId = ok(await as(t.admin, { method: 'POST', url: '/v1/code-systems', payload: { kind: 'procedure', key: 'proc-test', name: `Procedures ${m}`, version: '2026' } }), 'procedure system').id as string;
    ok(await as(t.admin, { method: 'POST', url: `/v1/code-systems/${c.procedureSystemId}/codes`, payload: { rows: [{ code: 'P01', display: `Wound dressing ${m}` }] } }), 'procedure codes', 200);
    const codes = ok(await as(t.doctor, { method: 'GET', url: '/v1/codes?kind=diagnosis&q=J06' }), 'code search', 200) as unknown as { id: string; code: string; source: string }[];
    // The clinic's own J06.9 (the bundled ICD-10 has one too).
    c.diagnosisCodeId = codes.find((x) => x.source === 'clinic' && x.code === 'J06.9')!.id;

    c.patientId = ok(await as(t.staff, { method: 'POST', url: '/v1/patients', payload: { givenName: 'Pat', familyName: `Patient${m}`, sex: 'female', dateOfBirth: '1980-05-01', phone: `+62 811 ${m.length}00 ${Math.floor(Math.random() * 9000 + 1000)}`, identifiers: [{ type: 'national_id', value: `NID-${m}` }], duplicatesReviewed: true } }), 'patient').id as string;
    c.allergyId = ok(await as(t.doctor, { method: 'POST', url: `/v1/patients/${c.patientId}/allergies`, payload: { category: 'medication', substance: 'Penicillin', reaction: `Rash ${m}`, severity: 'severe' } }), 'allergy').id as string;
    c.historyId = ok(await as(t.doctor, { method: 'POST', url: `/v1/patients/${c.patientId}/history`, payload: { kind: 'condition', description: `Asthma ${m}` } }), 'history').id as string;

    c.ticketId = ok(await as(t.staff, { method: 'POST', url: '/v1/queue', payload: { patientId: c.patientId, practitionerUserId: t.doctor.userId, reason: `Cough ${m}` } }), 'queue').id as string;
    const enc = ok(await as(t.doctor, { method: 'POST', url: '/v1/encounters', payload: { patientId: c.patientId, queueTicketId: c.ticketId } }), 'encounter');
    c.encounterId = enc.id as string;
    ok(await as(t.doctor, { method: 'PATCH', url: `/v1/encounters/${c.encounterId}`, payload: { chiefComplaint: `Cough ${m}`, note: { objective: 'Mild pharyngeal erythema' }, rowVersion: enc.rowVersion } }), 'encounter note', 200);
    c.panelId = ok(await as(t.doctor, { method: 'POST', url: `/v1/encounters/${c.encounterId}/vitals`, payload: { readings: [{ kind: 'bp_systolic', value: 128 }, { kind: 'bp_diastolic', value: 82 }, { kind: 'temperature', value: 37.4 }] } }), 'vitals').panelId as string;
    c.diagnosisId = ok(await as(t.doctor, { method: 'POST', url: `/v1/encounters/${c.encounterId}/diagnoses`, payload: { codeId: c.diagnosisCodeId } }), 'diagnosis').id as string;
    c.procedureId = ok(await as(t.doctor, { method: 'POST', url: `/v1/encounters/${c.encounterId}/procedures`, payload: { display: `Throat swab ${m}` } }), 'procedure').id as string;
    c.prescriptionId = ok(await as(t.doctor, { method: 'POST', url: `/v1/encounters/${c.encounterId}/prescriptions`, payload: { items: [{ medicationName: `Paracetamol ${m}`, dose: 500, doseUnit: 'mg', frequency: '3x daily', quantity: 10 }] } }), 'prescription').id as string;

    // A signed encounter (no ticket) for the summary / addendum / correction routes.
    const s2 = ok(await as(t.doctor, { method: 'POST', url: '/v1/encounters', payload: { patientId: c.patientId } }), 'encounter 2');
    c.signedEncounterId = s2.id as string;
    const u2 = ok(await as(t.doctor, { method: 'PATCH', url: `/v1/encounters/${c.signedEncounterId}`, payload: { chiefComplaint: `Follow-up ${m}`, note: { objective: 'Well', plan: `Review in a week ${m}` }, rowVersion: s2.rowVersion } }), 'encounter 2 note', 200);
    const dx2 = ok(await as(t.doctor, { method: 'POST', url: `/v1/encounters/${c.signedEncounterId}/diagnoses`, payload: { display: `Recovering ${m}` } }), 'encounter 2 diagnosis');
    if (dx2.rowVersion !== (u2.rowVersion as number) + 1) throw new Error('a child change must move the encounter row version');
    ok(await as(t.doctor, { method: 'POST', url: `/v1/encounters/${c.signedEncounterId}/finalize`, payload: { rowVersion: dx2.rowVersion } }), 'encounter 2 finalize', 200);
  };

  /** Billing fixtures: a priced service, a finalized + partly paid invoice, a draft, a closing. */
  const seedBilling = async (t: Tenant): Promise<void> => {
    const m = t.marker;
    const ok = (r: LightMyRequestResponse, what: string, code = 201) => {
      if (r.statusCode !== code) throw new Error(`seed ${what} failed: ${r.statusCode} ${r.body}`);
      return r.json() as Record<string, unknown>;
    };
    const b = t.billing;
    b.serviceId = ok(await as(t.admin, { method: 'POST', url: '/v1/billing/services', payload: { code: `CONS-${m}`, name: `Consultation ${m}`, category: 'consultation', addToEveryEncounter: true } }), 'service').id as string;
    b.tariffId = ok(await as(t.admin, { method: 'POST', url: '/v1/billing/tariffs', payload: { itemKind: 'service', itemId: b.serviceId, priceMinor: 15000 } }), 'price').id as string;
    const inv = ok(await as(t.cashier, { method: 'POST', url: '/v1/invoices', payload: { encounterId: t.clinical.signedEncounterId } }), 'invoice');
    b.invoiceId = inv.id as string;
    const fin = ok(await as(t.cashier, { method: 'POST', url: `/v1/invoices/${b.invoiceId}/finalize`, payload: { rowVersion: inv.rowVersion } }), 'invoice finalize', 200);
    b.invoiceNumber = fin.number as string;
    const pay = ok(await as(t.cashier, { method: 'POST', url: `/v1/invoices/${b.invoiceId}/payments`, payload: { amountMinor: 5000, method: 'cash', idempotencyKey: `seed-pay-${m}` } }), 'payment');
    b.paymentId = pay.id as string;
    b.receiptNumber = pay.receiptNumber as string;
    b.closingId = ok(await as(t.cashier, { method: 'POST', url: '/v1/billing/closings', payload: { declared: { cash: 5000 }, note: `Shift ${m}` } }), 'closing').id as string;
    const draft = ok(await as(t.cashier, { method: 'POST', url: '/v1/invoices', payload: { patientId: t.clinical.patientId } }), 'draft invoice');
    b.draftInvoiceId = draft.id as string;
    ok(await as(t.cashier, { method: 'POST', url: `/v1/invoices/${b.draftInvoiceId}/lines`, payload: { serviceId: b.serviceId, quantity: 1 } }), 'draft line');
    const view = ok(await as(t.cashier, { method: 'GET', url: `/v1/invoices/${b.draftInvoiceId}` }), 'draft view', 200) as { lines: { id: string }[] };
    b.lineId = view.lines[0]!.id;
  };

  /** Schedules and appointments (after the clinical seed: the doctor and the patient exist). */
  const seedAppointments = async (t: Tenant): Promise<void> => {
    const ok = (r: LightMyRequestResponse, what: string, code = 201) => {
      if (r.statusCode !== code) throw new Error(`seed ${what} failed: ${r.statusCode} ${r.body}`);
      return r.json() as Record<string, unknown>;
    };
    const a = t.appointments;
    a.sessionIds = [];
    for (let weekday = 1; weekday <= 7; weekday++) {
      a.sessionIds.push(ok(await as(t.admin, { method: 'POST', url: '/v1/schedules/sessions', payload: { practitionerUserId: t.doctor.userId, weekday, startTime: '07:00', endTime: '21:00', slotMinutes: 15, note: `Clinic hours ${t.marker}` } }), `session ${weekday}`).id as string);
    }
    const slots = ok(await as(t.staff, { method: 'GET', url: `/v1/appointments/slots?practitionerUserId=${t.doctor.userId}&days=3` }), 'slots', 200) as { slots: { startsAt: string; available: number; past: boolean; blocked: boolean }[] };
    const free = slots.slots.find((x) => !x.past && !x.blocked && x.available > 0 && new Date(x.startsAt).getTime() > Date.now() + 3_600_000);
    if (!free) throw new Error('seed appointments: no free slot');
    const appt = ok(await as(t.staff, { method: 'POST', url: '/v1/appointments', payload: { patientId: t.clinical.patientId, practitionerUserId: t.doctor.userId, startsAt: free.startsAt, reason: `Control visit ${t.marker}` } }), 'appointment');
    a.appointmentId = appt.id as string;
    a.appointmentStartsAt = appt.startsAt as string;
    const leaveDay = new Date(Date.now() + 21 * 86_400_000).toISOString().slice(0, 10);
    a.blockId = ok(await as(t.admin, { method: 'POST', url: '/v1/schedules/blocks', payload: { practitionerUserId: t.doctor.userId, fromDate: leaveDay, toDate: leaveDay, reason: `Conference ${t.marker}` } }), 'block').id as string;
  };

  /** Stock and dispensing (after the clinical and billing seeds: the medication and prices exist). */
  const seedPharmacy = async (t: Tenant): Promise<void> => {
    const m = t.marker;
    const ok = (r: LightMyRequestResponse, what: string, code = 201) => {
      if (r.statusCode !== code) throw new Error(`seed ${what} failed: ${r.statusCode} ${r.body}`);
      return r.json() as Record<string, unknown>;
    };
    const ph = t.pharmacy;
    ph.medicationId = t.clinical.medicationId;
    ph.tariffId = ok(await as(t.admin, { method: 'POST', url: '/v1/billing/tariffs', payload: { itemKind: 'medication', itemId: ph.medicationId, priceMinor: 2500 } }), 'medication price').id as string;
    ok(await as(t.admin, { method: 'PATCH', url: `/v1/medications/${ph.medicationId}`, payload: { minStock: 20 } }), 'min stock', 200);
    const receivedOn = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
    const rc = ok(await as(t.pharmacist, { method: 'POST', url: '/v1/pharmacy/receipts', payload: { requestId: randomUUID(), supplierName: `PBF ${m}`, supplierRef: `DO-${m}`, receivedOn, lines: [{ medicationId: ph.medicationId, batchNo: `B-${m}`, expiryDate: '2030-12-31', quantity: 100, totalCostMinor: 150000 }] } }), 'goods receipt') as { id: string; lines: { batchId: string }[] };
    ph.receiptId = rc.id;
    ph.batchId = rc.lines[0]!.batchId;

    const e = ok(await as(t.doctor, { method: 'POST', url: '/v1/encounters', payload: { patientId: t.clinical.patientId } }), 'pharmacy visit');
    ph.encounterId = e.id as string;
    ok(await as(t.doctor, { method: 'PATCH', url: `/v1/encounters/${ph.encounterId}`, payload: { chiefComplaint: `Sore throat ${m}`, note: { objective: 'Red throat', plan: 'Antibiotic course' }, rowVersion: e.rowVersion } }), 'pharmacy visit note', 200);
    const rx = ok(await as(t.doctor, { method: 'POST', url: `/v1/encounters/${ph.encounterId}/prescriptions`, payload: { items: [{ medicationId: ph.medicationId, dose: 500, doseUnit: 'mg', frequency: '3x daily', duration: 5, durationUnit: 'day', quantity: 15, instructions: `After meals ${m}` }] } }), 'pharmacy prescription') as { id: string; rowVersion: number; items: { id: string }[] };
    ph.prescriptionId = rx.id;
    ph.prescriptionItemId = rx.items[0]!.id;
    ok(await as(t.doctor, { method: 'POST', url: `/v1/prescriptions/${rx.id}/finalize`, payload: { allergiesReviewed: true, rowVersion: rx.rowVersion } }), 'prescription finalize', 200);
    const dx = ok(await as(t.doctor, { method: 'POST', url: `/v1/encounters/${ph.encounterId}/diagnoses`, payload: { display: `Pharyngitis ${m}` } }), 'pharmacy visit diagnosis');
    ok(await as(t.doctor, { method: 'POST', url: `/v1/encounters/${ph.encounterId}/finalize`, payload: { rowVersion: dx.rowVersion } }), 'pharmacy visit finalize', 200);

    ph.dispenseId = ok(await as(t.pharmacist, { method: 'POST', url: `/v1/pharmacy/prescriptions/${ph.prescriptionId}/dispense`, payload: { requestId: randomUUID(), allergiesReviewed: true, lines: [{ prescriptionItemId: ph.prescriptionItemId, batchId: ph.batchId, quantity: 5 }] } }), 'dispense').id as string;
    ph.adjustmentId = ok(await as(t.pharmacist, { method: 'POST', url: '/v1/pharmacy/adjustments', payload: { requestId: randomUUID(), kind: 'adjustment', reason: `Damaged in storage ${m}`, lines: [{ batchId: ph.batchId, systemQuantity: 95, quantity: -1 }] } }), 'adjustment').id as string;
  };

  /** Payers (after billing: the consultation service exists). The insured patient is a separate patient. */
  const seedPayers = async (t: Tenant): Promise<void> => {
    const m = t.marker;
    const ok = (r: LightMyRequestResponse, what: string, code = 201) => {
      if (r.statusCode !== code) throw new Error(`seed ${what} failed: ${r.statusCode} ${r.body}`);
      return r.json() as Record<string, unknown>;
    };
    const y = t.payers;
    y.payerId = ok(await as(t.admin, { method: 'POST', url: '/v1/billing/payers', payload: { code: `INS-${m}`, name: `Insurer ${m}`, kind: 'insurer', priceList: 'insurer_test', contactName: `Claims desk ${m}` } }), 'payer').id as string;
    y.contractId = ok(await as(t.admin, { method: 'POST', url: `/v1/billing/payers/${y.payerId}/contracts`, payload: { contractNumber: `K-${m}`, validFrom: '2020-01-01', covered: ['consultation', 'medication'] } }), 'contract').id as string;
    y.tariffId = ok(await as(t.admin, { method: 'POST', url: '/v1/billing/tariffs', payload: { itemKind: 'service', itemId: t.billing.serviceId, priceMinor: 12000, priceList: 'insurer_test' } }), 'payer price').id as string;
    y.adminServiceId = ok(await as(t.admin, { method: 'POST', url: '/v1/billing/services', payload: { code: `ADM-${m}`, name: `Registration card ${m}`, category: 'administrative' } }), 'admin service').id as string;
    ok(await as(t.admin, { method: 'POST', url: '/v1/billing/tariffs', payload: { itemKind: 'service', itemId: y.adminServiceId, priceMinor: 3000 } }), 'admin service price');
    y.patientId = ok(await as(t.staff, { method: 'POST', url: '/v1/patients', payload: { givenName: 'Ina', familyName: `Insured${m}`, sex: 'female', dateOfBirth: '1990-02-02', duplicatesReviewed: true } }), 'insured patient').id as string;
    y.enrolmentId = ok(await as(t.staff, { method: 'POST', url: `/v1/patients/${y.patientId}/payers`, payload: { payerId: y.payerId, memberId: `MBR-${m}`, plan: 'Gold', validFrom: '2020-01-01' } }), 'enrolment').id as string;

    const e = ok(await as(t.doctor, { method: 'POST', url: '/v1/encounters', payload: { patientId: y.patientId } }), 'insured visit');
    y.encounterId = e.id as string;
    ok(await as(t.doctor, { method: 'PATCH', url: `/v1/encounters/${y.encounterId}`, payload: { chiefComplaint: `Headache ${m}`, note: { objective: 'Alert, afebrile', plan: `Analgesics, review if worse ${m}` }, rowVersion: e.rowVersion } }), 'insured visit note', 200);
    const dx = ok(await as(t.doctor, { method: 'POST', url: `/v1/encounters/${y.encounterId}/diagnoses`, payload: { codeId: t.clinical.diagnosisCodeId } }), 'insured visit diagnosis');
    ok(await as(t.doctor, { method: 'POST', url: `/v1/encounters/${y.encounterId}/finalize`, payload: { rowVersion: dx.rowVersion } }), 'insured visit finalize', 200);
    const inv = ok(await as(t.cashier, { method: 'POST', url: '/v1/invoices', payload: { encounterId: y.encounterId } }), 'split invoice');
    y.invoiceId = inv.id as string;
    const added = ok(await as(t.cashier, { method: 'POST', url: `/v1/invoices/${y.invoiceId}/lines`, payload: { serviceId: y.adminServiceId } }), 'uncovered line');
    const fin = ok(await as(t.cashier, { method: 'POST', url: `/v1/invoices/${y.invoiceId}/finalize`, payload: { rowVersion: added.rowVersion } }), 'split finalize', 200);
    if (!fin.claimId) throw new Error('seed: finalizing the split invoice made no claim');
    y.claimId = fin.claimId as string;
    y.payerPaymentId = ok(await as(t.cashier, { method: 'POST', url: `/v1/invoices/${y.invoiceId}/payments`, payload: { amountMinor: 2000, method: 'bank_transfer', reference: `TRF-${m}`, party: 'payer', idempotencyKey: `seed-payer-${m}` } }), 'payer payment').id as string;
    const { today } = ok(await as(t.cashier, { method: 'GET', url: '/v1/billing/claims?limit=1' }), 'claims', 200) as { today: string };
    ok(await as(t.cashier, { method: 'POST', url: `/v1/billing/claims/${y.claimId}/submit`, payload: { submittedOn: today, reference: `SUB-${m}` } }), 'claim submit', 200);
    const draft = ok(await as(t.cashier, { method: 'POST', url: '/v1/invoices', payload: { patientId: y.patientId } }), 'insured draft');
    y.draftInvoiceId = draft.id as string;
    ok(await as(t.cashier, { method: 'POST', url: `/v1/invoices/${y.draftInvoiceId}/lines`, payload: { serviceId: t.billing.serviceId } }), 'insured draft line');
    const view = ok(await as(t.cashier, { method: 'GET', url: `/v1/invoices/${y.draftInvoiceId}` }), 'insured draft view', 200) as { lines: { id: string; payer: string }[] };
    if (view.lines[0]?.payer !== 'payer') throw new Error('seed: the covered consultation should be billed to the insurer');
    y.draftLineId = view.lines[0]!.id;
  };

  /** Consent fixtures: the clinic's data-processing form, and the clinical patient's grant. */
  const seedConsents = async (t: Tenant): Promise<void> => {
    const m = t.marker;
    const ok = (r: LightMyRequestResponse, what: string, code = 201) => {
      if (r.statusCode !== code) throw new Error(`seed ${what} failed: ${r.statusCode} ${r.body}`);
      return r.json() as Record<string, unknown>;
    };
    t.consents.formId = ok(await as(t.admin, { method: 'POST', url: '/v1/consent-forms', payload: { kind: 'data_processing', title: `Use of your health data ${m}`, body: `We keep your health record to treat you. ${m}` } }), 'consent form').id as string;
    const c = ok(await as(t.staff, { method: 'POST', url: `/v1/patients/${t.clinical.patientId}/consents`, payload: { kind: 'data_processing', decision: 'granted', formId: t.consents.formId, method: 'signed_paper', signedBy: 'patient' } }), 'patient consent');
    t.consents.consentId = (c.last as { id: string }).id;
  };

  /** Diagnostic fixtures: the catalog, a partner lab, an open order, and a resulted order with its PDF report. */
  const seedOrders = async (t: Tenant): Promise<void> => {
    const m = t.marker;
    const ok = (r: LightMyRequestResponse, what: string, code = 201) => {
      if (r.statusCode !== code) throw new Error(`seed ${what} failed: ${r.statusCode} ${r.body}`);
      return r.json() as Record<string, unknown>;
    };
    const o = t.orders;
    const test = ok(await as(t.admin, { method: 'POST', url: '/v1/diagnostic-tests', payload: { code: `HB-${m}`, name: `Haemoglobin ${m}`, category: 'laboratory', loincCode: '718-7', analytes: [{ name: `Haemoglobin ${m}`, loincCode: '718-7', unit: 'g/dL', refLow: 12, refHigh: 16 }] } }), 'diagnostic test') as { id: string; analytes: { id: string }[] };
    o.testId = test.id;
    o.analyteId = test.analytes[0]!.id;
    o.labId = ok(await as(t.admin, { method: 'POST', url: '/v1/partner-labs', payload: { name: `Partner lab ${m}` } }), 'partner lab').id as string;
    const order = async (payload: Record<string, unknown>, what: string) => {
      const r = await as(t.doctor, { method: 'POST', url: `/v1/encounters/${t.clinical.signedEncounterId}/orders`, payload });
      if (r.statusCode !== 201) throw new Error(`seed ${what} failed: ${r.statusCode} ${r.body}`);
      return (r.json() as { id: string }[])[0]!.id;
    };
    o.orderId = await order({ testIds: [o.testId] }, 'open order');
    o.resultedOrderId = await order({ testIds: [o.testId], destination: 'partner', partnerLabId: o.labId }, 'partner order');
    ok(await as(t.doctor, { method: 'POST', url: `/v1/orders/${o.resultedOrderId}/results`, payload: { lines: [{ analyteId: o.analyteId, valueNumeric: 10.5 }] } }), 'order result', 200);
    const report = ok(await as(t.doctor, { method: 'POST', url: `/v1/orders/${o.resultedOrderId}/attachments?fileName=report-${m}.pdf`, headers: { 'content-type': 'application/octet-stream' }, payload: Buffer.from(`%PDF-1.4\n% ${m}\n%%EOF\n`) }), 'order report');
    o.attachmentId = report.id as string;
  };

  const tenantA = await provision('a');
  const tenantB = await selfSignUp('b');
  const staffReviewer = await createStaff(staffAdmin, { email: `reviewer-${suffix}@platform.test`, role: 'reviewer' });

  const h: Harness = { app, routes, tenantA, tenantB, as, asPlatform, login, staffAdmin, staffReviewer, asStaff, staffLogin, createStaff, deliverMail, acceptLegal, signUp, close: () => app.close() };
  shared = h;
  return h;
}
