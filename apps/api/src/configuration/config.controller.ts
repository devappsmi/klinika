import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { RequirePermission } from '../authz/require-permission.decorator.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { ConfigService } from './config.service.js';

const Uuid = z.string().uuid();
const KeySchema = z.string().regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/);
const ReadQuery = z.object({ asOf: z.coerce.date().optional(), siteId: Uuid.optional() });
const HistoryQuery = z.object({ siteId: Uuid.optional() });
const SetSchema = z.object({
  value: z.unknown(),
  siteId: Uuid.nullable().optional(),
  effectiveFrom: z.coerce.date().optional(),
  note: z.string().trim().max(500).optional(),
});

/**
 * Configuration API (FR-ADM-006, FR-ADM-017). Reads take `asOf` so any screen or document
 * can ask "what applied on that date"; writes are effective-dated and audited.
 */
@Controller('v1/config')
export class ConfigController {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  @Get('catalog')
  @RequirePermission('config.read', 'config.manage')
  catalog() {
    return this.config.catalog();
  }

  @Get()
  @RequirePermission('config.read', 'config.manage')
  effective(@Query(new ZodValidationPipe(ReadQuery)) q: z.infer<typeof ReadQuery>) {
    return this.config.effective(q);
  }

  /** Any signed-in user needs the formatting bundle to render dates/money (FR-LOC-002). */
  @Get('localization')
  @RequirePermission('organization.read')
  localization(@Query(new ZodValidationPipe(ReadQuery)) q: z.infer<typeof ReadQuery>) {
    return this.config.localization(q);
  }

  @Get(':key/history')
  @RequirePermission('config.read', 'config.manage')
  history(@Param('key', new ZodValidationPipe(KeySchema)) key: string, @Query(new ZodValidationPipe(HistoryQuery)) q: z.infer<typeof HistoryQuery>) {
    return this.config.history(key, q.siteId ?? null);
  }

  @Put(':key')
  @RequirePermission('config.manage')
  set(@Param('key', new ZodValidationPipe(KeySchema)) key: string, @Body(new ZodValidationPipe(SetSchema)) dto: z.infer<typeof SetSchema>) {
    return this.config.set({ key, value: dto.value, siteId: dto.siteId ?? null, effectiveFrom: dto.effectiveFrom, note: dto.note });
  }

  @Delete('scheduled/:id')
  @HttpCode(204)
  @RequirePermission('config.manage')
  async cancel(@Param('id', new ZodValidationPipe(Uuid)) id: string) {
    await this.config.cancelScheduled(id);
  }
}
