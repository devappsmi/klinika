import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { AuthenticatedOnly, RequirePermission } from '../authz/require-permission.decorator.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { TenantDb } from '../db/tenant-db.js';
import { inAppNotification } from '../db/schema.js';
import { TenantContext } from '../tenant/tenant-context.js';
import { BREAK_GLASS_MAX_MINUTES, BreakGlassService } from './breakglass.service.js';

const StartSchema = z.object({
  reason: z.string().trim().min(10, 'Give a reason of at least 10 characters').max(1000),
  minutes: z.number().int().min(5).max(BREAK_GLASS_MAX_MINUTES).optional(),
  scope: z.record(z.unknown()).optional(),
});
const ListSchema = z.object({ activeOnly: z.coerce.boolean().optional(), limit: z.coerce.number().int().min(1).max(200).optional() });
const Uuid = z.string().uuid();

@Controller('v1/break-glass')
export class BreakGlassController {
  constructor(@Inject(BreakGlassService) private readonly svc: BreakGlassService) {}

  /** Clinicians with breakglass.use start their own emergency session. */
  @Post()
  @HttpCode(201)
  @RequirePermission('breakglass.use')
  start(@Body(new ZodValidationPipe(StartSchema)) dto: z.infer<typeof StartSchema>) {
    return this.svc.start(dto);
  }

  @Get('mine')
  @RequirePermission('breakglass.use')
  async mine() {
    return (await this.svc.mine()) ?? null;
  }

  /** End own active session. */
  @Delete('mine')
  @RequirePermission('breakglass.use')
  endMine() {
    return this.svc.end();
  }

  /** Reviewers (Clinic Admin, Manager) see all sessions and may end any. */
  @Get()
  @RequirePermission('breakglass.review')
  list(@Query(new ZodValidationPipe(ListSchema)) q: z.infer<typeof ListSchema>) {
    return this.svc.list(q);
  }

  @Delete(':id')
  @RequirePermission('breakglass.review')
  end(@Param('id', new ZodValidationPipe(Uuid)) id: string) {
    return this.svc.end(id);
  }
}

/** FR-NTF-001 minimal: the signed-in user's own in-app notifications. */
@Controller('v1/notifications')
export class NotificationsController {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(TenantContext) private readonly ctx: TenantContext,
  ) {}

  @Get()
  @AuthenticatedOnly()
  list(@Query('unreadOnly') unreadOnly?: string) {
    const p = this.ctx.requirePrincipal();
    return this.db.withTenant((tx) =>
      tx
        .select()
        .from(inAppNotification)
        .where(and(eq(inAppNotification.recipientUserId, p.userId), ...(unreadOnly === 'true' ? [isNull(inAppNotification.readAt)] : [])))
        .orderBy(desc(inAppNotification.createdAt))
        .limit(100),
    );
  }

  @Patch(':id/read')
  @AuthenticatedOnly()
  markRead(@Param('id', new ZodValidationPipe(Uuid)) id: string) {
    const p = this.ctx.requirePrincipal();
    return this.db.withTenant(async (tx) => {
      const rows = await tx
        .update(inAppNotification)
        .set({ readAt: sql`coalesce(${inAppNotification.readAt}, now())` })
        .where(and(eq(inAppNotification.id, id), eq(inAppNotification.recipientUserId, p.userId)))
        .returning();
      return rows[0] ?? null;
    });
  }
}
