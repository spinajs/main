import 'mocha';
import { expect } from 'chai';
import { DI, IContainer } from '@spinajs/di';
import { Configuration, ConfigurationSource, FrameworkConfiguration, IConfigLike } from '@spinajs/configuration';
import { CLI_CONFIGURATION_SCHEMA } from '../src/imports.js';
import shipped from '../src/config/cli.js';

class NoSource extends ConfigurationSource {
  public get Order() {
    return 0;
  }

  public Load(): Promise<IConfigLike> {
    return Promise.resolve({} as IConfigLike);
  }
}

describe('cli shipped config', () => {
  const children: IContainer[] = [];

  afterEach(async () => {
    for (const c of children.splice(0)) await c.dispose();
  });

  async function boot(config: unknown): Promise<Configuration> {
    const child = DI.child();
    children.push(child);
    child.register(CLI_CONFIGURATION_SCHEMA).asValue('__configurationSchema__');
    child.register(NoSource).as(ConfigurationSource);
    child
      .register(
        class extends FrameworkConfiguration {
          protected loadSources(): void {
            this.Sources = [];
          }

          protected onLoad(): unknown {
            return config;
          }
        },
      )
      .as(Configuration);
    return child.resolve(Configuration);
  }

  it('ships system.cli equal to the schema defaults', async () => {
    const configuration = await boot({});
    expect(configuration.get('system.cli')).to.deep.equal({ imports: [] });
    expect(shipped.system.cli).to.deep.equal(configuration.get('system.cli'));
  });
});
