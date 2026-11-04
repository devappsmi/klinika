import { Global, Module } from '@nestjs/common';
import { getEnv } from '../config/env.js';
import { TenantContext } from '../tenant/tenant-context.js';
import { DB_POOL, DRIZZLE } from './db.tokens.js';
import { createDb, createPool } from './pool.js';
import { TenantDb } from './tenant-db.js';

@Global()
@Module({
  providers: [
    {
      provide: DB_POOL,
      useFactory: () => createPool(getEnv().DATABASE_URL),
    },
    {
      provide: DRIZZLE,
      inject: [DB_POOL],
      useFactory: createDb,
    },
    TenantContext,
    TenantDb,
  ],
  exports: [TenantContext, TenantDb],
})
export class DbModule {}
