import { Controller, Get, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { z } from 'zod';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { RequirePermission } from '../../authz/require-permission.decorator.js';
import { ONBOARDING_STEPS, OnboardingService, type OnboardingStep } from './onboarding.service.js';

@Controller('v1/onboarding')
export class OnboardingController {
  constructor(@Inject(OnboardingService) private readonly svc: OnboardingService) {}

  /** Everyone in the clinic may see whether setup is finished (non-admins see a notice). */
  @Get()
  @RequirePermission('organization.read')
  get() {
    return this.svc.get();
  }

  @Post('steps/:step/complete')
  @HttpCode(200)
  @RequirePermission('organization.manage')
  complete(@Param('step', new ZodValidationPipe(z.enum(ONBOARDING_STEPS))) step: OnboardingStep) {
    return this.svc.complete(step);
  }
}
