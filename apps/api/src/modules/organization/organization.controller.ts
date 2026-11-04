import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { RequirePermission } from '../../authz/require-permission.decorator.js';
import { PlatformScope } from '../../tenant/scope.decorator.js';
import { CurrentPlatformActor, PlatformAccess, type PlatformActor } from '../../platform/platform-access.js';
import {
  CreateSiteSchema,
  ProvisionOrganizationSchema,
  UpdateOrganizationSchema,
  UpdateSiteSchema,
  type CreateSiteDto,
  type ProvisionOrganizationDto,
  type UpdateOrganizationDto,
  type UpdateSiteDto,
} from './organization.dto.js';
import { OrganizationService } from './organization.service.js';

/** Tenant-scoped: the caller's own organization (FR-ADM-001 slice for WS-1). */
@Controller('v1/organization')
export class OrganizationController {
  constructor(@Inject(OrganizationService) private readonly svc: OrganizationService) {}

  @Get()
  @RequirePermission('organization.read')
  get() {
    return this.svc.getCurrent();
  }

  @Patch()
  @RequirePermission('organization.manage')
  update(@Body(new ZodValidationPipe(UpdateOrganizationSchema)) dto: UpdateOrganizationDto) {
    return this.svc.updateCurrent(dto);
  }
}

@Controller('v1/sites')
export class SiteController {
  constructor(@Inject(OrganizationService) private readonly svc: OrganizationService) {}

  @Get()
  @RequirePermission('sites.read')
  list() {
    return this.svc.listSites();
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('sites.manage')
  create(@Body(new ZodValidationPipe(CreateSiteSchema)) dto: CreateSiteDto) {
    return this.svc.createSite(dto);
  }

  @Patch(':id')
  @RequirePermission('sites.manage')
  update(@Param('id', new ZodValidationPipe(z.string().uuid())) id: string, @Body(new ZodValidationPipe(UpdateSiteSchema)) dto: UpdateSiteDto) {
    return this.svc.updateSite(id, dto);
  }
}

@Controller('v1/entitlements')
export class EntitlementController {
  constructor(@Inject(OrganizationService) private readonly svc: OrganizationService) {}

  @Get()
  @RequirePermission('entitlements.read')
  list() {
    return this.svc.listEntitlements();
  }
}

/** Platform-scoped: Syntechmi operations. WS-5 sign-up will be the normal caller. */
@Controller('v1/platform/organizations')
export class PlatformOrganizationController {
  constructor(@Inject(OrganizationService) private readonly svc: OrganizationService) {}

  @PlatformScope()
  @PlatformAccess({ role: 'admin' })
  @Post()
  @HttpCode(201)
  provision(@Body(new ZodValidationPipe(ProvisionOrganizationSchema)) dto: ProvisionOrganizationDto, @Req() req: FastifyRequest, @CurrentPlatformActor() actor: PlatformActor) {
    return this.svc.provision(dto, { type: 'platform', label: actor.kind === 'staff' ? actor.email : 'platform-api', platformUserId: actor.kind === 'staff' ? actor.staffId : null, ip: req.ip, requestId: String(req.id) });
  }
}
