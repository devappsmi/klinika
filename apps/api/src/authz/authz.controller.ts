import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Param, Patch, Post } from '@nestjs/common';
import { z } from 'zod';
import { EmailSchema } from '../auth/auth.dto.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { RequirePermission } from './require-permission.decorator.js';
import { RolesService } from './roles.service.js';
import { UsersService } from './users.service.js';

const Uuid = z.string().uuid();
const Assignment = z.object({ roleId: Uuid, siteId: Uuid.nullable().default(null) });
const CreateUserSchema = z.object({ email: EmailSchema, displayName: z.string().trim().min(1).max(200), roleIds: z.array(Uuid).max(20).optional(), assignments: z.array(Assignment).max(40).optional() });
const UpdateUserSchema = z
  .object({ displayName: z.string().trim().min(1).max(200).optional(), status: z.enum(['active', 'disabled']).optional(), roleIds: z.array(Uuid).max(20).optional(), assignments: z.array(Assignment).max(40).optional() })
  .refine((v) => Object.keys(v).length > 0, 'nothing to update');

const RoleKey = z.string().regex(/^[a-z][a-z0-9_]{1,40}$/);
const PermissionList = z.array(z.string().max(80)).max(200);
const Limits = { mfaRequired: z.boolean().optional(), sessionIdleMinutes: z.number().int().min(5).max(1440).optional(), sessionMaxHours: z.number().int().min(1).max(168).optional() };
const CreateRoleSchema = z.object({ key: RoleKey, name: z.string().trim().min(1).max(100), description: z.string().max(500).optional(), copyFromRoleId: Uuid.optional(), permissions: PermissionList.optional(), ...Limits });
const UpdateRoleSchema = z
  .object({ name: z.string().trim().min(1).max(100).optional(), description: z.string().max(500).nullable().optional(), permissions: PermissionList.optional(), ...Limits })
  .refine((v) => Object.keys(v).length > 0, 'nothing to update');

@Controller('v1/users')
export class UsersController {
  constructor(@Inject(UsersService) private readonly users: UsersService) {}

  @Get()
  @RequirePermission('users.read', 'users.manage')
  list() {
    return this.users.list();
  }

  @Get(':id')
  @RequirePermission('users.read', 'users.manage')
  get(@Param('id', new ZodValidationPipe(Uuid)) id: string) {
    return this.users.get(id);
  }

  @Post()
  @HttpCode(201)
  @Header('cache-control', 'no-store')
  @RequirePermission('users.manage')
  create(@Body(new ZodValidationPipe(CreateUserSchema)) dto: z.infer<typeof CreateUserSchema>) {
    return this.users.create(dto);
  }

  @Patch(':id')
  @RequirePermission('users.manage')
  update(@Param('id', new ZodValidationPipe(Uuid)) id: string, @Body(new ZodValidationPipe(UpdateUserSchema)) dto: z.infer<typeof UpdateUserSchema>) {
    return this.users.update(id, dto);
  }

  @Post(':id/mfa/reset')
  @HttpCode(204)
  @RequirePermission('users.manage')
  async resetMfa(@Param('id', new ZodValidationPipe(Uuid)) id: string) {
    await this.users.resetMfa(id);
  }

  /** The temporary password is in this response and nowhere else: the administrator hands it to the user. */
  @Post(':id/password/reset')
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  @RequirePermission('users.manage')
  resetPassword(@Param('id', new ZodValidationPipe(Uuid)) id: string) {
    return this.users.resetPassword(id);
  }

  @Post(':id/unlock')
  @HttpCode(204)
  @RequirePermission('users.manage')
  async unlock(@Param('id', new ZodValidationPipe(Uuid)) id: string) {
    await this.users.unlock(id);
  }

  @Delete(':id/sessions')
  @RequirePermission('sessions.revoke')
  revokeSessions(@Param('id', new ZodValidationPipe(Uuid)) id: string) {
    return this.users.revokeSessions(id);
  }
}

@Controller('v1/roles')
export class RolesController {
  constructor(@Inject(RolesService) private readonly roles: RolesService) {}

  @Get('catalog')
  @RequirePermission('roles.read', 'roles.manage')
  catalog() {
    return this.roles.catalog();
  }

  @Get()
  @RequirePermission('roles.read', 'roles.manage', 'users.manage')
  list() {
    return this.roles.list();
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('roles.manage')
  create(@Body(new ZodValidationPipe(CreateRoleSchema)) dto: z.infer<typeof CreateRoleSchema>) {
    return this.roles.create(dto);
  }

  @Patch(':id')
  @RequirePermission('roles.manage')
  update(@Param('id', new ZodValidationPipe(Uuid)) id: string, @Body(new ZodValidationPipe(UpdateRoleSchema)) dto: z.infer<typeof UpdateRoleSchema>) {
    return this.roles.update(id, dto);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('roles.manage')
  async remove(@Param('id', new ZodValidationPipe(Uuid)) id: string) {
    await this.roles.remove(id);
  }
}
