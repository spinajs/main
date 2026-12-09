import type { ResourceRef } from '@spinajs/authz';
import { Injectable } from '@spinajs/di';
import { requireTenant } from '@spinajs/tenancy';
import { TeamRootScope } from '@spinajs/teams';

import { tenantResource } from '../authz/names.js';

/** Root teams hang under the current tenant; with no tenant scope a team operation throws TenantRequired. */
@Injectable(TeamRootScope)
export class TenantTeamRootScope extends TeamRootScope {
  public override readonly tenancy = true;

  public root(): ResourceRef {
    return tenantResource(requireTenant().id);
  }
}
