import 'mocha';
import { expect } from 'chai';
import { DI, IContainer } from '@spinajs/di';
import { Configuration, ConfigurationSource, FrameworkConfiguration, IConfigLike, InvalidConfiguration } from '@spinajs/configuration';
import { puppeteerRendererSchema } from '../src/index.js';

class NoSource extends ConfigurationSource {
  public get Order() {
    return 0;
  }

  public Load(): Promise<IConfigLike> {
    return Promise.resolve({} as IConfigLike);
  }
}

describe('puppeteer renderer configuration schema', () => {
  const children: IContainer[] = [];

  afterEach(async () => {
    for (const c of children.splice(0)) await c.dispose();
  });

  async function boot(config: unknown, properties?: Record<string, object>): Promise<{ violations: string[]; section?: unknown }> {
    const child = DI.child();
    children.push(child);
    child.register(puppeteerRendererSchema('templates.shot', properties)).asValue('__configurationSchema__');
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
      return { violations: [], section: cfg.get('templates.shot') };
    } catch (e) {
      if (e instanceof InvalidConfiguration) return { violations: e.violations.map((v) => v.path) };
      throw e;
    }
  }

  it('keeps headless when the app sets other launch options', async () => {
    expect((await boot({ templates: { shot: { args: { args: ['--no-sandbox'] } } } })).section).to.deep.include({ args: { args: ['--no-sandbox'], headless: true } });
    expect((await boot({ templates: { shot: { args: { headless: 'shell' } } } })).section).to.deep.include({ args: { headless: 'shell' } });
  });

  it('fills every option a renderer reads when the section is unset', async () => {
    expect((await boot({})).section).to.deep.equal({
      static: { portRange: [3000, 4000] },
      args: { headless: true },
      renderDurationWarning: 5000,
      navigationTimeout: 30000,
      renderTimeout: 30000,
      debug: { close: true },
    });
  });

  it('keeps set values, `0` timeouts and launch options it does not know', async () => {
    const shot = { static: { portRange: [] }, args: { headless: false, slowMo: 10 }, executablePath: '/usr/bin/chromium', renderTimeout: 0, navigationTimeout: 0, debug: { close: false } };
    expect((await boot({ templates: { shot } })).section).to.deep.include({ ...shot, renderDurationWarning: 5000 });
  });

  it('refuses a negative timeout, a port out of range and launch options that are not an object', async () => {
    const shot = { renderTimeout: -1, navigationTimeout: 1.5, static: { portRange: [3000, 70000] }, args: 'headless' };
    expect((await boot({ templates: { shot } })).violations.sort()).to.deep.equal([
      'templates.shot.args',
      'templates.shot.navigationTimeout',
      'templates.shot.renderTimeout',
      'templates.shot.static.portRange.1',
    ]);
  });

  it('adds the keys of a subclass', async () => {
    expect((await boot({}, { options: { type: 'object', default: {} } })).section).to.have.property('options').that.deep.equals({});
  });
});
