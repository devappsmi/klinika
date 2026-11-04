import { createRequire } from 'node:module';
import { Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { getEnv } from './config/env.js';
import { AuditModule } from './audit/audit.module.js';
import { AuthModule } from './auth/auth.module.js';
import { AuthzModule } from './authz/authz.module.js';
import { BreakGlassModule } from './breakglass/breakglass.module.js';
import { ConfigurationModule } from './configuration/config.module.js';
import { DbModule } from './db/db.module.js';
import { HealthModule } from './modules/health/health.module.js';
import { LegalModule } from './legal/legal.module.js';
import { MailModule } from './mail/mail.module.js';
import { OnboardingModule } from './modules/onboarding/onboarding.module.js';
import { ProvisioningModule } from './modules/provisioning/provisioning.module.js';
import { SignupModule } from './signup/signup.module.js';
import { PlatformModule } from './platform/platform.module.js';
import { OrganizationModule } from './modules/organization/organization.module.js';
import { AppointmentsModule } from './appointments/appointments.module.js';
import { BillingModule } from './billing/billing.module.js';
import { PharmacyModule } from './pharmacy/pharmacy.module.js';
import { ReportsModule } from './reports/reports.module.js';
import { ImportsModule } from './imports/imports.module.js';
import { DataExportModule } from './export/data-export.module.js';
import { ClinicalModule } from './clinical/clinical.module.js';
import { TenantModule } from './tenant/tenant.module.js';

/**
 * Human-readable logs only when asked for (LOG_FORMAT=pretty, default in development) AND
 * pino-pretty is installed. The production image carries no dev dependencies, so a dev-mode
 * container (docker compose --profile app) falls back to JSON instead of failing to boot.
 */
function logTransport() {
  const env = getEnv();
  const format = env.LOG_FORMAT ?? (env.NODE_ENV === 'development' ? 'pretty' : 'json');
  if (format !== 'pretty') return undefined;
  try {
    createRequire(import.meta.url).resolve('pino-pretty');
  } catch {
    return undefined;
  }
  return { target: 'pino-pretty', options: { colorize: true, singleLine: true } };
}

/**
 * Modular monolith root (BRD §9.3). Modules land here one workstream at a time:
 *   WS-1 Tenant · Organization
 *   WS-2 Auth · Authz (users, roles) · BreakGlass
 *   WS-3 Configuration (effective-dated) · org/site profile
 *   WS-4 Audit (append-only store here; read-access log + viewer pending)
 *   WS-5 Legal (ToS/DPA) · Mail delivery · Provisioning · Onboarding · Signup   ← this commit
 *   Phase 2 MVP slice: Clinical (patients, queue, encounters, prescriptions), billing, pharmacy,
 *   payers, reports & dashboard
 *   WS-7 Metering
 */
@Module({
  imports: [
    LoggerModule.forRoot({
      pinoHttp: {
        level: getEnv().LOG_LEVEL,
        // NFR-013: logs carry no clinical data or patient identity. Keep request logging
        // to method/url/status; never log bodies.
        redact: { paths: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-platform-key"]'], censor: '[redacted]' },
        serializers: {
          req: (req: { id: unknown; method: string; url: string }) => ({ id: req.id, method: req.method, url: req.url }),
          res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
        },
        transport: logTransport(),
        autoLogging: getEnv().NODE_ENV !== 'test',
      },
    }),
    DbModule,
    AuditModule,
    TenantModule,
    AuthModule,
    AuthzModule,
    BreakGlassModule,
    ConfigurationModule,
    LegalModule,
    MailModule,
    ProvisioningModule,
    HealthModule,
    OrganizationModule,
    ClinicalModule,
    BillingModule,
    PharmacyModule,
    ReportsModule,
    ImportsModule,
    DataExportModule,
    AppointmentsModule,
    OnboardingModule,
    SignupModule,
    PlatformModule,
  ],
})
export class AppModule {}
