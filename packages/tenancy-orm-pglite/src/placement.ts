import { Injectable } from '@spinajs/di';
import { NotSupported } from '@spinajs/exceptions';
import type { OrmDriver } from '@spinajs/orm';
import { PgliteOrmDriver } from '@spinajs/orm-pglite';
import { TenantPlacementDriver } from '@spinajs/tenancy-orm';
import { PostgresTenantPlacement } from '@spinajs/tenancy-orm-postgres';

/** Schema mode on PGlite: tenant connections are views of the one instance the base connection shares. */
@Injectable(TenantPlacementDriver)
export class PgliteTenantPlacement extends PostgresTenantPlacement {
  public supports(base: OrmDriver): boolean {
    return base instanceof PgliteOrmDriver;
  }

  public sharedSchemas(base: OrmDriver): string[] {
    const extra: unknown = base.Options.Options;
    const shared: unknown = extra !== null && typeof extra === 'object' ? Reflect.get(extra, 'Shared') : undefined;
    if (typeof shared !== 'string') {
      throw new NotSupported(`tenancy-orm-pglite: schema isolation on PGlite needs Options.Shared on connection ${base.Options.Name}: an instance of its own cannot be opened a second time (TEN006)`);
    }
    return super.sharedSchemas(base);
  }
}
