import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { InternalLogger } from '@spinajs/internal-logger';
import { BRANCHES_KEY, Configuration, ConfigurationBranchProvider, ConfigurationBranchResolver, ConfigurationSource, StaticConfigurationSource } from '@spinajs/configuration-common';

import { NoSource } from './fixtures.js';
import { FrameworkConfiguration } from '../src/configuration.js';
import { InvalidConfiguration } from '../src/exception.js';
import { registerConfigurationSchema } from '../src/schemas.js';

const MAIL = {
  $id: 'test-branch-providers-mail',
  $configurationModule: 'mail',
  type: 'object',
  properties: { from: { type: 'string', pattern: '@' }, retries: { type: 'integer', minimum: 0 }, enabled: { type: 'boolean' } },
};

// Each value alone passes over the shared `mail`; `enabled: true` with `retries: 0` together does not.
const MAIL_PAIR = {
  ...MAIL,
  $id: 'test-branch-providers-mail-pair',
  if: { properties: { enabled: { const: true } }, required: ['enabled'] },
  then: { properties: { retries: { minimum: 1 } } },
};

const MAIL_CLOSED = { ...MAIL, $id: 'test-branch-providers-mail-closed', additionalProperties: false };

const INTL = {
  $id: 'test-branch-providers-intl',
  $configurationModule: 'intl',
  type: 'object',
  properties: { defaultLocale: { type: 'string', pattern: '^[a-z]{2}$' }, maxAge: { type: 'integer' } },
};

const TREE = (): Record<string, unknown> => ({
  mail: { from: 'noreply@app.test', retries: 3 },
  intl: { defaultLocale: 'en' },
  [BRANCHES_KEY]: { 'kind:a': { mail: { from: 'source@a.test', retries: 4 } } },
});

let tree = TREE;

class FixedResolver extends ConfigurationBranchResolver {
  public static current: string | undefined;
  public readonly priority = 100;
  public current(): string | undefined {
    return FixedResolver.current;
  }
}

/** Answers `values[branch]` for `kind:*`; throws for a branch listed in `missing`. */
class FixedProvider extends ConfigurationBranchProvider {
  public static values = new Map<string, ReadonlyMap<string, unknown>>();
  public static missing = new Set<string>();
  public static rootSet = new Set(['mail']);
  public static attached = 0;
  public static asked = 0;
  public static failAttach = false;

  public attach(): void {
    if (FixedProvider.failAttach) throw new InvalidOperation('the provider cannot attach');
    FixedProvider.attached += 1;
  }

  public roots(): ReadonlySet<string> {
    return FixedProvider.rootSet;
  }

  public provides(branch: string): boolean {
    return branch.startsWith('kind:');
  }

  public valuesOf(branch: string): ReadonlyMap<string, unknown> | undefined {
    FixedProvider.asked += 1;
    if (FixedProvider.missing.has(branch)) throw new InvalidOperation(`values of ${branch} are not loaded`);
    return FixedProvider.values.get(branch);
  }
}

const booted: IContainer[] = [];

async function boot(schema: object = MAIL): Promise<FrameworkConfiguration> {
  const child = DI.child();
  booted.push(child);
  child.register(schema).asValue('__configurationSchema__');
  child.register(NoSource).as(ConfigurationSource);
  child.register(FixedResolver).as(ConfigurationBranchResolver);
  child.register(FixedProvider).as(ConfigurationBranchProvider);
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

describe('configuration branch providers', () => {
  beforeEach(() => {
    FixedResolver.current = undefined;
    FixedProvider.values = new Map();
    FixedProvider.missing = new Set();
    FixedProvider.rootSet = new Set(['mail']);
    FixedProvider.attached = 0;
    FixedProvider.asked = 0;
    FixedProvider.failAttach = false;
    tree = TREE;
  });

  afterEach(async () => {
    sinon.restore();
    for (const c of booted.splice(0).reverse()) await c.dispose();
  });

  it('attaches the provider on boot and on every reload, and treats its roots as branched', async () => {
    const config = await boot();
    expect(FixedProvider.attached).to.equal(1);

    await config.load();

    expect(FixedProvider.attached).to.equal(2);
    expect(config.isBranched('mail.enabled')).to.equal(true);
  });

  it("lays a provider's values over the same branch's source values", async () => {
    const config = await boot();
    FixedProvider.values.set('kind:a', new Map([['mail.from', 'runtime@a.test']]));
    FixedResolver.current = 'kind:a';

    expect(config.get('mail')).to.deep.equal({ from: 'runtime@a.test', retries: 4 });
  });

  it('serves the checked value and checks one map once', async () => {
    const config = await boot();
    FixedProvider.values.set('kind:b', new Map<string, unknown>([['mail.enabled', 'false'], ['mail.retries', '6']]));
    FixedResolver.current = 'kind:b';
    const check = sinon.spy(config, 'checkBranchValues');

    expect(config.get('mail.enabled')).to.equal(false);
    expect(config.get('mail.retries')).to.equal(6);
    expect(check.callCount).to.equal(1);

    FixedProvider.values.set('kind:b', new Map<string, unknown>([['mail.retries', '8']]));
    expect(config.get('mail.retries')).to.equal(8);
    expect(check.callCount).to.equal(2);
  });

  it('a provided value under a class instance of the shared tree leaves that instance untouched', async () => {
    class Transport {
      public host = 'smtp.app.test';
    }
    const transport = new Transport();
    tree = () => ({ ...TREE(), mail: { from: 'noreply@app.test', retries: 3, transport } });
    const config = await boot({ ...MAIL, properties: { ...MAIL.properties, transport: { type: 'object', properties: { host: { type: 'string' } } } } });
    FixedProvider.values.set('kind:b', new Map<string, unknown>([['mail.transport.host', 42]]));
    FixedResolver.current = 'kind:b';

    expect(config.get('mail.transport.host')).to.equal('42');
    expect({ ...transport }).to.deep.equal({ host: 'smtp.app.test' });
    FixedResolver.current = undefined;
    expect(config.get('mail.transport')).to.equal(transport);
  });

  it('checks a map served before a schema for its root arrives again at the next read', async () => {
    FixedProvider.rootSet = new Set(['intl']);
    const config = await boot();
    FixedProvider.values.set('kind:b', new Map<string, unknown>([['intl.maxAge', '5'], ['intl.defaultLocale', 'not a locale']]));
    FixedResolver.current = 'kind:b';
    expect(config.get('intl.maxAge')).to.equal('5');
    const warn = sinon.stub(InternalLogger, 'warn');

    registerConfigurationSchema(INTL, booted[booted.length - 1]);

    expect(config.get('intl.maxAge')).to.equal(5);
    expect(config.get('intl.defaultLocale')).to.equal('en');
    expect(warn.getCalls().filter((c) => (c.args[0] as { path?: string }).path === 'intl.defaultLocale')).to.have.lengthOf(1);
  });

  it('checks a map again after mergeSource', async () => {
    const config = await boot();
    FixedProvider.values.set('kind:b', new Map<string, unknown>([['mail.retries', '6']]));
    FixedResolver.current = 'kind:b';
    const check = sinon.spy(config, 'checkBranchValues');
    expect(config.get('mail.retries')).to.equal(6);
    expect(config.get('mail.retries')).to.equal(6);
    expect(check.callCount).to.equal(1);

    await config.mergeSource(StaticConfigurationSource({ extra: { flag: true } }, 10));

    expect(config.get('mail.retries')).to.equal(6);
    expect(check.callCount).to.equal(2);
  });

  it('drops a refused value for its path only, with one warning per map', async () => {
    const config = await boot();
    FixedProvider.values.set('kind:b', new Map<string, unknown>([['mail.from', 'not an address'], ['mail.retries', '6']]));
    FixedResolver.current = 'kind:b';
    const warn = sinon.stub(InternalLogger, 'warn');

    expect(config.get('mail.from')).to.equal('noreply@app.test');
    expect(config.get('mail.retries')).to.equal(6);
    expect(config.get('mail.from')).to.equal('noreply@app.test');
    expect(warn.getCalls().filter((c) => (c.args[0] as { path?: string }).path === 'mail.from')).to.have.lengthOf(1);
  });

  it('drops a provided value that holds a reserved key, and touches no prototype', async () => {
    const config = await boot();
    const evil = JSON.parse('{"opts": {"__proto__": {"polluted": true}}}') as unknown;
    FixedProvider.values.set('kind:e', new Map<string, unknown>([['mail.from', 'e@e.test'], ['mail', evil]]));
    FixedResolver.current = 'kind:e';
    sinon.stub(InternalLogger, 'warn');

    expect(config.get('mail.from')).to.equal('e@e.test');
    expect(config.get('mail')).to.deep.equal({ from: 'e@e.test', retries: 3 });
    expect(({} as Record<string, unknown>).polluted).to.equal(undefined);
  });

  it('fails closed: a provider that throws fails the read, but only of a root it lists', async () => {
    const config = await boot();
    FixedProvider.missing.add('kind:c');
    FixedResolver.current = 'kind:c';

    expect(() => config.get('mail.from')).to.throw(InvalidOperation, 'kind:c');
    expect(config.get('intl.defaultLocale')).to.equal('en');
  });

  it('while the configuration loads answers a map checked before and refuses a new one', async () => {
    const config = await boot();
    const checkedBefore = new Map<string, unknown>([['mail.retries', '6']]);
    FixedProvider.values.set('kind:b', checkedBefore);
    FixedResolver.current = 'kind:b';
    expect(config.get('mail.retries')).to.equal(6);
    Reflect.set(config, 'Loading', true);

    try {
      expect(config.get('mail.retries')).to.equal(6);
      FixedProvider.values.set('kind:b', new Map<string, unknown>([['mail.retries', '7']]));
      expect(() => config.get('mail.retries')).to.throw(InvalidOperation);
    } finally {
      Reflect.set(config, 'Loading', false);
    }
  });

  it('setBranch sets a checked value in a branch, removes the paths below it, and refuses what the schema refuses', async () => {
    const config = await boot();
    FixedResolver.current = 'kind:a';

    expect(config.setBranch('kind:a', 'mail.retries', '9')).to.equal(true);
    expect(config.get('mail.retries')).to.equal(9);
    // The value the branch already holds is not checked again (the watch poll sets it on every run).
    const check = sinon.spy(config, 'checkBranchValues');
    expect(config.setBranch('kind:a', 'mail.retries', 9)).to.equal(true);
    expect(check.callCount).to.equal(0);
    // An object value replaces the whole object at its path, as the most specific value at or above a read does.
    config.setBranch('kind:a', 'mail', { from: 'whole@a.test' });
    expect(config.get('mail')).to.deep.equal({ from: 'whole@a.test' });
    expect(() => config.setBranch('kind:a', 'mail.from', 'not an address')).to.throw(InvalidConfiguration, 'mail.from');
    expect(config.get('mail.from')).to.equal('whole@a.test');
    expect(() => config.setBranch('Kind:A', 'mail.from', 'x@a.test')).to.throw(InvalidArgument);
    config.setBranch('kind:new', 'intl.defaultLocale', 'pl');
    FixedResolver.current = 'kind:new';
    expect(config.get('intl.defaultLocale')).to.equal('pl');
  });

  it('serves no value of a root whose values the schemas refuse together, and keeps the other roots', async () => {
    FixedProvider.rootSet = new Set(['mail', 'intl']);
    const config = await boot(MAIL_PAIR);
    FixedProvider.values.set(
      'kind:a',
      new Map<string, unknown>([
        ['mail.enabled', true],
        ['mail.retries', 0],
        ['intl.defaultLocale', 'pl'],
      ]),
    );
    FixedResolver.current = 'kind:a';
    const warn = sinon.stub(InternalLogger, 'warn');

    expect(config.get('mail')).to.deep.equal({ from: 'source@a.test', retries: 4 });
    expect(config.get('intl.defaultLocale')).to.equal('pl');
    expect(warn.getCalls().filter((c) => (c.args[0] as { root?: string }).root === 'mail')).to.have.lengthOf(1);
  });

  it("makes a root branched by the provider's roots alone", async () => {
    FixedProvider.rootSet = new Set(['intl']);
    const config = await boot();
    FixedProvider.values.set('kind:b', new Map<string, unknown>([['intl.defaultLocale', 'pl']]));

    expect(config.isBranched('intl.defaultLocale')).to.equal(true);
    FixedResolver.current = 'kind:b';
    expect(config.get('intl.defaultLocale')).to.equal('pl');
    FixedResolver.current = undefined;
    expect(config.get('intl.defaultLocale')).to.equal('en');
  });

  it('keeps the previous tree, branches and provided values when a provider cannot attach on a reload', async () => {
    const config = await boot();
    FixedProvider.values.set('kind:a', new Map<string, unknown>([['mail.enabled', 'true']]));
    FixedResolver.current = 'kind:a';
    expect(config.get('mail.enabled')).to.equal(true);
    tree = () => ({ mail: { from: 'changed@app.test' }, [BRANCHES_KEY]: { 'kind:a': { mail: { from: 'changed@a.test' } } } });
    FixedProvider.failAttach = true;

    let error: unknown;
    try {
      await config.load();
    } catch (e) {
      error = e;
    }

    expect(error).to.be.instanceOf(InvalidOperation);
    expect(config.get('mail')).to.deep.equal({ from: 'source@a.test', retries: 4, enabled: true });
    FixedResolver.current = undefined;
    expect(config.get('mail.from')).to.equal('noreply@app.test');
    expect(config.get('intl.defaultLocale')).to.equal('en');
  });

  it('setBranch refuses a key a closed schema does not declare and leaves the branch as it was', async () => {
    const config = await boot(MAIL_CLOSED);
    FixedResolver.current = 'kind:a';

    expect(() => config.setBranch('kind:a', 'mail.nope', 1)).to.throw(InvalidConfiguration, 'mail.nope');
    expect(config.get('mail')).to.deep.equal({ from: 'source@a.test', retries: 4 });
  });
});
