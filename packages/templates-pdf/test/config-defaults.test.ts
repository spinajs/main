import 'mocha';
import { expect } from 'chai';
import { DI, IContainer } from '@spinajs/di';
import { Configuration, ConfigurationSource, FrameworkConfiguration, IConfigLike, InvalidConfiguration } from '@spinajs/configuration';
import { PDF_TEMPLATES_CONFIGURATION_SCHEMA } from '../src/schemas/pdf.configuration.js';

const shipped = {
  templates: {
    pdf: {
      static: { portRange: [] },
      args: { headless: true },
      renderDurationWarning: 5000,
      navigationTimeout: 30000,
      renderTimeout: 30000,
      blockedAddresses: [],
      debug: { close: true },
      options: {},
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

describe('templates.pdf configuration', () => {
  const children: IContainer[] = [];

  afterEach(async () => {
    for (const c of children.splice(0)) await c.dispose();
  });

  async function boot(config: unknown): Promise<{ violations: string[]; pdf?: unknown }> {
    const child = DI.child();
    children.push(child);
    child.register(PDF_TEMPLATES_CONFIGURATION_SCHEMA).asValue('__configurationSchema__');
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
      return { violations: [], pdf: cfg.get('templates.pdf') };
    } catch (e) {
      if (e instanceof InvalidConfiguration) return { violations: e.violations.map((v) => v.path) };
      throw e;
    }
  }

  it('fills the defaults', async () => {
    expect((await boot({})).pdf).to.deep.equal(shipped.templates.pdf);
  });

  it('passes the defaults unchanged', async () => {
    expect(await boot({ templates: { pdf: shipped.templates.pdf } })).to.deep.equal({ violations: [], pdf: shipped.templates.pdf });
  });

  it('refuses PDF options that are not an object and a negative timeout', async () => {
    expect((await boot({ templates: { pdf: { options: 'A4', renderTimeout: -1 } } })).violations.sort()).to.deep.equal(['templates.pdf.options', 'templates.pdf.renderTimeout']);
  });
});
