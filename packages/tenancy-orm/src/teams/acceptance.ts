import { SYSTEM, runWithPrincipal } from '@spinajs/authz';
import { DI, Injectable } from '@spinajs/di';
import { TenantUnavailable, admitTenant, currentTenant, runAcrossTenants, runInTenant } from '@spinajs/tenancy';
import { InvitationAcceptance, InvitationRefused, TeamInvitation } from '@spinajs/teams';

import { TenantModels } from '../tenant-models.js';

const ACROSS_REASON = 'an invitation is found by its token hash before its tenant is known';

async function tenantOfInvitation(tokenHash: string): Promise<string | undefined> {
  const column = DI.resolve(TenantModels).of(TeamInvitation)?.column;
  const row = await TeamInvitation.where('token_hash', tokenHash).first();
  const tenant: unknown = row === undefined || column === undefined ? undefined : Reflect.get(row, column);
  return typeof tenant === 'string' && tenant !== '' ? tenant : undefined;
}

/** The registry's state check of `admitTenant` without a principal: the newcomer is no member yet, the token admits. */
async function requireActive(tenant: string): Promise<void> {
  try {
    await admitTenant(tenant);
  } catch (e) {
    // The newcomer learns nothing about the tenant: a suspended or deleting tenant's invitation is as unknown as a wrong token.
    if (e instanceof TenantUnavailable) throw new InvitationRefused('unknown');
    throw e;
  }
}

/**
 * A newcomer accepts with the token alone: outside a tenant scope the invitation is looked up by its hash across all
 * tenants, and the acceptance runs inside the invitation's tenant once the registry says it is active. Inside a tenant
 * scope nothing changes.
 */
@Injectable(InvitationAcceptance)
export class TenantInvitationAcceptance extends InvitationAcceptance {
  public async within<T>(tokenHash: string, accept: () => Promise<T>): Promise<T> {
    if (currentTenant() !== undefined) return accept();
    const tenant = await runAcrossTenants(ACROSS_REASON, () => runWithPrincipal(SYSTEM, () => tenantOfInvitation(tokenHash)));
    if (tenant === undefined) throw new InvitationRefused('unknown');
    await requireActive(tenant);
    return runInTenant(tenant, accept);
  }
}
