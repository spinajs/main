import { DI, Injectable } from '@spinajs/di';
import { IdempotencyService } from '@spinajs/idempotency';

import { TenantDataPart, assertDeletingTenant } from './lifecycle.js';
import type { TenantDataPartContext } from './lifecycle.js';

/** The idempotency records claimed in a deleted tenant, stored replies included, go with it. */
@Injectable(TenantDataPart)
export class TenantIdempotencyPart extends TenantDataPart {
  public readonly name = 'idempotency';

  public readonly order = 910;

  public readonly module = '@spinajs/tenancy/idempotency';

  public async purge(context: TenantDataPartContext): Promise<void> {
    await this.sweep(context);
  }

  public override async sweep(context: TenantDataPartContext): Promise<number> {
    assertDeletingTenant(context, 'the idempotency records');
    const service = await DI.resolve(IdempotencyService);
    return service.forgetTenant(context.tenant.id);
  }
}
