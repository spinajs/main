import 'mocha';
import { expect } from 'chai';
import { DI, IContainer } from '@spinajs/di';
import { Configuration, ConfigurationSource, FrameworkConfiguration, IConfigLike, InvalidConfiguration } from '@spinajs/configuration';
import { CSV_TEMPLATES_CONFIGURATION_SCHEMA } from '../src/schemas/csv.configuration.js';

class NoSource extends ConfigurationSource {
  public get Order() {
    return 0;
  }

  public Load(): Promise<IConfigLike> {
    return Promise.resolve({} as IConfigLike);
  }
}

describe('templates.csv configuration schema', () => {
  const children: IContainer[] = [];

  afterEach(async () => {
    for (const c of children.splice(0)) await c.dispose();
  });

  async function boot(config: unknown): Promise<{ violations: string[]; section?: unknown }> {
    const child = DI.child();
    children.push(child);
    child.register(CSV_TEMPLATES_CONFIGURATION_SCHEMA).asValue('__configurationSchema__');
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
      return { violations: [], section: cfg.get('templates.csv') };
    } catch (e) {
      if (e instanceof InvalidConfiguration) return { violations: e.violations.map((v) => v.path) };
      throw e;
    }
  }

  it('leaves an empty section when none is set: the json2csv defaults apply', async () => {
    expect((await boot({})).section).to.deep.equal({});
  });

  it('keeps the options it checks and the ones it does not know', async () => {
    const section = { delimiter: ';', eol: '\r\n', header: false, withBOM: true, defaultValue: 'n/a', transforms: [] };
    expect(await boot({ templates: { csv: section } })).to.deep.equal({ violations: [], section });
  });

  it('refuses an option of the wrong type', async () => {
    expect((await boot({ templates: { csv: { header: 'yes', formatters: 'none', escapeFormulas: 'yes' } } })).violations.sort()).to.deep.equal(['templates.csv.escapeFormulas', 'templates.csv.formatters', 'templates.csv.header']);
  });
});
