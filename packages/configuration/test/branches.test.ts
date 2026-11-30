import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { BRANCHES_KEY, Configuration, ConfigurationBranchResolver, ConfigurationSource } from '@spinajs/configuration-common';

import { NoSource } from './fixtures.js';
import { FrameworkConfiguration } from '../src/configuration.js';
import { InvalidConfiguration } from '../src/exception.js';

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
  });

  afterEach(async () => {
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
});
