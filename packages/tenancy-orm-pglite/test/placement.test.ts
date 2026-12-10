import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { NotSupported } from '@spinajs/exceptions';
import type { OrmDriver } from '@spinajs/orm';
import { PgliteOrmDriver } from '@spinajs/orm-pglite';
import { PostgresOrmDriver } from '@spinajs/orm-postgres';
import { TenantPlacementDriver } from '@spinajs/tenancy-orm';
import { PostgresTenantPlacement } from '@spinajs/tenancy-orm-postgres';

import { PgliteTenantPlacement } from '../src/index.js';

// Driver objects that never connect.
const pglite = async (options?: Record<string, unknown>): Promise<OrmDriver> => await DI.child().resolve<PgliteOrmDriver>(PgliteOrmDriver, [{ Name: 'lite', Driver: 'orm-driver-pglite', Options: options }]);
const postgres = async (): Promise<OrmDriver> => await DI.child().resolve<PostgresOrmDriver>(PostgresOrmDriver, [{ Name: 'pg', Driver: 'orm-driver-postgres' }]);

describe('PgliteTenantPlacement', () => {
  const placement = new PgliteTenantPlacement();

  it('is registered as a TenantPlacementDriver on import, beside the PostgreSQL one', () => {
    const all: unknown = DI.resolve(Array.ofType(TenantPlacementDriver));
    const drivers: unknown[] = Array.isArray(all) ? all : [];

    expect(drivers.some((driver) => driver instanceof PgliteTenantPlacement)).to.equal(true);
    expect(drivers.some((driver) => driver instanceof PostgresTenantPlacement && !(driver instanceof PgliteTenantPlacement))).to.equal(true);
  });

  it('supports a PGlite connection, which the PostgreSQL driver leaves to it', async () => {
    expect(placement.supports(await pglite({ Shared: 'one' }))).to.equal(true);
    expect(placement.supports(await postgres())).to.equal(false);
    expect(new PostgresTenantPlacement().supports(await pglite({ Shared: 'one' }))).to.equal(false);
  });

  it('refuses a connection without Options.Shared (TEN006)', async () => {
    const own = await pglite();

    expect(() => placement.sharedSchemas(own)).to.throw(NotSupported, 'needs Options.Shared on connection lite');
    expect(() => placement.sharedSchemas(own)).to.throw(NotSupported, 'TEN006');
  });

  it('reads the shared schemas as the PostgreSQL driver does', async () => {
    expect(placement.sharedSchemas(await pglite({ Shared: 'one' }))).to.deep.equal(['public']);
    expect(placement.sharedSchemas(await pglite({ Shared: 'one', Schema: ['app', 'public'] }))).to.deep.equal(['app', 'public']);
  });
});
