import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import type { IDriverOptions, OrmDriver } from '@spinajs/orm';
import { PostgresOrmDriver } from '@spinajs/orm-postgres';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';
import { TenantPlacementDriver } from '@spinajs/tenancy-orm';

import { PostgresTenantPlacement } from '../src/index.js';

// Driver objects that never connect.
const postgres = async (options?: Record<string, unknown>): Promise<OrmDriver> => await DI.child().resolve<PostgresOrmDriver>(PostgresOrmDriver, [{ Name: 'pg', Driver: 'orm-driver-postgres', Options: options }]);
const sqlite = async (): Promise<OrmDriver> => await DI.child().resolve<SqliteOrmDriver>(SqliteOrmDriver, [{ Name: 'lite', Driver: 'orm-driver-sqlite', Filename: ':memory:' }]);

describe('PostgresTenantPlacement', () => {
  const placement = new PostgresTenantPlacement();

  it('is registered as a TenantPlacementDriver on import', () => {
    const all: unknown = DI.resolve(Array.ofType(TenantPlacementDriver));
    const drivers: unknown[] = Array.isArray(all) ? all : [];

    expect(drivers.some((driver) => driver instanceof PostgresTenantPlacement)).to.equal(true);
  });

  it('supports a PostgreSQL connection and no other', async () => {
    expect(placement.supports(await postgres())).to.equal(true);
    expect(placement.supports(await sqlite())).to.equal(false);
  });

  it('reads the shared schemas from Options.Schema, public when it names none', async () => {
    expect(placement.sharedSchemas(await postgres())).to.deep.equal(['public']);
    expect(placement.sharedSchemas(await postgres({ Schema: 'app' }))).to.deep.equal(['app']);
    expect(placement.sharedSchemas(await postgres({ Schema: ['app', 'public'] }))).to.deep.equal(['app', 'public']);
  });

  it('writes the schemas as the search path list and keeps the other options', () => {
    const options: IDriverOptions = { Name: 'pg@acme', Driver: 'orm-driver-postgres', Options: { Schema: 'app', Ssl: true } };

    const placed = placement.withSchemas(options, ['t_acme', 'app']);

    expect(placed.Name).to.equal('pg@acme');
    expect(placed.Options).to.deep.equal({ Schema: ['t_acme', 'app'], Ssl: true });
    expect(options.Options).to.deep.equal({ Schema: 'app', Ssl: true });
  });
});
