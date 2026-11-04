import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { getEnv } from '../config/env.js';
import { SignupService } from './signup.service.js';

/** Periodic sign-up cleanup (hph AC-5). Every replica may run it; an advisory lock makes one win. */
@Injectable()
export class SignupMaintenance implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('signup');
  private timer?: NodeJS.Timeout;

  constructor(@Inject(SignupService) private readonly svc: SignupService) {}

  onModuleInit(): void {
    const every = getEnv().MAINTENANCE_INTERVAL_SECONDS;
    if (every > 0) this.timer = setInterval(() => void this.tick(), every * 1000).unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async tick(): Promise<void> {
    try {
      const r = await this.svc.runMaintenance();
      if (r.purgedUnverified || r.purgedRejected) this.log.log({ event: 'signup.purged', ...r }, 'Sign-up maintenance');
    } catch (e) {
      this.log.error({ event: 'signup.maintenance_failed' }, (e as Error).message);
    }
  }
}
