import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { FrameworkConfiguration } from '../../configuration/src/configuration.js';
import { InvalidConfiguration } from '../../configuration/src/exception.js';
import { Configuration } from '@spinajs/configuration-common';
import { DI, IContainer } from '@spinajs/di';
import shipped from '../src/config/configuration-aws-secretmanager-protocol.js';
import { AWS_PARAMETER_STORE_CONFIGURATION_SCHEMA, AWS_SECRETS_MANAGER_CONFIGURATION_SCHEMA } from '../src/index.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

function configurationOf(aws: unknown) {
  const json = JSON.stringify({ aws });
  return class extends FrameworkConfiguration {
    protected loadSources(): void {
      this.Sources = [];
    }

    protected onLoad(): unknown {
      return JSON.parse(json) as unknown;
    }
  };
}

describe('aws protocol config schema', () => {
  const booted: IContainer[] = [];

  async function boot(aws: unknown): Promise<Configuration> {
    const child = DI.child();
    booted.push(child);
    child.register(AWS_SECRETS_MANAGER_CONFIGURATION_SCHEMA).asValue('__configurationSchema__');
    child.register(AWS_PARAMETER_STORE_CONFIGURATION_SCHEMA).asValue('__configurationSchema__');
    child.register(configurationOf(aws)).as(Configuration);
    return child.resolve(Configuration);
  }

  afterEach(async () => {
    for (const c of booted.splice(0).reverse()) await c.dispose();
  });

  it('ships the schema defaults in the package config', () => {
    expect(shipped.aws.secretsManager.cacheTtl).to.equal(AWS_SECRETS_MANAGER_CONFIGURATION_SCHEMA.properties.cacheTtl.default);
    expect(shipped.aws.parameterStore.cacheTtl).to.equal(AWS_PARAMETER_STORE_CONFIGURATION_SCHEMA.properties.cacheTtl.default);
    expect(shipped.aws.secretsManager.cacheTtl).to.equal(300000);
  });

  it('defaults cacheTtl to 5 minutes and keeps the SDK client options', async () => {
    const config = await boot({ secretsManager: { region: 'eu-central-1' } });
    expect(config.get('aws.secretsManager')).to.deep.equal({ region: 'eu-central-1', cacheTtl: 300000 });
    expect(config.get('aws.parameterStore.cacheTtl')).to.equal(300000);
  });

  it('takes 0 and a negative cacheTtl, which store nothing', async () => {
    const config = await boot({ secretsManager: { cacheTtl: 0 }, parameterStore: { cacheTtl: -1 } });
    expect(config.get('aws.secretsManager.cacheTtl')).to.equal(0);
    expect(config.get('aws.parameterStore.cacheTtl')).to.equal(-1);
  });

  it('refuses a cacheTtl that is not a number at boot', async () => {
    await expect(boot({ parameterStore: { cacheTtl: 'soon' } })).to.be.rejectedWith(InvalidConfiguration, /aws\.parameterStore\.cacheTtl/);
  });
});
