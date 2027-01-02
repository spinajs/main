import 'mocha';
import { expect } from 'chai';
import _ from 'lodash';
import sinon from 'sinon';
import { DI } from '@spinajs/di';
import { InternalLogger } from '@spinajs/internal-logger';
import type { IContainer } from '@spinajs/di';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { BRANCHES_KEY, ConfigVar, Configuration, ConfigurationBranchResolver, ConfigurationSource, StaticConfigurationSource } from '@spinajs/configuration-common';

import { NoSource } from './fixtures.js';
import { FrameworkConfiguration } from '../src/configuration.js';
import { Config } from '../src/decorators.js';
import { InvalidConfiguration } from '../src/exception.js';
import { registerConfigurationSchema } from '../src/schemas.js';

const MAIL = {
  $id: 'test-branches-mail',
  $configurationModule: 'mail',
  type: 'object',
  additionalProperties: false,
  properties: { from: { type: 'string', pattern: '@' }, retries: { type: 'integer', minimum: 0 }, enabled: { type: 'boolean' } },
};

const TREE = (): Record<string, unknown> => ({
  mail: { from: 'noreply@app.test', retries: 3 },
  intl: { defaultLocale: 'en' },
  limits: { exports: 10, hosts: ['a.test', 'b.test'] },
  [BRANCHES_KEY]: {
    'tenant:acme': { mail: { from: 'hello@acme.test' }, limits: { hosts: ['acme.test'] } },
    'region:eu': { mail: { from: 'noreply@eu.app.test', retries: '5' } },
  },
});

class TenantResolver extends ConfigurationBranchResolver {
  public static current: string | undefined;
  public static calls = 0;
  public readonly priority = 100;
  public current(): string | undefined {
    TenantResolver.calls += 1;
    return TenantResolver.current;
  }
}

class RegionResolver extends ConfigurationBranchResolver {
  public static current: string | undefined;
  public readonly priority = 50;
  public current(): string | undefined {
    return RegionResolver.current;
  }
}

interface BootOptions {
  tree?: () => Record<string, unknown>;
  schema?: object;
  resolvers?: boolean;
  register?: (container: IContainer) => void;
}

// attachBranches() sorts the resolvers by priority, so this one makes a reload fail there once `failing` is set.
class FailingResolver extends ConfigurationBranchResolver {
  public static failing = false;
  public get priority(): number {
    if (FailingResolver.failing) throw new Error('the resolver cannot attach');
    return 0;
  }
  public current(): string | undefined {
    return undefined;
  }
}

const booted: IContainer[] = [];

async function boot(options: BootOptions = {}): Promise<FrameworkConfiguration> {
  const child = DI.child();
  booted.push(child);
  child.register(options.schema ?? MAIL).asValue('__configurationSchema__');
  child.register(NoSource).as(ConfigurationSource);
  if (options.resolvers !== false) {
    child.register(TenantResolver).as(ConfigurationBranchResolver);
    child.register(RegionResolver).as(ConfigurationBranchResolver);
  }
  options.register?.(child);
  const tree = options.tree ?? TREE;
  child
    .register(
      class extends FrameworkConfiguration {
        protected loadSources(): void {
          this.Sources = [];
        }

        protected onLoad(): unknown {
          return tree();
        }
      },
    )
    .as(Configuration);
  return (await child.resolve(Configuration)) as FrameworkConfiguration;
}

describe('configuration branches', () => {
  beforeEach(() => {
    TenantResolver.current = undefined;
    TenantResolver.calls = 0;
    RegionResolver.current = undefined;
    FailingResolver.failing = false;
  });

  afterEach(async () => {
    sinon.restore();
    for (const c of booted.splice(0).reverse()) await c.dispose();
  });

  describe('loading', () => {
    it('takes $branches out of the shared tree', async () => {
      const config = await boot();

      expect(config.get(BRANCHES_KEY)).to.equal(undefined);
      expect(Object.keys(config.RootConfig)).to.not.include(BRANCHES_KEY);
      expect(config.get('mail.from')).to.equal('noreply@app.test');
    });

    it('fails the load on a branch name that is not <kind>:<id> in lower case, naming it', async () => {
      const tree = () => ({ ...TREE(), [BRANCHES_KEY]: { 'Tenant:Acme': { mail: { from: 'x@acme.test' } } } });

      let error: unknown;
      try {
        await boot({ tree });
      } catch (e) {
        error = e;
      }
      expect(error).to.be.instanceOf(InvalidConfiguration);
      expect((error as Error).message).to.contain('Tenant:Acme');
    });

    it('fails the load when $branches is not an object', async () => {
      let error: unknown;
      try {
        await boot({ tree: () => ({ ...TREE(), [BRANCHES_KEY]: 'tenant:acme' }) });
      } catch (e) {
        error = e;
      }
      expect(error).to.be.instanceOf(InvalidConfiguration);
      expect((error as Error).message).to.contain(BRANCHES_KEY);
    });

    it('refuses alone a branch with a dotted root key or a value that is no object; the other branches load', async () => {
      const tree = () => ({ ...TREE(), [BRANCHES_KEY]: { 'tenant:dotted': { 'mail.from': 'x@dotted.test' }, 'tenant:flat': 'x@flat.test', 'tenant:acme': { mail: { from: 'hello@acme.test' } } } });
      const config = await boot({ tree });

      TenantResolver.current = 'tenant:dotted';
      expect(() => config.get('mail.from')).to.throw(InvalidConfiguration, 'tenant:dotted');
      TenantResolver.current = 'tenant:flat';
      expect(config.get('mail.from')).to.equal('noreply@app.test');
      TenantResolver.current = 'tenant:acme';
      expect(config.get('mail.from')).to.equal('hello@acme.test');
    });

    it('refuses alone a branch the schema refuses, naming the branch and the key; the boot goes on', async () => {
      const tree = () => ({ ...TREE(), [BRANCHES_KEY]: { 'tenant:bad': { mail: { from: 'not an address' }, intl: { defaultLocale: 'pl' } }, 'tenant:acme': { mail: { from: 'hello@acme.test' } } } });
      const config = await boot({ tree });

      TenantResolver.current = 'tenant:bad';
      expect(() => config.get('mail.from')).to.throw(InvalidConfiguration, /tenant:bad.*mail\.from|mail\.from.*tenant:bad/);
      expect(() => config.get('intl.defaultLocale')).to.throw(InvalidConfiguration, 'tenant:bad');
      expect(() => config.get('limits.exports')).to.not.throw();
      TenantResolver.current = 'tenant:acme';
      expect(config.get('mail.from')).to.equal('hello@acme.test');
      TenantResolver.current = undefined;
      expect(config.get('mail.from')).to.equal('noreply@app.test');
    });

    // A reserved key in a source tree never reaches the branch: the merge of sources (lodash) skips `__proto__`. The
    // reserved-key refusal is tested on checkBranchValues below and on a provider's values (branch 2).

    it('reads the branches again on a reload', async () => {
      let from = 'hello@acme.test';
      const config = await boot({ tree: () => ({ ...TREE(), [BRANCHES_KEY]: { 'tenant:acme': { mail: { from } } } }) });
      from = 'again@acme.test';

      await config.load();

      TenantResolver.current = 'tenant:acme';
      expect(config.get('mail.from')).to.equal('again@acme.test');
    });

    // StaticConfigurationSource answers the same object on every Load(), so mergeSource() must not take $branches out of it.
    it('lays the branches of a source merged after boot over the loaded ones, and reads them again on a reload', async () => {
      const given = { extra: { flag: 'shared' }, [BRANCHES_KEY]: { 'tenant:acme': { intl: { defaultLocale: 'pl' } } } };
      const config = await boot();

      await config.mergeSource(StaticConfigurationSource(given, 10));

      TenantResolver.current = 'tenant:acme';
      expect(config.get('intl.defaultLocale')).to.equal('pl');
      expect(config.get('mail.from')).to.equal('hello@acme.test');
      expect(config.get('extra.flag')).to.equal('shared');

      await config.load();

      expect(config.get('intl.defaultLocale')).to.equal('pl');
      expect(config.get('mail.from')).to.equal('hello@acme.test');
      expect(given).to.have.property(BRANCHES_KEY);
    });

    it('keeps the previous tree and branches when a reload fails while it attaches the branches', async () => {
      let suffix = 'old';
      const tree = () => ({ ...TREE(), mail: { from: `${suffix}@app.test` }, [BRANCHES_KEY]: { 'tenant:acme': { mail: { from: `${suffix}@acme.test` } } } });
      const config = await boot({ tree, register: (c) => c.register(FailingResolver).as(ConfigurationBranchResolver) });
      suffix = 'new';
      FailingResolver.failing = true;

      let error: unknown;
      try {
        await config.load();
      } catch (e) {
        error = e;
      }
      FailingResolver.failing = false;

      expect((error as Error).message).to.equal('the resolver cannot attach');
      expect(config.get('mail.from')).to.equal('old@app.test');
      TenantResolver.current = 'tenant:acme';
      expect(config.get('mail.from')).to.equal('old@acme.test');
    });

    it('warns once, naming the branch and the path, for a branch key the closed schema does not declare', async () => {
      const warn = sinon.stub(InternalLogger, 'warn');
      const config = await boot({ tree: () => ({ ...TREE(), [BRANCHES_KEY]: { 'tenant:acme': { mail: { form: 'typo@acme.test', retries: 4 } } } }) });

      const dropped = warn.getCalls().filter((call) => _.isEqual(call.args[0], { branch: 'tenant:acme', path: 'mail.form' }));
      expect(dropped).to.have.length(1);
      TenantResolver.current = 'tenant:acme';
      expect(config.get('mail')).to.deep.equal({ from: 'noreply@app.test', retries: 4 });
    });
  });

  describe('checkBranchValues() and check()', () => {
    it('answers the values as the schema accepts them together: coerced, undeclared keys removed', async () => {
      const config = await boot();

      const checked = config.checkBranchValues(new Map<string, unknown>([['mail.retries', '5'], ['mail.enabled', 'false'], ['mail', { from: 'b@acme.test', extra: true }]]));

      // In the caller's order (review R1), whatever order the check lays them in.
      expect([...checked]).to.deep.equal([
        ['mail.retries', 5],
        ['mail.enabled', false],
        ['mail', { from: 'b@acme.test', retries: 5, enabled: false }],
      ]);
      expect(config.check('mail.enabled', 'false')).to.equal(false);
      expect(config.get('mail.retries')).to.equal(3);
    });

    it('leaves out a path whose key the closed schema does not declare, instead of answering undefined for it', async () => {
      const config = await boot();

      expect([...config.checkBranchValues(new Map<string, unknown>([['mail.form', 'typo@acme.test'], ['mail.retries', 4]]))]).to.deep.equal([['mail.retries', 4]]);
      expect(config.check('mail.form', 'typo@acme.test')).to.equal(undefined);
    });

    it('answers a copy where no schema applies', async () => {
      const config = await boot();
      const value = { max: 3 };

      const checked = config.check('limits.exports', value);

      expect(checked).to.deep.equal({ max: 3 });
      expect(checked).to.not.equal(value);
    });

    it('throws InvalidConfiguration naming the key for a refused value or a reserved key, InvalidArgument for an empty path', async () => {
      const config = await boot();

      expect(() => config.check('mail.from', 'not an address')).to.throw(InvalidConfiguration, 'mail.from');
      expect(() => config.checkBranchValues(new Map([['mail.__proto__.x', 1]]))).to.throw(InvalidConfiguration, '__proto__');
      expect(() => config.check([], 1)).to.throw(InvalidArgument);
      expect(() => config.checkBranchValues(new Map([['mail..from', 1]]))).to.throw(InvalidArgument);
    });

    describe('with a class instance of the shared tree above the path', () => {
      class Transport {
        public host = 'smtp.app.test';
        public port = 25;
      }
      const OPEN_MAIL = { ...MAIL, additionalProperties: true, properties: { ...MAIL.properties, transport: { type: 'object', properties: { host: { type: 'string' }, port: { type: 'integer' } } } } };

      async function bootWith(transport: object, branches: Record<string, unknown> = {}): Promise<FrameworkConfiguration> {
        return boot({ tree: () => ({ ...TREE(), mail: { from: 'noreply@app.test', transport }, [BRANCHES_KEY]: branches }), schema: OPEN_MAIL });
      }

      it('a source branch value never reaches the shared instance', async () => {
        const transport = new Transport();
        const config = await bootWith(transport, { 'tenant:acme': { mail: { transport: { host: 'smtp.acme.test', port: '2525' } } } });

        expect(config.get('mail.transport')).to.equal(transport);
        expect(config.get('mail.transport.host')).to.equal('smtp.app.test');
        expect({ ...transport }).to.deep.equal({ host: 'smtp.app.test', port: 25 });
        TenantResolver.current = 'tenant:acme';
        expect(config.get('mail.transport.host')).to.equal('smtp.acme.test');
        expect(config.get('mail.transport.port')).to.equal(2525);
        expect(config.get('mail.transport')).to.be.instanceOf(Transport);
      });

      it('check() answers the coerced value and leaves the shared instance untouched', async () => {
        const transport = new Transport();
        const config = await bootWith(transport);

        expect(config.check('mail.transport.port', '2525')).to.equal(2525);
        expect(config.checkBranchValues(new Map<string, unknown>([['mail.transport.host', 42]])).get('mail.transport.host')).to.equal('42');
        expect({ ...transport }).to.deep.equal({ host: 'smtp.app.test', port: 25 });
      });

      it('setBranch() leaves the shared instance untouched and the branch reads the value', async () => {
        const transport = new Transport();
        const config = await bootWith(transport);

        config.setBranch('tenant:acme', 'mail.transport.host', 'smtp.set.test');

        expect({ ...transport }).to.deep.equal({ host: 'smtp.app.test', port: 25 });
        TenantResolver.current = 'tenant:acme';
        expect(config.get('mail.transport.host')).to.equal('smtp.set.test');
      });

      it('two paths under one instance and a path two levels below it leave the instance and its objects untouched', async () => {
        class TlsTransport extends Transport {
          public tls = { rejectUnauthorized: true };
        }
        const transport = new TlsTransport();
        const tls = transport.tls;
        const config = await bootWith(transport, { 'tenant:acme': { mail: { transport: { host: 'smtp.acme.test', port: 2525, tls: { rejectUnauthorized: false } } } } });

        expect({ ...transport }).to.deep.equal({ host: 'smtp.app.test', port: 25, tls: { rejectUnauthorized: true } });
        expect(transport.tls).to.equal(tls);
        TenantResolver.current = 'tenant:acme';
        expect(config.get('mail.transport')).to.deep.include({ host: 'smtp.acme.test', port: 2525, tls: { rejectUnauthorized: false } });
      });

      it('a branch is refused alone when a getter of an instance above its path cannot read the copy', async () => {
        class Vault {
          #host = 'smtp.app.test';
          public get host(): string {
            return this.#host;
          }
        }
        const vault = new Vault();
        const branches = { 'tenant:acme': { mail: { transport: { port: 2525 } } }, 'region:eu': { mail: { from: 'eu@app.test' } } };
        sinon.stub(InternalLogger, 'error');
        const config = await bootWith(vault, branches);

        TenantResolver.current = 'tenant:acme';
        expect(() => config.get('mail.from')).to.throw(InvalidConfiguration, /tenant:acme.*could not be copied/);
        TenantResolver.current = undefined;
        RegionResolver.current = 'region:eu';
        expect(config.get('mail.from')).to.equal('eu@app.test');
        RegionResolver.current = undefined;
        expect(config.get('mail.transport')).to.equal(vault);
        expect(config.get('mail.transport.host')).to.equal('smtp.app.test');
      });

      it('a branch is refused alone when its path goes through a getter of a copied instance', async () => {
        class Vault {
          #tls = { rejectUnauthorized: true };
          public get tls(): { rejectUnauthorized: boolean } {
            return this.#tls;
          }
        }
        const vault = new Vault();
        const branches = { 'tenant:acme': { mail: { transport: { tls: { rejectUnauthorized: false } } } }, 'region:eu': { mail: { from: 'eu@app.test' } } };
        sinon.stub(InternalLogger, 'error');
        const config = await bootWith(vault, branches);

        TenantResolver.current = 'tenant:acme';
        expect(() => config.get('mail.from')).to.throw(InvalidConfiguration, /tenant:acme.*could not be copied.*private/);
        TenantResolver.current = undefined;
        RegionResolver.current = 'region:eu';
        expect(config.get('mail.from')).to.equal('eu@app.test');
        RegionResolver.current = undefined;
        expect(config.get('mail.transport.tls')).to.deep.equal({ rejectUnauthorized: true });
      });
    });

    it('throws InvalidOperation while the configuration loads', async () => {
      let during: unknown;
      const loaded: { config?: FrameworkConfiguration } = {};
      const config = await boot({
        tree: () => {
          if (loaded.config !== undefined) {
            try {
              loaded.config.check('mail.retries', 1);
            } catch (e) {
              during = e;
            }
          }
          return TREE();
        },
      });
      loaded.config = config;

      await config.load();

      expect(during).to.be.instanceOf(InvalidOperation);
    });
  });

  describe('a schema registered after boot', () => {
    const LIMITS = {
      $id: 'test-branches-limits',
      $configurationModule: 'limits',
      type: 'object',
      additionalProperties: false,
      properties: {
        exports: { type: 'integer' },
        hosts: { type: 'array', items: { type: 'string' } },
        rules: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, weight: { type: 'integer', default: 1 } } } },
      },
    };

    const lastBooted = (): IContainer => booted[booted.length - 1];

    it('checks the branch values of its module again: coerced, defaults filled, an undeclared key removed with one warning', async () => {
      const config = await boot({ tree: () => ({ ...TREE(), [BRANCHES_KEY]: { 'tenant:acme': { limits: { exports: '5', rules: [{ name: 'eu' }], typo: 1 } } } }) });
      const warn = sinon.stub(InternalLogger, 'warn');

      registerConfigurationSchema(LIMITS, lastBooted());

      TenantResolver.current = 'tenant:acme';
      expect(config.get('limits.exports')).to.equal(5);
      expect(config.get('limits.rules')).to.deep.equal([{ name: 'eu', weight: 1 }]);
      expect(config.get('limits.typo')).to.equal(undefined);
      expect(warn.getCalls().filter((call) => _.isEqual(call.args[0], { branch: 'tenant:acme', path: 'limits.typo' }))).to.have.length(1);
    });

    it('refuses alone a branch whose values of its module it refuses; the other branches and the shared tree still read', async () => {
      const tree = () => ({ ...TREE(), [BRANCHES_KEY]: { 'tenant:bad': { limits: { exports: 'many' } }, 'tenant:acme': { limits: { exports: 7 } } } });
      const config = await boot({ tree });
      sinon.stub(InternalLogger, 'error');

      expect(() => registerConfigurationSchema(LIMITS, lastBooted())).to.not.throw();

      TenantResolver.current = 'tenant:bad';
      expect(() => config.get('limits.exports')).to.throw(InvalidConfiguration, /tenant:bad.*limits\.exports/);
      expect(config.get('mail.from')).to.equal('noreply@app.test');
      TenantResolver.current = 'tenant:acme';
      expect(config.get('limits.exports')).to.equal(7);
      TenantResolver.current = undefined;
      expect(config.get('limits.exports')).to.equal(10);
    });

    it('that refuses the shared tree leaves the branches alone, and checks them once a change makes the module valid', async () => {
      const tree = () => ({ ...TREE(), limits: { exports: 10, hosts: 'not an array' }, [BRANCHES_KEY]: { 'tenant:acme': { limits: { exports: '5' }, intl: { defaultLocale: 'pl' } } } });
      const config = await boot({ tree });
      sinon.stub(InternalLogger, 'error');

      expect(() => registerConfigurationSchema(LIMITS, lastBooted())).to.throw(InvalidConfiguration, 'limits.hosts');

      TenantResolver.current = 'tenant:acme';
      expect(config.get('intl.defaultLocale')).to.equal('pl');
      expect(() => config.get('limits.exports')).to.throw(InvalidConfiguration, 'limits.hosts');

      config.set('limits.hosts', ['a.test']);

      expect(config.get('limits.exports')).to.equal(5);
      expect(config.get('intl.defaultLocale')).to.equal('pl');
    });

    it('checks a branch value above its module', async () => {
      const BACKOFF = { $id: 'test-branches-backoff', $configurationModule: 'limits.backoff', type: 'object', properties: { max: { type: 'integer' }, base: { type: 'integer', default: 2 } } };
      const config = await boot();
      config.setBranch('tenant:acme', 'limits', { exports: 10, backoff: { max: '9' } });

      registerConfigurationSchema(BACKOFF, lastBooted());

      TenantResolver.current = 'tenant:acme';
      expect(config.get('limits.backoff')).to.deep.equal({ max: 9, base: 2 });
    });

    it('keeps a branch refused at load refused, with the roots it was refused for', async () => {
      const config = await boot({ tree: () => ({ ...TREE(), [BRANCHES_KEY]: { 'tenant:bad': { mail: { from: 'not an address' } } } }) });
      sinon.stub(InternalLogger, 'error');
      config.setBranch('tenant:bad', 'limits.exports', 'many');

      registerConfigurationSchema(LIMITS, lastBooted());

      TenantResolver.current = 'tenant:bad';
      expect(() => config.get('mail.from')).to.throw(InvalidConfiguration, 'tenant:bad');
    });
  });

  describe('reading', () => {
    it('with no branch in any source asks no resolver and reads the shared tree', async () => {
      const config = await boot({ tree: () => ({ mail: { from: 'noreply@app.test' } }) });
      TenantResolver.current = 'tenant:acme';

      expect(config.get('mail.from')).to.equal('noreply@app.test');
      expect(config.isBranched('mail.from')).to.equal(false);
      expect(TenantResolver.calls).to.equal(0);
    });

    it('a read of a root no branch sets asks no resolver', async () => {
      const config = await boot();
      TenantResolver.current = 'tenant:acme';

      expect(config.get('intl.defaultLocale')).to.equal('en');
      expect(TenantResolver.calls).to.equal(0);
    });

    it('answers the shared tree outside every branch', async () => {
      const config = await boot();

      expect(config.get('mail')).to.deep.equal({ from: 'noreply@app.test', retries: 3 });
      expect(config.activeBranches()).to.deep.equal([]);
    });

    it("inside a branch answers its value, lays it into a parent read, and replaces an array whole", async () => {
      const config = await boot();
      TenantResolver.current = 'tenant:acme';

      expect(config.get('mail.from')).to.equal('hello@acme.test');
      expect(config.get(['mail', 'from'])).to.equal('hello@acme.test');
      expect(config.get('mail')).to.deep.equal({ from: 'hello@acme.test', retries: 3 });
      expect(config.get('limits')).to.deep.equal({ exports: 10, hosts: ['acme.test'] });
      expect(config.get('mail.missing', 'fallback')).to.equal('fallback');
    });

    it('serves the checked value: a string the schema coerces is served coerced', async () => {
      const config = await boot();
      RegionResolver.current = 'region:eu';

      expect(config.get('mail.retries')).to.equal(5);
    });

    it('lets the stronger branch win and the weaker fill what it does not set', async () => {
      const config = await boot();
      RegionResolver.current = 'region:eu';
      TenantResolver.current = 'tenant:acme';

      expect(config.activeBranches()).to.deep.equal(['region:eu', 'tenant:acme']);
      expect(config.get('mail')).to.deep.equal({ from: 'hello@acme.test', retries: 5 });
    });

    it('a branch the sources do not know answers the shared tree', async () => {
      const config = await boot();

      TenantResolver.current = 'tenant:unknown';
      expect(config.get('mail.from')).to.equal('noreply@app.test');
    });

    it('throws on a malformed name from a resolver instead of answering the shared values', async () => {
      const config = await boot();
      const refused = 'TenantResolver names the branch "tenant:ACME", which is not a valid branch name';

      TenantResolver.current = 'tenant:ACME';
      expect(() => config.activeBranches()).to.throw(InvalidArgument, refused);
      expect(() => config.get('mail.from')).to.throw(InvalidArgument, refused);
      expect(config.get('intl.defaultLocale')).to.equal('en');
    });

    // An array a branch sets is returned as the branch holds it, as the shared tree returns its own arrays (review R13).
    it('a mutated parent read changes no other read, and an array of a branch is never the shared array', async () => {
      const config = await boot();
      TenantResolver.current = 'tenant:acme';

      config.get<Record<string, unknown>>('mail').from = 'mutated';
      config.get<string[]>('limits.hosts').push('evil.test');

      expect(config.get('mail.from')).to.equal('hello@acme.test');
      TenantResolver.current = undefined;
      expect(config.get('mail')).to.deep.equal({ from: 'noreply@app.test', retries: 3 });
      expect(config.get('limits.hosts')).to.deep.equal(['a.test', 'b.test']);
    });

    it('a class instance with #private fields beside a branch value is the shared tree’s own instance', async () => {
      class Secret {
        #value = 'hidden';
        public reveal(): string {
          return this.#value;
        }
      }
      const secret = new Secret();
      const config = await boot({ tree: () => ({ ...TREE(), mail: { from: 'noreply@app.test', retries: 3, secret } }), schema: { ...MAIL, additionalProperties: true } });
      TenantResolver.current = 'tenant:acme';

      const mail = config.get<{ secret: Secret }>('mail');

      expect(mail.secret).to.equal(secret);
      expect(mail.secret.reveal()).to.equal('hidden');
    });

    it('isBranched answers by root, false for the empty path', async () => {
      const config = await boot();

      expect(config.isBranched('mail.retries')).to.equal(true);
      expect(config.isBranched(['limits', 'exports'])).to.equal(true);
      expect(config.isBranched('intl')).to.equal(false);
      expect(config.isBranched('')).to.equal(false);
    });

    describe('withoutBranches()', () => {
      class Mailer {
        @Config('mail.from')
        public From: string;
      }

      it('answers the shared values for get and @Config, also after an await and in a nested call', async () => {
        const config = await boot();
        const mailer = booted[booted.length - 1].resolve(Mailer);
        TenantResolver.current = 'tenant:acme';

        const read = () => [config.get('mail.from'), mailer.From, config.activeBranches()];
        const shared = ['noreply@app.test', 'noreply@app.test', []];
        const nested = await config.withoutBranches(async () => {
          const before = read();
          await new Promise((resolve) => setImmediate(resolve));
          return [before, config.withoutBranches(read), read()];
        });

        expect(nested).to.deep.equal([shared, shared, shared]);
        expect(read()).to.deep.equal(['hello@acme.test', 'hello@acme.test', ['tenant:acme']]);
      });

      it('a @Config property with `branches: false` answers the shared value in every branch', async () => {
        class Limits {
          @Config('mail.from', { branches: false })
          public From: string;
          @Config('mail.missing', { branches: false, defaultValue: 'fallback' })
          public Missing: string;
        }
        await boot();
        const limits = booted[booted.length - 1].resolve(Limits);
        TenantResolver.current = 'tenant:acme';

        expect([limits.From, limits.Missing]).to.deep.equal(['noreply@app.test', 'fallback']);
      });

      it('leaves the reads outside it in their branch while it runs, and after it throws', async () => {
        const config = await boot();
        TenantResolver.current = 'tenant:acme';
        let finish = () => {};

        const running = config.withoutBranches(async () => {
          await new Promise<void>((resolve) => (finish = resolve));
          return config.get('mail.from');
        });
        expect(config.get('mail.from')).to.equal('hello@acme.test');
        finish();

        expect(await running).to.equal('noreply@app.test');
        expect(() =>
          config.withoutBranches(() => {
            throw new Error('refused');
          }),
        ).to.throw('refused');
        expect(config.get('mail.from')).to.equal('hello@acme.test');
      });

      it('covers the configuration of another container, and a branch that is refused or has no valid name', async () => {
        const config = await boot();
        const other = await boot({ tree: () => ({ ...TREE(), [BRANCHES_KEY]: { 'tenant:bad': { mail: { from: 'not an address' } } } }) });

        for (const name of ['tenant:bad', 'tenant:ACME']) {
          TenantResolver.current = name;
          expect(() => other.get('mail.from')).to.throw();
          expect(config.withoutBranches(() => other.get<string>('mail.from'))).to.equal('noreply@app.test');
        }
      });
    });

    it('set, merge and the schema checks work on the shared tree only', async () => {
      const config = await boot();
      TenantResolver.current = 'tenant:acme';

      config.merge('mail', { retries: 7 });

      TenantResolver.current = undefined;
      expect(config.get('mail')).to.deep.equal({ from: 'noreply@app.test', retries: 7 });
    });

    // CB-D6b: fs-path:// answers null until the fs service is up, which is after the configuration resolved.
    it('resolves on every read a protocol value of a branch that was not ready at load, and answers the default until it is', async () => {
      let dir: string | null = null;
      const tree = () => ({ ...TREE(), [BRANCHES_KEY]: { 'tenant:acme': { limits: { dir: new ConfigVar(() => dir) } } } });
      const config = await boot({ tree });
      TenantResolver.current = 'tenant:acme';

      expect(config.get('limits.dir')).to.equal(null);
      expect(config.get('limits.dir', '/fallback')).to.equal('/fallback');

      dir = '/acme';

      expect(config.get('limits.dir', '/fallback')).to.equal('/acme');
      expect(config.get('limits')).to.deep.equal({ exports: 10, hosts: ['a.test', 'b.test'], dir: '/acme' });
    });

    it('the empty path is never branched', async () => {
      const config = await boot();
      TenantResolver.current = 'tenant:acme';

      // As without branches: lodash answers undefined for an empty path.
      expect(config.get([])).to.equal(undefined);
      expect(TenantResolver.calls).to.equal(0);
    });
  });
});
