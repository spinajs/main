import 'mocha';
import { expect } from 'chai';
import { DI, IContainer } from '@spinajs/di';
import { Configuration, ConfigurationSource, FrameworkConfiguration, IConfigLike, InvalidConfiguration } from '@spinajs/configuration';
import { MJML_TEMPLATES_CONFIGURATION_SCHEMA } from '../src/schemas/mjml.configuration.js';

class NoSource extends ConfigurationSource {
  public get Order() {
    return 0;
  }

  public Load(): Promise<IConfigLike> {
    return Promise.resolve({} as IConfigLike);
  }
}

describe('templates.mjml configuration schema', () => {
  const children: IContainer[] = [];

  afterEach(async () => {
    for (const c of children.splice(0)) await c.dispose();
  });

  async function boot(config: unknown): Promise<{ violations: string[]; section?: unknown }> {
    const child = DI.child();
    children.push(child);
    child.register(MJML_TEMPLATES_CONFIGURATION_SCHEMA).asValue('__configurationSchema__');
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
      return { violations: [], section: cfg.get('templates.mjml') };
    } catch (e) {
      if (e instanceof InvalidConfiguration) return { violations: e.violations.map((v) => v.path) };
      throw e;
    }
  }

  it('leaves an empty section when none is set: the MJML defaults apply', async () => {
    expect((await boot({})).section).to.deep.equal({});
  });

  it('keeps the options it checks and the ones it does not know', async () => {
    const section = { validationLevel: 'strict', keepComments: false, fonts: { Inter: 'https://fonts.example/inter.css' }, minifyOptions: { collapseWhitespace: true } };
    expect(await boot({ templates: { mjml: section } })).to.deep.equal({ violations: [], section });
  });

  it('refuses an option of the wrong type', async () => {
    expect((await boot({ templates: { mjml: { validationLevel: 'loose', fonts: { Inter: ['a'] } } } })).violations.sort()).to.deep.equal(['templates.mjml.fonts.Inter', 'templates.mjml.validationLevel']);
  });
});
