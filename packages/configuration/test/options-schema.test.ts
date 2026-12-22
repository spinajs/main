import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { DI, IContainer, NewInstance, ServiceNotFound } from '@spinajs/di';
import { InternalLogger } from '@spinajs/internal-logger';
import { Configuration, ConfigurationSource, ConfigVar } from '@spinajs/configuration-common';

import { AutoinjectService, checkOptions, FrameworkConfiguration, InvalidConfiguration, OptionsSchema } from '../src/index.js';
import { NoSource } from './fixtures.js';

interface StoreOptions {
  service?: string;
  name?: string;
  host?: string;
  port?: number;
  secure?: boolean;
  password?: string | null;
  region?: string;
  tls?: { minVersion?: number; context?: unknown };
}

const STORE_SCHEMA = {
  type: 'object',
  required: ['host'],
  properties: {
    host: { type: 'string', minLength: 3 },
    port: { type: 'integer', minimum: 1, maximum: 65535, default: 21 },
    secure: { type: 'boolean', default: true },
    password: { type: 'string' },
    tls: { type: 'object', default: {}, properties: { minVersion: { type: 'number', default: 1.2 } } },
  },
};

@OptionsSchema(STORE_SCHEMA)
class Store {
  public get ServiceName(): string {
    return this.Options?.name ?? '';
  }

  constructor(public Options?: StoreOptions) {}
}

class MiddleStore extends Store {}

@OptionsSchema({
  type: 'object',
  required: ['region'],
  properties: { region: { type: 'string' }, port: { type: 'integer', default: 990 }, tls: { type: 'object', default: {}, properties: { minVersion: { type: 'number', default: 1.3 } } } },
})
class RegionStore extends MiddleStore {}

class PlainStore {
  constructor(public Options?: StoreOptions) {}
}

const SECRET = 'hunter2-secret';

function refusal(action: () => unknown): InvalidConfiguration {
  try {
    action();
  } catch (e) {
    expect(e).to.be.instanceOf(InvalidConfiguration);
    return e as InvalidConfiguration;
  }
  throw new Error('not refused');
}

const pathsOf = (e: InvalidConfiguration) => e.violations.map((v) => v.path);

let warn: sinon.SinonStub;
const unknownKeyWarnings = () =>
  warn
    .getCalls()
    .filter((c) => String(c.args[1]).includes('is not declared by the options schema'))
    .map((c): unknown => c.args[0]);

describe('options schemas', () => {
  beforeEach(() => {
    warn = sinon.stub(InternalLogger, 'warn');
  });

  afterEach(() => sinon.restore());

  describe('checkOptions()', () => {
    it('gives the same object back for a class without a schema', () => {
      const options = { host: 1, anything: null };
      expect(checkOptions(PlainStore, options)).to.equal(options);
      expect(warn.called).to.equal(false);
    });

    it('fills defaults and coerces into a copy, typed as the options given', () => {
      const options: StoreOptions = { host: 'a.example', port: '2121' as never };
      const checked: StoreOptions = checkOptions(Store, options);
      expect(checked).to.deep.equal({ host: 'a.example', port: 2121, secure: true, tls: { minVersion: 1.2 } });
      expect(options).to.deep.equal({ host: 'a.example', port: '2121' });
    });

    it('takes frozen options, more than once', () => {
      const options = Object.freeze({ host: 'a.example', tls: Object.freeze({}) });
      const expected = { host: 'a.example', port: 21, secure: true, tls: { minVersion: 1.2 } };
      expect(checkOptions(Store, options)).to.deep.equal(expected);
      expect(checkOptions(Store, options)).to.deep.equal(expected);
      expect(options.tls).to.deep.equal({});
    });

    it('applies every schema of the class chain, through a class without one, and the subclass default wins', () => {
      expect(checkOptions<StoreOptions>(RegionStore, { host: 'a.example', region: 'eu' })).to.deep.equal({ host: 'a.example', region: 'eu', port: 990, secure: true, tls: { minVersion: 1.3 } });
      expect(checkOptions<StoreOptions>(MiddleStore, { host: 'a.example' }).port).to.equal(21);

      const error = refusal(() => checkOptions(RegionStore, { port: 0 }, 'stores.0'));
      expect(pathsOf(error)).to.have.members(['stores.0.host', 'stores.0.port', 'stores.0.region']);
    });

    it('refuses with the path, the entry, the class and the keys, never a value', () => {
      const error = refusal(() => checkOptions(Store, { name: 'main', host: { nested: SECRET }, port: SECRET, tls: { minVersion: SECRET } }, 'stores.1'));
      expect(error.message).to.match(/^Invalid configuration: /);
      expect(error.message).to.include('entry main').and.to.include('class Store');
      expect(error.message).to.include('stores.1.host must be string').and.to.include('stores.1.port must be integer').and.to.include('stores.1.tls.minVersion must be number');
      expect(JSON.stringify({ ...error, message: error.message })).to.not.include(SECRET);
    });

    it('names a missing required key, and the class when no path is given', () => {
      expect(refusal(() => checkOptions(Store, {})).violations).to.deep.equal([{ path: 'Store.host', schema: 'Store', message: "must have required property 'host'" }]);
    });

    it('refuses null unless the schema allows it, instead of coercing it', () => {
      const error = refusal(() => checkOptions(Store, { host: 'a.example', port: null, secure: null, password: null }));
      expect(pathsOf(error)).to.have.members(['Store.port', 'Store.secure', 'Store.password']);

      @OptionsSchema({ type: 'object', properties: { password: { type: ['string', 'null'] } } })
      class OpenStore extends Store {}
      expect(pathsOf(refusal(() => checkOptions(OpenStore, { host: 'a.example', password: null })))).to.deep.equal(['OpenStore.password']);

      @OptionsSchema({ type: 'object', properties: { limit: { type: ['integer', 'null'], default: 5 } } })
      class Limited {}
      expect(checkOptions(Limited, { limit: null })).to.deep.equal({ limit: null });
    });

    it('refuses a string that coerces to a non-finite number, and keeps an undeclared Infinity', () => {
      @OptionsSchema({ type: 'object', properties: { timeout: { type: 'number' } } })
      class Timed {}
      expect(refusal(() => checkOptions(Timed, { timeout: '1e999' })).violations).to.deep.equal([{ path: 'Timed.timeout', schema: 'Timed', message: 'must be a finite number' }]);
      expect(checkOptions(Timed, { timeout: '15', retries: Infinity })).to.deep.equal({ timeout: 15, retries: Infinity });
    });

    it('keeps functions, class instances and buffers by reference', () => {
      class Credentials {
        #key = SECRET;
        public get key() {
          return this.#key;
        }
      }
      const provider = () => Promise.resolve(SECRET);
      const given = { host: 'a.example', provider, credentials: new Credentials(), tls: { context: Buffer.from('x') }, list: [provider, { ca: Buffer.from('y') }] };
      const checked = checkOptions(Store, given);

      expect(checked.provider).to.equal(provider);
      expect(checked.credentials).to.equal(given.credentials);
      expect(checked.credentials.key).to.equal(SECRET);
      expect(checked.tls.context).to.equal(given.tls.context);
      expect(checked.tls).to.not.equal(given.tls);
      expect(checked.list[0]).to.equal(provider);
      expect((checked.list[1] as { ca: Buffer }).ca).to.equal((given.list[1] as { ca: Buffer }).ca);
    });

    it('reads lazy values that no configuration has wrapped', () => {
      const context = Buffer.from('x');
      const given = { host: new ConfigVar(() => 'a.example'), tls: new ConfigVar(() => ({ minVersion: '1.3', context })), hosts: [new ConfigVar(() => undefined)] };
      const checked: object = checkOptions(Store, given);
      expect(checked).to.deep.equal({ host: 'a.example', port: 21, secure: true, tls: { minVersion: 1.3, context }, hosts: [null] });
      expect(given.host).to.be.instanceOf(ConfigVar);
    });

    it('checks each class against its own schema when two schemas share an $id', () => {
      const versionOf = (maximum: number) => ({
        $id: 'shared.options',
        type: 'object',
        properties: { size: { $ref: '#/definitions/size' }, inner: { $ref: 'shared.options' }, limit: { $ref: 'shared.size' } },
        definitions: { size: { type: 'integer', maximum }, limit: { $id: 'shared.size', type: 'integer', maximum } },
      });
      @OptionsSchema(versionOf(10))
      class Older {}
      @OptionsSchema(versionOf(20))
      class Newer {}

      for (const [type, maximum] of [[Older, 10], [Newer, 20], [Older, 10]] as const) {
        const fits = { size: maximum, limit: maximum, inner: { size: maximum } };
        expect(checkOptions(type, fits)).to.deep.equal(fits);
        const { violations } = refusal(() => checkOptions(type, { size: maximum + 1, limit: maximum + 1, inner: { size: maximum + 1 } }));
        expect(violations.map((v) => v.path)).to.have.members([`${type.name}.size`, `${type.name}.limit`, `${type.name}.inner.size`]);
        expect(violations.map((v) => v.schema)).to.deep.equal(Array(3).fill('shared.options'));
      }
    });

    it('warns once per entry for a key no schema of the chain declares, with a hint, and passes it on', () => {
      class Hinted extends RegionStore {}
      const entry = { service: 'Hinted', name: 'main', host: 'a.example', region: 'eu', pasword: SECRET, zzz: 1 };
      expect(checkOptions(Hinted, entry, 'stores.0')).to.include({ pasword: SECRET, zzz: 1 });
      checkOptions(Hinted, { ...entry }, 'stores.0');

      expect(unknownKeyWarnings()).to.deep.equal([
        { path: 'stores.0.pasword', service: 'Hinted', entry: 'main', suggestion: 'password' },
        { path: 'stores.0.zzz', service: 'Hinted', entry: 'main' },
      ]);
      expect(JSON.stringify(warn.args)).to.not.include(SECRET);

      checkOptions(Hinted, { ...entry, name: 'backup' }, 'stores.1');
      expect(unknownKeyWarnings()).to.have.length(4);
    });

    it('warns once when a factory checks a named entry again without its path, and by path for an entry without a name', () => {
      class Again extends Store {}
      const nameless = { host: 'a.example', zzz: 1 };
      const named = { ...nameless, name: 'main' };
      checkOptions(Again, checkOptions(Again, named, 'stores.0'));
      expect(unknownKeyWarnings()).to.deep.equal([{ path: 'stores.0.zzz', service: 'Again', entry: 'main' }]);

      for (const path of ['stores.1', 'stores.2', 'stores.1']) checkOptions(Again, nameless, path);
      expect(unknownKeyWarnings().slice(1)).to.deep.equal([
        { path: 'stores.1.zzz', service: 'Again' },
        { path: 'stores.2.zzz', service: 'Again' },
      ]);
    });
  });

  describe('@AutoinjectService', () => {
    abstract class Target {
      constructor(public Options?: StoreOptions) {}

      public get ServiceName(): string {
        return this.Options?.name ?? '';
      }
    }

    @NewInstance()
    @OptionsSchema(STORE_SCHEMA)
    class Checked extends Target {}

    @NewInstance()
    @OptionsSchema({ type: 'object', properties: { port: { type: 'integer', default: 7 } } })
    class Defaulted extends Target {}

    @NewInstance()
    @OptionsSchema({ type: 'object', properties: { port: { type: 'integer' } } })
    class Undefaulted extends Target {}

    @NewInstance()
    class Unchecked extends Target {}

    class One {
      @AutoinjectService('app.target', Target)
      public Target: Target;
    }

    class Many {
      @AutoinjectService('app.targets', Target)
      public Targets: Map<string, Target>;
    }

    const booted: IContainer[] = [];

    async function boot(app: Record<string, unknown>): Promise<{ container: IContainer; config: Configuration }> {
      const container = DI.child();
      booted.push(container);
      for (const type of [Checked, Defaulted, Undefaulted, Unchecked]) container.register(type).as(Target);
      container.register(NoSource).as(ConfigurationSource);
      container
        .register(
          // Not configurationOf(): it round-trips JSON, which loses functions and lazy values.
          class extends FrameworkConfiguration {
            protected loadSources(): void {
              this.Sources = [];
            }

            protected onLoad(): unknown {
              return { app };
            }
          },
        )
        .as(Configuration);
      return { container, config: await container.resolve(Configuration) };
    }

    afterEach(async () => {
      for (const c of booted.splice(0).reverse()) await c.dispose();
    });

    it('checks a single entry and leaves the configuration as it was', async () => {
      const { container, config } = await boot({ target: { service: 'Checked', name: 'main', host: 'a.example', port: '22' } });
      expect(container.resolve(One).Target.Options).to.deep.equal({ service: 'Checked', name: 'main', host: 'a.example', port: 22, secure: true, tls: { minVersion: 1.2 } });
      expect(config.get('app.target')).to.deep.equal({ service: 'Checked', name: 'main', host: 'a.example', port: '22' });
    });

    it('checks each entry of a list, each against its own class', async () => {
      const { container } = await boot({
        targets: [
          { service: 'Checked', name: 'a', host: 'a.example' },
          { service: 'Unchecked', name: 'b', port: '22' },
        ],
      });
      const { Targets } = container.resolve(Many);
      expect(Targets.get('a')!.Options!.port).to.equal(21);
      expect(Targets.get('b')!.Options).to.deep.equal({ service: 'Unchecked', name: 'b', port: '22' });
    });

    it('names the list index, the entry and the class of a refused entry', async () => {
      const { container } = await boot({
        targets: [
          { service: 'Checked', name: 'a', host: 'a.example' },
          { service: 'Checked', name: 'b', password: SECRET, port: 0 },
        ],
      });
      const error = refusal(() => container.resolve(Many));
      expect(pathsOf(error)).to.have.members(['app.targets.1.host', 'app.targets.1.port']);
      expect(error.message).to.include('entry b').and.to.include('class Checked').and.not.to.include(SECRET);
    });

    it('gives a bare name the defaults, and undefined when there are none or no schema', async () => {
      const optionsOf = async (target: string) => (await boot({ target })).container.resolve(One).Target.Options;
      expect(await optionsOf('Defaulted')).to.deep.equal({ port: 7 });
      expect(await optionsOf('Undefaulted')).to.equal(undefined);
      expect(await optionsOf('Unchecked')).to.equal(undefined);

      const { container } = await boot({ target: 'Checked' });
      expect(pathsOf(refusal(() => container.resolve(One)))).to.deep.equal(['app.target.host']);
    });

    it('gives a class without a schema the entry itself', async () => {
      const { container, config } = await boot({ target: { service: 'Unchecked', name: 'main' } });
      expect(container.resolve(One).Target.Options).to.equal(config.get('app.target'));
    });

    it('checks what a lazy value reads once it is resolved', async () => {
      let port: unknown = 'not ready';
      const target = { service: 'Checked', host: 'a.example', port: new ConfigVar(() => port), tls: { minVersion: new ConfigVar(() => '1.3') } };
      const { container, config } = await boot({ target });
      port = '2222';
      const options = container.resolve(One).Target.Options!;
      expect(options.port).to.equal(2222);
      expect(options.tls!.minVersion).to.equal(1.3);
      expect(config.get('app.target.port')).to.equal('2222');

      const refused = await boot({ target: { service: 'Checked', host: 'a.example', port: new ConfigVar(() => SECRET) } });
      const error = refusal(() => refused.container.resolve(One));
      expect(pathsOf(error)).to.deep.equal(['app.target.port']);
      expect(error.message).to.not.include(SECRET);
    });

    describe('checks against the class DI builds', () => {
      @NewInstance()
      @OptionsSchema({ type: 'object', required: ['region'], properties: { region: { type: 'string' }, port: { type: 'integer', default: 990 } } })
      class Replacement extends Checked {}

      const entry = { service: 'Checked', name: 'main', host: 'a.example' };
      const checkedByBoth = { ...entry, region: 'eu', port: 990, secure: true, tls: { minVersion: 1.2 } };

      it('a class registered over the named one', async () => {
        const { container } = await boot({ target: { ...entry, region: 'eu' } });
        container.register(Replacement).as(Checked);
        const { Target: target } = container.resolve(One);
        expect(target).to.be.instanceOf(Replacement);
        expect(target.Options).to.deep.equal(checkedByBoth);

        const refused = await boot({ target: entry });
        refused.container.register(Replacement).as(Checked);
        const error = refusal(() => refused.container.resolve(One));
        expect(pathsOf(error)).to.deep.equal(['app.target.region']);
        expect(error.message).to.include('class Replacement');
      });

      it('a class only a child container registers over it', async () => {
        const { container } = await boot({ target: { ...entry, region: 'eu' } });
        const child = container.child();
        child.register(Replacement).as(Checked);
        expect(child.resolve(One).Target.Options).to.deep.equal(checkedByBoth);

        const { Target: own } = container.resolve(One);
        expect(own).to.not.be.instanceOf(Replacement);
        expect(own.Options!.port).to.equal(21);
      });

      it('the named class when a factory is registered over it', async () => {
        const { container } = await boot({ target: { ...entry, port: '22' } });
        container.register((_: IContainer, options: StoreOptions) => new Unchecked(options)).as(Checked);
        const { Target: target } = container.resolve(One);
        expect(target).to.be.instanceOf(Unchecked);
        expect(target.Options).to.deep.equal({ ...entry, port: 22, secure: true, tls: { minVersion: 1.2 } });
      });
    });

    it('leaves an unknown service to the DI error', async () => {
      const { container } = await boot({ target: { service: 'Missing' } });
      expect(() => container.resolve(One)).to.throw(ServiceNotFound, 'Service Missing is not registered in DI container');
    });
  });
});
