import { SetMetadata } from '@nestjs/common';

export const ALLOW_PENDING_LEGAL_KEY = 'ucms:allow-pending-legal';

/**
 * Administrative routes that stay open while the organization has an unaccepted ToS/DPA
 * version: accepting it, and reading the acceptance history. Clinical (non-privileged)
 * routes never need this — the legal gate only pauses administrative work (hpj AC-4).
 */
export const AllowPendingLegal = () => SetMetadata(ALLOW_PENDING_LEGAL_KEY, true);
