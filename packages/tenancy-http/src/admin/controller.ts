import { GLOBAL } from '@spinajs/authz';
import type { Principal } from '@spinajs/authz';
import { Access, CurrentPrincipal, fromParam, typedExtractor } from '@spinajs/authz-http';
import { DI, Injectable } from '@spinajs/di';
import { BaseController, BasePath, Body, Created, Del, Get, Ok, Param, Post, Put, Query } from '@spinajs/http';
import { TENANT_ENTER, TENANT_MEMBERS_ADD, TENANT_MEMBERS_REMOVE, TENANT_SETTINGS_MANAGE, TENANT_TYPE } from '@spinajs/tenancy-orm/authz';

import { NoTenant } from '../decorators.js';
import { TENANT_CREATE, TENANT_DELETE, TENANT_EXPORT, TENANT_MIGRATE, TENANT_READ, TENANT_RESUME, TENANT_SUSPEND } from './names.js';
import { TenantAdminService } from './service.js';

const inTenant = { resource: fromParam('tenant', TENANT_TYPE) };

// A platform action is checked at $global, by name. Without a resource, @Access checks the type-level ref
// { type: 'tenant' }, which a role held at any one tenant satisfies: the holder of tenant:delete at tenant:acme could
// then delete every other tenant.
const platform = { resource: typedExtractor(GLOBAL.type, () => GLOBAL) };

const admin = (): TenantAdminService => DI.resolve(TenantAdminService);

/** The admin routes of the tenant lifecycle; mounted by importing `@spinajs/tenancy-http/admin`. */
@NoTenant()
@BasePath('tenants')
@Injectable(BaseController)
export class TenantsAdmin extends BaseController {
  @Get('/')
  @Access(TENANT_READ, platform)
  public async list(@Query() after?: string, @Query() limit?: number) {
    return new Ok(await admin().list(after ?? '', limit ?? 50));
  }

  @Get(':tenant')
  @Access(TENANT_ENTER, inTenant)
  public async get(@Param() tenant: string) {
    return new Ok(await admin().get(tenant));
  }

  @Post('/')
  @Access(TENANT_CREATE, platform)
  public async create(@Body() body: Record<string, unknown>) {
    return new Created(await admin().create(body));
  }

  @Post(':tenant/suspend')
  @Access(TENANT_SUSPEND, platform)
  public async suspend(@Param() tenant: string, @Body() body: Record<string, unknown>) {
    return new Ok(await admin().suspend(tenant, body));
  }

  @Post(':tenant/resume')
  @Access(TENANT_RESUME, platform)
  public async resume(@Param() tenant: string) {
    return new Ok(await admin().resume(tenant));
  }

  @Post(':tenant/migrate')
  @Access(TENANT_MIGRATE, platform)
  public async migrate(@Param() tenant: string) {
    return new Ok(await admin().migrate(tenant));
  }

  @Post(':tenant/export')
  @Access(TENANT_EXPORT, platform)
  public async export(@Param() tenant: string, @Body() body: Record<string, unknown>) {
    return new Ok(await admin().export(tenant, body));
  }

  @Post(':tenant/delete')
  @Access(TENANT_DELETE, platform)
  public async remove(@Param() tenant: string, @Body() body: Record<string, unknown>) {
    await admin().delete(tenant, body);
    return new Ok({ tenant, state: 'deleted' });
  }

  // Host names are the platform's to hand out: a tenant admin who set its own could claim the platform's host.
  @Put(':tenant/domains')
  @Access(TENANT_SETTINGS_MANAGE, platform)
  public async setDomains(@Param() tenant: string, @Body() body: Record<string, unknown>) {
    return new Ok(await admin().setDomains(tenant, body));
  }

  @Put(':tenant/settings')
  @Access(TENANT_SETTINGS_MANAGE, inTenant)
  public async setSetting(@Param() tenant: string, @Body() body: Record<string, unknown>) {
    return new Ok(await admin().setSetting(tenant, body));
  }

  @Del(':tenant/settings')
  @Access(TENANT_SETTINGS_MANAGE, inTenant)
  public async unsetSetting(@Param() tenant: string, @Query() path: string) {
    return new Ok(await admin().unsetSetting(tenant, path));
  }

  @Post(':tenant/members')
  @Access(TENANT_MEMBERS_ADD, inTenant)
  public async addMember(@CurrentPrincipal() caller: Principal, @Param() tenant: string, @Body() body: Record<string, unknown>) {
    await admin().addMember(caller, tenant, body);
    return new Created({ tenant });
  }

  @Del(':tenant/members/:type/:member')
  @Access(TENANT_MEMBERS_REMOVE, inTenant)
  public async removeMember(@CurrentPrincipal() caller: Principal, @Param() tenant: string, @Param() type: string, @Param() member: string) {
    await admin().removeMember(caller, tenant, type, member);
    return new Ok({ tenant });
  }
}
