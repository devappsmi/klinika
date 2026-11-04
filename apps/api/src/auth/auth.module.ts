import { Module } from '@nestjs/common';
import { TenantModule } from '../tenant/tenant.module.js';
import { AuthRateLimitGuard } from './auth-rate-limit.guard.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { MailerService } from './mailer.service.js';
import { PasswordService } from './password.service.js';
import { RateLimiter } from './rate-limiter.js';

@Module({
  imports: [TenantModule],
  controllers: [AuthController],
  providers: [AuthService, PasswordService, MailerService, RateLimiter, AuthRateLimitGuard],
  exports: [AuthService, PasswordService, MailerService, RateLimiter],
})
export class AuthModule {}
