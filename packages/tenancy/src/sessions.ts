import { SessionIssuer } from '@spinajs/authn/contracts';
import { DI, Injectable } from '@spinajs/di';

import { TenantDataPart, assertDeletingTenant } from './lifecycle.js';
import type { TenantDataPartContext } from './lifecycle.js';

/**
 * Ends the sessions bound to a deleted tenant, first of every part: a session is read from its store on each request,
 * so they stop at once on every process. When the store fails, the deletion stops here.
 */
@Injectable(TenantDataPart)
export class TenantSessionsPart extends TenantDataPart {
  public readonly name = 'sessions';

  public readonly order = 10;

  public readonly module = '@spinajs/tenancy/sessions';

  public async purge(context: TenantDataPartContext): Promise<void> {
    await this.sweep(context);
  }

  public override async sweep(context: TenantDataPartContext): Promise<number> {
    assertDeletingTenant(context, 'the sessions');
    // checked: without a session package, DI would build the abstract class
    const issuer = await DI.resolve(SessionIssuer, true);
    return issuer.revokeTenant(context.tenant.id);
  }
}
