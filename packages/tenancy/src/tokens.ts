import { TokenService } from '@spinajs/authn/contracts';
import type { AuthnContext, PrincipalRef } from '@spinajs/authn/contracts';
import { DI, Injectable } from '@spinajs/di';
import { NotSupported } from '@spinajs/exceptions';

import { TenantDataPart, assertDeletingTenant } from './lifecycle.js';
import type { TenantDataPartContext } from './lifecycle.js';

/** Outside the TokenService contract: `DbTokenService` of `@spinajs/authn-token` has it. */
interface TenantTokenRevoker {
  revokeTenant(tenant: string, ctx: AuthnContext, opts?: { readonly actor?: PrincipalRef }): Promise<number>;
}

const revokesTenant = (service: TokenService): service is TokenService & TenantTokenRevoker => typeof Reflect.get(service, 'revokeTenant') === 'function';

const TENANCY_ACTOR: PrincipalRef = Object.freeze({ type: 'system', id: 'tenancy' });

/**
 * Revokes the API tokens bound to a deleted tenant, right after its sessions. A token service that cannot revoke by
 * tenant rejects, and the deletion stops here.
 */
@Injectable(TenantDataPart)
export class TenantTokensPart extends TenantDataPart {
  public readonly name = 'tokens';

  public readonly order = 15;

  public readonly module = '@spinajs/tenancy/tokens';

  public async purge(context: TenantDataPartContext): Promise<void> {
    await this.sweep(context);
  }

  public override async sweep(context: TenantDataPartContext): Promise<number> {
    assertDeletingTenant(context, 'the tokens');
    const tokens = await DI.resolve(TokenService);
    if (!revokesTenant(tokens)) {
      throw new NotSupported(`tenancy: ${tokens.constructor.name} cannot revoke the tokens of tenant "${context.tenant.id}"`);
    }
    return tokens.revokeTenant(context.tenant.id, { now: new Date(), purpose: 'request' }, { actor: TENANCY_ACTOR });
  }
}
