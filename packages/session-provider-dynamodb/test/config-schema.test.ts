import 'mocha';
import { expect } from 'chai';
import { CONFIGURATION_SCHEMA, Configuration, FrameworkConfiguration, InvalidConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';

import shipped from '../src/config/session-dynamodb.js';
import { DynamoDbSessionProviderConfigBootstrapper, SESSION_DYNAMODB_CONFIGURATION_SCHEMA } from '../src/index.js';

/** The configuration of `values` alone, validated by the authn.session.aws schema. */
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
  child.register(SESSION_DYNAMODB_CONFIGURATION_SCHEMA).asValue('__configurationSchema__');
  child.register(OnlyValues).as(Configuration);
  try {
    return await child.resolve(Configuration);
  } finally {
    await child.dispose();
  }
}

describe('authn.session.aws schema', function () {
  this.timeout(30000);

  it('DynamoDbSessionProviderConfigBootstrapper registers it', () => {
    new DynamoDbSessionProviderConfigBootstrapper().bootstrap();
    expect(DI.RootContainer.Cache.get(CONFIGURATION_SCHEMA.key, false)).to.include(SESSION_DYNAMODB_CONFIGURATION_SCHEMA);
  });

  it('defaults equal the shipped config file', async () => {
    expect((await configured({})).get('authn.session.aws')).to.deep.eq(shipped.authn.session.aws);
  });

  it('refuses an empty table name, a capacity below 1 and a config that is no object', async () => {
    for (const aws of [{ table: '' }, { readCapacityUnits: 0 }, { writeCapacityUnits: 1.5 }, { config: 'eu-west-1' }]) {
      const err = await configured({ authn: { session: { aws } } }).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(err, JSON.stringify(aws)).to.be.instanceOf(InvalidConfiguration);
    }
  });
});
