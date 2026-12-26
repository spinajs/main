import 'mocha';
import { expect } from 'chai';
import { InvalidConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import shipped from '../src/config/tenancy-orm.js';
import {
  TENANCY_LIFECYCLE_CONFIGURATION_SCHEMA,
  TENANCY_MIGRATIONS_CONFIGURATION_SCHEMA,
  TENANCY_ORM_CONFIGURATION_SCHEMA,
  TenancyLifecycleBootstrapper,
  TenancyMigrationsConfigBootstrapper,
  TenancyOrmConfigBootstrapper,
} from '../src/index.js';

const ORM_DEFAULTS = { isolation: 'row', column: 'tenant_id', rls: false, maxOpenPlacements: 200, idleCloseMs: 300000, pool: { Min: 0, Max: 2, IdleTimeout: 10000 } };

describe('tenancy-orm configuration defaults', () => {
  let app: TestApp | undefined;

  afterEach(async () => {
    await app?.dispose();
    app = undefined;
  });

  const boot = async (tenancy: Record<string, unknown>): Promise<TestApp> => (app = await createTestApp({ bootstrap: false, config: { tenancy } }));

  it('of tenancy.orm, tenancy.lifecycle and tenancy.migrations come from the schemas', async () => {
    const booted = await boot({});
    expect(booted.config.get('tenancy.orm')).to.deep.eq(ORM_DEFAULTS);
    expect(booted.config.get('tenancy.lifecycle')).to.deep.eq({ drainMs: 900000 });
    expect(booted.config.get('tenancy.migrations')).to.deep.eq({ onPending: 'reject', concurrency: 4 });
  });

  it('of tenancy.orm are in the package config too', () => {
    expect(shipped.tenancy.orm).to.deep.eq(ORM_DEFAULTS);
  });

  it('fills the pool keys a partial tenancy.orm.pool leaves out', async () => {
    const booted = await boot({ orm: { pool: { Max: 8, AcquireTimeout: 500 } } });
    expect(booted.config.get('tenancy.orm.pool')).to.deep.eq({ Min: 0, Max: 8, IdleTimeout: 10000, AcquireTimeout: 500 });
  });

  it('refuses out-of-range placement and migration settings at boot', async () => {
    for (const tenancy of [{ orm: { maxOpenPlacements: 0 } }, { orm: { idleCloseMs: -1 } }, { orm: { pool: { Max: 0 } } }, { migrations: { concurrency: 0 } }, { migrations: { onPending: 'wait' } }, { lifecycle: { drainMs: -1 } }]) {
      let error: unknown;
      try {
        await boot(tenancy);
      } catch (e) {
        error = e;
      }
      expect(error, JSON.stringify(tenancy)).to.be.instanceOf(InvalidConfiguration);
    }
  });
});

describe('tenancy-orm schema bootstrappers', () => {
  const schemas = (): object[] => DI.get(Array.ofType<object>('__configurationSchema__')) ?? [];
  let saved: object[] = [];

  beforeEach(() => {
    saved = [...schemas()];
  });

  afterEach(() => {
    DI.uncache('__configurationSchema__');
    for (const other of saved) DI.register(other).asValue('__configurationSchema__');
  });

  it('register the three schemas again after the cache lost the registrations made at import', () => {
    const all = [TENANCY_ORM_CONFIGURATION_SCHEMA, TENANCY_LIFECYCLE_CONFIGURATION_SCHEMA, TENANCY_MIGRATIONS_CONFIGURATION_SCHEMA];
    DI.uncache('__configurationSchema__');
    for (const schema of all) expect(schemas()).to.not.include(schema);
    new TenancyOrmConfigBootstrapper().bootstrap();
    new TenancyLifecycleBootstrapper().bootstrap();
    new TenancyMigrationsConfigBootstrapper().bootstrap();
    for (const schema of all) expect(schemas()).to.include(schema);
  });
});
