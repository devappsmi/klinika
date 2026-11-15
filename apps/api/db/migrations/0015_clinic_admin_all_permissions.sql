-- 0015 · The Clinic Administrator can do everything every other role can do (PO decision, 15 Nov 2026).
--
-- Until now the administrator configured the clinic and deliberately held no clinical, pharmacy or
-- cashier permissions. The role template in permissions.ts now holds the whole catalog, which
-- reaches clinics provisioned from here on. This file gives the same to the clinics that exist:
-- every system `clinic_admin` role receives the catalog permissions it does not hold yet.
--
-- Additive and idempotent (ON CONFLICT DO NOTHING): a permission a clinic's administrator already has
-- is left alone, and nothing is removed. Permissions added to the catalog LATER need a migration of
-- their own, like this one (the template alone does not reach existing clinics).
--
-- Cross-tenant backfill: the migrator owns the tables but FORCE RLS hides every row from it; lifting
-- FORCE for the duration of THIS transaction is the sanctioned way to touch all tenants at once
-- (see 0004). rls.spec.ts asserts FORCE is back on every table.

ALTER TABLE role NO FORCE ROW LEVEL SECURITY;
ALTER TABLE role_permission NO FORCE ROW LEVEL SECURITY;

INSERT INTO role_permission (organization_id, role_id, permission)
SELECT r.organization_id, r.id, p.permission
FROM role r CROSS JOIN (VALUES
  ('organization.read'),
  ('organization.manage'),
  ('sites.read'),
  ('sites.manage'),
  ('entitlements.read'),
  ('config.read'),
  ('config.manage'),
  ('users.read'),
  ('users.manage'),
  ('roles.read'),
  ('roles.manage'),
  ('sessions.revoke'),
  ('audit.read'),
  ('breakglass.use'),
  ('breakglass.review'),
  ('legal.read'),
  ('legal.accept'),
  ('patients.read'),
  ('patients.write'),
  ('patients.read_limited'),
  ('appointments.read'),
  ('appointments.manage'),
  ('appointments.own_schedule'),
  ('queue.manage'),
  ('vitals.write'),
  ('clinical.read'),
  ('clinical.write'),
  ('clinical.write_authorized_sections'),
  ('clinical.finalize'),
  ('clinical.amend'),
  ('prescriptions.create'),
  ('prescriptions.read'),
  ('pharmacy.read'),
  ('pharmacy.dispense'),
  ('pharmacy.stock'),
  ('pharmacy.catalog'),
  ('billing.invoice.create'),
  ('billing.invoice.read'),
  ('billing.payment.record'),
  ('billing.closing'),
  ('billing.void_refund.authorize'),
  ('reports.aggregate'),
  ('reports.own_activity'),
  ('reports.pharmacy'),
  ('reports.cashier'),
  ('reports.full'),
  ('data.export')
) AS p(permission)
WHERE r.key = 'clinic_admin' AND r.is_system
ON CONFLICT DO NOTHING;

ALTER TABLE role FORCE ROW LEVEL SECURITY;
ALTER TABLE role_permission FORCE ROW LEVEL SECURITY;
