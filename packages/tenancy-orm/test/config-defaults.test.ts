import 'mocha';
import { expect } from 'chai';
import { InvalidConfiguration } from '@spinajs/configuration';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import shipped from '../src/config/tenancy-orm.js';
import '../src/index.js';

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
