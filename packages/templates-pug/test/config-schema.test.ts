import 'mocha';
import { expect } from 'chai';
import { DI, IContainer } from '@spinajs/di';
import { Configuration, ConfigurationSource, FrameworkConfiguration, IConfigLike, InvalidConfiguration } from '@spinajs/configuration';
import { PUG_TEMPLATES_CONFIGURATION_SCHEMA } from '../src/schemas/pug.configuration.js';

class NoSource extends ConfigurationSource {
  public get Order() {
    return 0;
  }

  public Load(): Promise<IConfigLike> {
    return Promise.resolve({} as IConfigLike);
  }
}

describe('templates.pug configuration schema', () => {
  const children: IContainer[] = [];

  afterEach(async () => {
    for (const c of children.splice(0)) await c.dispose();
  });

  async function boot(config: unknown): Promise<{ violations: string[]; section?: unknown }> {
    const child = DI.child();
    children.push(child);
    child.register(PUG_TEMPLATES_CONFIGURATION_SCHEMA).asValue('__configurationSchema__');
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
      return { violations: [], section: cfg.get('templates.pug') };
    } catch (e) {
      if (e instanceof InvalidConfiguration) return { violations: e.violations.map((v) => v.path) };
      throw e;
    }
  }

  it('leaves an empty section when none is set: the pug defaults apply', async () => {
    expect((await boot({})).section).to.deep.equal({});
  });

  it('keeps the options it checks and the ones it does not know', async () => {
    const section = { basedir: '/srv/templates', doctype: 'html', pretty: '  ', compileDebug: false, globals: ['Math'], name: 'render' };
    expect(await boot({ templates: { pug: section } })).to.deep.equal({ violations: [], section });
  });

  it('refuses an option of the wrong type', async () => {
    expect((await boot({ templates: { pug: { compileDebug: 'no', globals: 'Math' } } })).violations.sort()).to.deep.equal(['templates.pug.compileDebug', 'templates.pug.globals']);
  });
});
