import 'mocha';
import { expect } from 'chai';
import { DI, IContainer } from '@spinajs/di';
import { Configuration, ConfigurationSource, FrameworkConfiguration, IConfigLike, InvalidConfiguration } from '@spinajs/configuration';
import { HANDLEBARS_TEMPLATES_CONFIGURATION_SCHEMA } from '../src/schemas/handlebars.configuration.js';

class NoSource extends ConfigurationSource {
  public get Order() {
    return 0;
  }

  public Load(): Promise<IConfigLike> {
    return Promise.resolve({} as IConfigLike);
  }
}

describe('templates.handlebars configuration schema', () => {
  const children: IContainer[] = [];

  afterEach(async () => {
    for (const c of children.splice(0)) await c.dispose();
  });

  async function boot(config: unknown): Promise<{ violations: string[]; section?: unknown }> {
    const child = DI.child();
    children.push(child);
    child.register(HANDLEBARS_TEMPLATES_CONFIGURATION_SCHEMA).asValue('__configurationSchema__');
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
      return { violations: [], section: cfg.get('templates.handlebars') };
    } catch (e) {
      if (e instanceof InvalidConfiguration) return { violations: e.violations.map((v) => v.path) };
      throw e;
    }
  }

  it('leaves an empty section when none is set: the Handlebars defaults apply', async () => {
    expect((await boot({})).section).to.deep.equal({});
  });

  it('keeps the options it checks and the ones it does not know', async () => {
    const section = { strict: true, noEscape: false, knownHelpers: { upper: true }, knownHelpersOnly: true, preventIndent: true, srcName: 'mail.handlebars' };
    expect(await boot({ templates: { handlebars: section } })).to.deep.equal({ violations: [], section });
  });

  it('refuses an option of the wrong type', async () => {
    expect((await boot({ templates: { handlebars: { strict: 'always', knownHelpers: { upper: 'yes' } } } })).violations.sort()).to.deep.equal(['templates.handlebars.knownHelpers.upper', 'templates.handlebars.strict']);
  });
});
