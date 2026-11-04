import { sql } from 'drizzle-orm';
import type { Tx } from '../../db/tenant-db.js';
import { inAppNotification } from '../../db/schema.js';
import { t } from '../../i18n/messages.js';

/**
 * Starter content installed into every new tenant (hpk AC-4), versioned so a later
 * version can be applied to tenants created before it.
 *
 * v1 is deliberately small: what P1 entities can hold. The seven role templates and the
 * conservative configuration are seeded by their own services; here: a welcome
 * notification that points the Clinic Administrator at the setup wizard.
 *
 * OPEN (PO): the clinical starter content — service catalogue templates, note templates,
 * sample tariffs — needs entities that arrive in P2/P3. Add it as v2 when they exist.
 */
export const STARTER_CONTENT_VERSION = 'v1';

export async function installStarterContent(tx: Tx, input: { adminUserId: string; clinicName: string; locale: string }): Promise<string> {
  await tx.insert(inAppNotification).values({
    organizationId: sql`app.current_tenant_id()`,
    recipientUserId: input.adminUserId,
    type: 'onboarding.welcome',
    title: t('notification.welcome.title', { clinic: input.clinicName }, input.locale),
    body: t('notification.welcome.body', {}, input.locale),
    data: { link: '/setup' },
  });
  return STARTER_CONTENT_VERSION;
}
