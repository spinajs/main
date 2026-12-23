import 'mocha';
import { expect } from 'chai';
import { DI, IContainer } from '@spinajs/di';
import { Configuration, ConfigurationSource, ConfigVar } from '@spinajs/configuration-common';

import { NoSource } from './fixtures.js';
import { FrameworkConfiguration } from '../src/configuration.js';
import { Config } from '../src/decorators.js';
import { InvalidConfiguration } from '../src/exception.js';
import { registerConfigurationSchema } from '../src/schemas.js';

const MAIL = {
  $id: 'test-lazy-defaults-mail',
  $configurationModule: 'mail',
  type: 'object',
  properties: {
    check: { type: 'boolean', default: true },
    port: { type: 'integer', minimum: 1, default: 25 },
    secret: { type: 'string' },
    limits: { type: 'object', properties: { size: { type: 'integer', minimum: 1, default: 10 } } },
    tls: { type: 'object', default: {}, properties: { minVersion: { type: 'number', default: 1.2 } } },
    list: { type: 'array', items: { type: 'object', properties: { port: { type: 'integer', minimum: 1, default: 21 } } } },
  },
};

/** A lazy value that is empty until `ready()`. */
class Lazy extends ConfigVar {
  constructor(private value: unknown) {
    super(() => this.value);
  }
  public ready(value: unknown): void {
    this.value = value;
  }
}

describe('the schema default of a lazy value that is not ready', () => {
  const booted: IContainer[] = [];

  async function boot(tree: Record<string, unknown>, ...schemas: object[]) {
    const container = DI.child();
    booted.push(container);
    for (const s of schemas) container.register(s).asValue('__configurationSchema__');
    container.register(NoSource).as(ConfigurationSource);
    container
      .register(
        class extends FrameworkConfiguration {
          protected loadSources(): void {
            this.Sources = [];
          }

          protected onLoad(): unknown {
            return tree;
          }
        },
      )
      .as(Configuration);
    return { container, config: (await container.resolve(Configuration)) as FrameworkConfiguration };
  }

  afterEach(async () => {
    for (const c of booted.splice(0).reverse()) await c.dispose();
  });

  for (const empty of [null, undefined]) {
    it(`keeps a switch that defaults to true on while its value reads ${String(empty)}`, async () => {
      class Guard {
        @Config('mail.check')
        public Check: boolean;
      }

      const check = new Lazy(empty);
      const { container, config } = await boot({ mail: { check } }, MAIL);
      const guard = container.resolve(Guard);
      expect(config.get('mail.check')).to.equal(true);
      expect(config.get<{ check: boolean }>('mail').check).to.equal(true);
      expect(guard.Check).to.equal(true);

      check.ready(false);
      expect(config.get('mail.check')).to.equal(false);
      expect(guard.Check).to.equal(false);
      check.ready(null);
      expect(config.get('mail.check')).to.equal(true);
    });
  }

  it('checks the default, not the coerced null, and gives way to the value', async () => {
    const port = new Lazy(null);
    const { config } = await boot({ mail: { port } }, MAIL);
    expect(config.get('mail.port')).to.equal(25);
    expect(config.get('mail.port', 465)).to.equal(25);
    config.set('mail.check', 'false');
    port.ready(2525);
    expect(config.get('mail.port')).to.equal(2525);
  });

  it('applies to nested objects, to list entries and to an object with defaults of its own', async () => {
    const vars = { size: new Lazy(null), tls: new Lazy(null), port: new Lazy(null) };
    const { config } = await boot({ mail: { limits: { size: vars.size }, tls: vars.tls, list: [{ port: vars.port }, { port: 22 }] } }, MAIL);
    expect(config.get('mail')).to.deep.equal({ check: true, port: 25, limits: { size: 10 }, tls: { minVersion: 1.2 }, list: [{ port: 21 }, { port: 22 }] });

    vars.size.ready(5);
    vars.tls.ready({ minVersion: 1.3 });
    vars.port.ready(2121);
    expect(config.get('mail.limits.size')).to.equal(5);
    expect(config.get('mail.tls.minVersion')).to.equal(1.3);
    expect(config.get('mail.list[0].port')).to.equal(2121);
  });

  it('leaves a key without a default, and a literal null, as they were', async () => {
    const secret = new Lazy(null);
    const { config } = await boot({ mail: { secret, check: null } }, { ...MAIL, required: ['secret'] });
    expect(config.get('mail.secret')).to.equal(null);
    expect(config.get('mail.secret', 'given')).to.equal('given');
    expect(config.get('mail.check')).to.equal(false);
    secret.ready('s');
    expect(config.get('mail.secret')).to.equal('s');
  });

  it('applies a schema registered after boot, and leaves the stored value alone when that schema refuses it', async () => {
    const port = new Lazy(null);
    const { container, config } = await boot({ mail: { port } });
    expect(config.get('mail.port')).to.equal(null);
    registerConfigurationSchema(MAIL, container);
    expect(config.get('mail.port')).to.equal(25);
    port.ready(2525);
    expect(config.get('mail.port')).to.equal(2525);

    const refused = await boot({ mail: { port: new Lazy(null), limits: { size: 0 } } });
    expect(() => registerConfigurationSchema(MAIL, refused.container)).to.throw(InvalidConfiguration);
    expect((refused.config.RootConfig as { mail: { port: unknown } }).mail.port).to.equal(null);
  });
});
