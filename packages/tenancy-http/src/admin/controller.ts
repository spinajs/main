import { AuthzAdminFailure, GLOBAL } from '@spinajs/authz';
import type { Principal } from '@spinajs/authz';
import { Access, CurrentPrincipal, fromParam, typedExtractor } from '@spinajs/authz-http';
import { Autoinject, Injectable } from '@spinajs/di';
import { BadRequestResponse, BaseController, BasePath, Body, Conflict, Created, Del, ForbiddenResponse, Get, NotFound, Ok, Param, Post, Put, Query } from '@spinajs/http';
import type { Response } from '@spinajs/http';
import { TENANT_ENTER, TENANT_MEMBERS_ADD, TENANT_MEMBERS_REMOVE, TENANT_SETTINGS_MANAGE, TENANT_TYPE } from '@spinajs/tenancy-orm/authz';

import { NoTenant } from '../decorators.js';
import { AddTenantMemberBody, CreateTenantBody, DeleteTenantBody, ExportTenantBody, SetTenantDomainsBody, SetTenantSettingBody, SuspendTenantBody, textSchema } from './bodies.js';
import { TENANT_CREATE, TENANT_DELETE, TENANT_EXPORT, TENANT_MIGRATE, TENANT_READ, TENANT_RESUME, TENANT_SUSPEND } from './names.js';
import { TenantAdminService, TenantStateConflict } from './service.js';

const inTenant = { resource: fromParam('tenant', TENANT_TYPE) };

// A platform action is checked at $global, by name. Without a resource, @Access checks the type-level ref
// { type: 'tenant' }, which a role held at any one tenant satisfies: the holder of tenant:delete at tenant:acme could
// then delete every other tenant.
const platform = { resource: typedExtractor(GLOBAL.type, () => GLOBAL) };

// The AuthzAdmin codes answer as on authz-http-admin's and teams-http's routes.
const REFUSED = new Set(['forbidden', 'escalation', 'last_holder', 'self_lockout', 'protected_role']);

/** Answers a refusal the client caused; anything else stays a server error. */
async function answered(route: () => Promise<Response>): Promise<Response> {
  try {
    return await route();
  } catch (e) {
    if (e instanceof TenantStateConflict) return new Conflict({ error: { code: 'conflict', message: e.message } });
    if (!(e instanceof AuthzAdminFailure)) throw e;
    const body = { error: { code: e.code, message: e.message, ...(e.field === undefined ? {} : { field: e.field }) } };
    if (REFUSED.has(e.code)) return new ForbiddenResponse(body);
    if (e.code === 'not_found') return new NotFound(body);
    if (e.code === 'conflict') return new Conflict(body);
    return new BadRequestResponse(body);
  }
}

/** The admin routes of the tenant lifecycle; mounted by importing `@spinajs/tenancy-http/admin`. */
@NoTenant()
@BasePath('tenants')
@Injectable(BaseController)
export class TenantsAdmin extends BaseController {
  @Autoinject(TenantAdminService)
  protected Admin: TenantAdminService;

  @Get('/')
  @Access(TENANT_READ, platform)
  public async list(@Query() after?: string, @Query() limit?: number) {
    return new Ok(await this.Admin.list(after ?? '', limit ?? 50));
  }

  // Either permission passes. No tenant role grants tenant:read, so it is held at $global, which every check at a
  // tenant also walks: the platform reads any tenant without entering it.
  @Get(':tenant')
  @Access([TENANT_ENTER, TENANT_READ], inTenant)
  public async get(@CurrentPrincipal() caller: Principal, @Param() tenant: string) {
    return new Ok(await this.Admin.read(caller, tenant));
  }

  @Post('/')
  @Access(TENANT_CREATE, platform)
  public async create(@Body() body: CreateTenantBody) {
    return new Created(await this.Admin.create(body));
  }

  @Post(':tenant/suspend')
  @Access(TENANT_SUSPEND, platform)
  public async suspend(@Param() tenant: string, @Body() body: SuspendTenantBody) {
    return new Ok(await this.Admin.suspend(tenant, body));
  }

  @Post(':tenant/resume')
  @Access(TENANT_RESUME, platform)
  public async resume(@Param() tenant: string) {
    return answered(async () => new Ok(await this.Admin.resume(tenant)));
  }

  @Post(':tenant/migrate')
  @Access(TENANT_MIGRATE, platform)
  public async migrate(@Param() tenant: string) {
    return new Ok(await this.Admin.migrate(tenant));
  }

  @Post(':tenant/export')
  @Access(TENANT_EXPORT, platform)
  public async export(@Param() tenant: string, @Body() body: ExportTenantBody) {
    return new Ok(await this.Admin.export(tenant, body));
  }

  @Post(':tenant/delete')
  @Access(TENANT_DELETE, platform)
  public async remove(@Param() tenant: string, @Body() body: DeleteTenantBody) {
    return answered(async () => {
      await this.Admin.delete(tenant, body);
      return new Ok({ tenant, state: 'deleted' });
    });
  }

  // Host names are the platform's to hand out: a tenant admin who set its own could claim the platform's host.
  @Put(':tenant/domains')
  @Access(TENANT_SETTINGS_MANAGE, platform)
  public async setDomains(@Param() tenant: string, @Body() body: SetTenantDomainsBody) {
    return new Ok(await this.Admin.setDomains(tenant, body));
  }

  @Put(':tenant/settings')
  @Access(TENANT_SETTINGS_MANAGE, inTenant)
  public async setSetting(@Param() tenant: string, @Body() body: SetTenantSettingBody) {
    return new Ok(await this.Admin.setSetting(tenant, body));
  }

  @Del(':tenant/settings')
  @Access(TENANT_SETTINGS_MANAGE, inTenant)
  public async unsetSetting(@Param() tenant: string, @Query(textSchema(), { required: true }) path: string) {
    return new Ok(await this.Admin.unsetSetting(tenant, path));
  }

  @Post(':tenant/members')
  @Access(TENANT_MEMBERS_ADD, inTenant)
  public async addMember(@CurrentPrincipal() caller: Principal, @Param() tenant: string, @Body() body: AddTenantMemberBody) {
    return answered(async () => {
      await this.Admin.addMember(caller, tenant, body);
      return new Created({ tenant });
    });
  }

  @Del(':tenant/members/:type/:member')
  @Access(TENANT_MEMBERS_REMOVE, inTenant)
  public async removeMember(@CurrentPrincipal() caller: Principal, @Param() tenant: string, @Param() type: string, @Param() member: string) {
    return answered(async () => {
      await this.Admin.removeMember(caller, tenant, type, member);
      return new Ok({ tenant });
    });
  }
}
