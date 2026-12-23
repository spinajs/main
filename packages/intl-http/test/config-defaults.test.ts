import 'mocha';
import { expect } from 'chai';
import { DI, IContainer } from '@spinajs/di';
import { Configuration, ConfigurationSource, FrameworkConfiguration, IConfigLike } from '@spinajs/configuration';
import { INTL_HTTP_CONFIGURATION_SCHEMA } from '../src/schema.js';
import shipped from '../src/config/intl-http.js';

class NoSource extends ConfigurationSource {
  public get Order() {
    return 0;
  }

  public Load(): Promise<IConfigLike> {
    return Promise.resolve({} as IConfigLike);
  }
}

describe('intl-http shipped config', () => {
  const children: IContainer[] = [];

  afterEach(async () => {
    for (const c of children.splice(0)) await c.dispose();
  });

  async function boot(config: unknown): Promise<Configuration> {
    const child = DI.child();
    children.push(child);
    child.register(INTL_HTTP_CONFIGURATION_SCHEMA).asValue('__configurationSchema__');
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

  it('ships intl.http equal to the schema defaults', async () => {
    const configuration = await boot({});
    expect(configuration.get('intl.http')).to.deep.equal({ vary: true });
    expect(shipped.intl.http).to.deep.equal(configuration.get('intl.http'));
  });
});
