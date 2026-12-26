import 'mocha';
import { expect } from 'chai';
import { DI, IContainer } from '@spinajs/di';
import { Configuration, ConfigurationSource, FrameworkConfiguration, IConfigLike, InvalidConfiguration } from '@spinajs/configuration';
import { IMAGE_TEMPLATES_CONFIGURATION_SCHEMA } from '../src/schemas/image.configuration.js';

const shipped = {
  templates: {
    image: {
      static: { portRange: [] },
      args: { headless: true },
      renderDurationWarning: 5000,
      navigationTimeout: 30000,
      renderTimeout: 30000,
      blockedAddresses: [],
      debug: { close: true },
    },
  },
};

class NoSource extends ConfigurationSource {
  public get Order() {
    return 0;
  }

  public Load(): Promise<IConfigLike> {
    return Promise.resolve({} as IConfigLike);
  }
}

describe('templates.image configuration', () => {
  const children: IContainer[] = [];

  afterEach(async () => {
    for (const c of children.splice(0)) await c.dispose();
  });

  async function boot(config: unknown): Promise<{ violations: string[]; image?: unknown }> {
    const child = DI.child();
    children.push(child);
    child.register(IMAGE_TEMPLATES_CONFIGURATION_SCHEMA).asValue('__configurationSchema__');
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
    try {
      const cfg = await child.resolve(Configuration);
      return { violations: [], image: cfg.get('templates.image') };
    } catch (e) {
      if (e instanceof InvalidConfiguration) return { violations: e.violations.map((v) => v.path) };
      throw e;
    }
  }

  it('fills the defaults', async () => {
    expect((await boot({})).image).to.deep.equal(shipped.templates.image);
  });

  it('passes the defaults unchanged', async () => {
    expect(await boot({ templates: { image: shipped.templates.image } })).to.deep.equal({ violations: [], image: shipped.templates.image });
  });

  it('refuses launch options that are not an object and a negative timeout', async () => {
    expect((await boot({ templates: { image: { args: 'headless', renderTimeout: -1 } } })).violations.sort()).to.deep.equal(['templates.image.args', 'templates.image.renderTimeout']);
  });
});
