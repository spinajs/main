import 'mocha';
import { expect } from 'chai';
import { CONFIGURATION_SCHEMA, Configuration, FrameworkConfiguration, InvalidConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';

import shipped from '../src/config/session-db.js';
import { DbSessionStoreConfigBootstrapper, SESSION_DB_CONFIGURATION_SCHEMA } from '../src/index.js';

/** The configuration of `values` alone, validated by the authn.session.db schema. */
async function configured(values: Record<string, unknown>): Promise<Configuration> {
  const json = JSON.stringify(values);
  class OnlyValues extends FrameworkConfiguration {
    protected loadSources(): void {
      this.Sources = [];
    }

    protected onLoad(): unknown {
      return JSON.parse(json) as unknown;
    }
  }
  const child = DI.RootContainer.child();
  child.register(SESSION_DB_CONFIGURATION_SCHEMA).asValue('__configurationSchema__');
  child.register(OnlyValues).as(Configuration);
  try {
    return await child.resolve(Configuration);
  } finally {
    await child.dispose();
  }
}

describe('authn.session.db schema', function () {
  this.timeout(30000);

  it('DbSessionStoreConfigBootstrapper registers it', () => {
    new DbSessionStoreConfigBootstrapper().bootstrap();
    expect(DI.RootContainer.Cache.get(CONFIGURATION_SCHEMA.key, false)).to.include(SESSION_DB_CONFIGURATION_SCHEMA);
  });

  it('defaults equal the shipped config file', async () => {
    expect((await configured({})).get('authn.session.db')).to.deep.eq(shipped.authn.session.db);
  });

  it('refuses a batch below 1 and an interval setInterval cannot keep', async () => {
    for (const db of [{ cleanupBatch: 0 }, { cleanupBatch: 1.5 }, { cleanupInterval: 0 }, { cleanupInterval: 2147483648 }]) {
      const err = await configured({ authn: { session: { db } } }).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(err, JSON.stringify(db)).to.be.instanceOf(InvalidConfiguration);
    }
  });
});
