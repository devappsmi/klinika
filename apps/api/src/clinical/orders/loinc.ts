import { Controller, Get, Inject, Injectable, Query } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { RequirePermission } from '../../authz/require-permission.decorator.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { systemCode, systemCodeSystem } from '../../db/schema.js';
import { TenantDb } from '../../db/tenant-db.js';

/** The bundled LOINC set (db/codesets/manifest.json): the Universal Lab Orders Value Set. */
export const LOINC_LAB_ORDERS_KEY = 'loinc_lab_orders';

const Query_ = z.object({
  /** Absent: only the set (its name, version and licence notice) is answered — what the catalog page shows. */
  q: z.string().trim().min(2).max(100).refine((v) => !v.includes('\u0000'), 'not text').optional(),
  limit: z.coerce.number().int().min(1).max(50).default(15),
});

/** LIKE pattern text: the user's %, _ and \ match themselves. */
const likeText = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/**
 * Searches the LOINC Universal Lab Orders Value Set bundled with UCMS, for the clinic that builds its test catalog
 * (FR-ORD-002): a code, or words of the name ("hemoglobin blood"). The same for every clinic — shared reference data, no
 * clinic rows — so reading it is not a read of a clinical record and is not logged. The answer carries the set's licence
 * text: LOINC asks that its notice is shown where its content is used.
 * Order: the exact code, codes starting with the text, names starting with it, then shorter names first.
 */
@Injectable()
export class LoincService {
  constructor(@Inject(TenantDb) private readonly db: TenantDb) {}

  async searchLabOrders(q: string | undefined, limit: number) {
    return this.db.withTenant(async (tx) => {
      const [set] = await tx
        .select({ id: systemCodeSystem.id, name: systemCodeSystem.name, version: systemCodeSystem.version, publisher: systemCodeSystem.publisher, licence: systemCodeSystem.licence })
        .from(systemCodeSystem)
        .where(and(eq(systemCodeSystem.key, LOINC_LAB_ORDERS_KEY), eq(systemCodeSystem.current, true)))
        .limit(1);
      if (!set) return { set: null, rows: [] as { code: string; display: string }[] };
      const info = { name: set.name, version: set.version, publisher: set.publisher, licence: set.licence };
      if (!q) return { set: info, rows: [] as { code: string; display: string }[] };
      const lower = q.toLowerCase().replace(/\s+/g, ' ').trim();
      // Every word must be somewhere in "code name" (the generated search column); six words at most.
      const words = lower.split(' ').slice(0, 6);
      const rows = await tx
        .select({ code: systemCode.code, display: systemCode.display })
        .from(systemCode)
        .where(and(eq(systemCode.systemId, set.id), ...words.map((w) => sql`${systemCode.search} like ${`%${likeText(w)}%`} escape '\\'`)))
        .orderBy(
          sql`(lower(${systemCode.code}) = ${lower}) desc`,
          sql`(lower(${systemCode.code}) like ${`${likeText(lower)}%`} escape '\\') desc`,
          sql`(lower(${systemCode.display}) like ${`${likeText(lower)}%`} escape '\\') desc`,
          sql`length(${systemCode.display})`,
          systemCode.display,
        )
        .limit(limit);
      return { set: info, rows };
    });
  }
}

@Controller('v1/loinc')
export class LoincController {
  constructor(@Inject(LoincService) private readonly svc: LoincService) {}

  @Get('lab-orders')
  @RequirePermission('config.manage', 'clinical.read')
  labOrders(@Query(new ZodValidationPipe(Query_)) q: z.infer<typeof Query_>) {
    return this.svc.searchLabOrders(q.q, q.limit);
  }
}
