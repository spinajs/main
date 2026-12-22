import 'mocha';
import { expect } from 'chai';
import { DI, IContainer } from '@spinajs/di';
import { Configuration, ConfigurationSource } from '@spinajs/configuration-common';
import { Ajv } from 'ajv';

import shipped from '../src/config/configuration.js';
import { APP_CONFIGURATION_SCHEMA } from '../src/schemas/app.configuration.js';
import { ENVIRONMENT_CONFIGURATION_SCHEMA } from '../src/schemas/configuration.configuration.js';
import { InvalidConfiguration } from '../src/exception.js';
import { SYSTEM_CONFIGURATION_SCHEMA } from '../src/schemas/system.js';
import { configurationOf, NoSource } from './fixtures.js';

// The defaults the app validator fills into an empty section (packages/configuration/src/configuration.ts initValidator).
function schemaDefaults(schema: object): Record<string, unknown> {
  const ajv = new Ajv({ logger: false, allErrors: true, removeAdditional: true, useDefaults: true, coerceTypes: true });
  ajv.addKeyword('$configurationModule');
  const value: Record<string, unknown> = {};
  expect(ajv.validate(schema, value), JSON.stringify(ajv.errors)).to.equal(true);
  return value;
}

describe('configuration shipped config', () => {
  const booted: IContainer[] = [];

  afterEach(async () => {
    for (const c of booted.splice(0).reverse()) await c.dispose();
  });

  it('keeps app equal to the app schema defaults', () => {
    expect(shipped.app).to.deep.equal(schemaDefaults(APP_CONFIGURATION_SCHEMA));
  });

  it('keeps system.manifest and system.usage equal to the system schema defaults', () => {
    const { manifest, usage } = schemaDefaults(SYSTEM_CONFIGURATION_SCHEMA);
    expect(shipped.system.manifest).to.deep.equal(manifest);
    expect(shipped.system.usage).to.deep.equal(usage);
  });

  async function boot(schema: object, values: Record<string, unknown>): Promise<Configuration> {
    const child = DI.child();
    booted.push(child);
    child.register(schema).asValue('__configurationSchema__');
    child.register(NoSource).as(ConfigurationSource);
    child.register(configurationOf(values)).as(Configuration);
    return child.resolve(Configuration);
  }

  it('keeps app keys the schema does not declare and coerces the version to a string', async () => {
    const config = await boot(APP_CONFIGURATION_SCHEMA, { app: { version: 2, tagline: 'x' } });

    expect(config.get('app')).to.deep.equal({ name: 'spinajs', version: '2', tagline: 'x' });
  });

  it('ships no environment flags: load() derives them', () => {
    expect(shipped).to.not.have.property('configuration');
  });

  it('defaults isDevelopment and isLocal to false, and leaves isProduction to the environment', () => {
    expect(schemaDefaults(ENVIRONMENT_CONFIGURATION_SCHEMA)).to.deep.equal({ isDevelopment: false, isLocal: false });
  });

  it('coerces a flag an app overrides with a string, and refuses one that is not a boolean', async () => {
    const config = await boot(ENVIRONMENT_CONFIGURATION_SCHEMA, { configuration: { isDevelopment: 'true' } });
    expect(config.get('configuration.isDevelopment')).to.equal(true);

    let error: unknown;
    try {
      await boot(ENVIRONMENT_CONFIGURATION_SCHEMA, { configuration: { isProduction: 'yes' } });
    } catch (e) {
      error = e;
    }
    expect(error).to.be.instanceOf(InvalidConfiguration);
    expect((error as InvalidConfiguration).message).to.match(/configuration\.isProduction/);
  });
});
