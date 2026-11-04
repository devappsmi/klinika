import { Controller, Get, Inject } from '@nestjs/common';
import { TenantDb } from '../../db/tenant-db.js';
import { Public } from '../../tenant/scope.decorator.js';

@Controller('health')
export class HealthController {
  constructor(@Inject(TenantDb) private readonly db: TenantDb) {}

  /** Liveness + DB reachability. Deploy health checks (FR-CLD-008) use /health/ready. */
  @Public()
  @Get()
  live(): { status: 'ok'; service: string; time: string } {
    return { status: 'ok', service: 'ucms-api', time: new Date().toISOString() };
  }

  @Public()
  @Get('ready')
  async ready(): Promise<{ status: 'ok' | 'degraded'; db: boolean }> {
    let db = false;
    try {
      db = await this.db.ping();
    } catch {
      db = false;
    }
    return { status: db ? 'ok' : 'degraded', db };
  }
}
