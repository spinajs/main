import 'mocha';
import { expect } from 'chai';
import { AUTHZ_CONFIGURATION_SCHEMA, AuthorizationModel, AuthzConfigError, AuthzClock, AuthzDomains, AuthzService, ChangeBus, DefaultAuthzDomains, DefaultAuthzService, InProcessChangeBus, SystemClock } from '@spinajs/authz';
import { bootConfiguration, fakeModelInitContext, installTestLog, userPrincipal } from '@spinajs/authz-testing';
import { CONFIGURATION_SCHEMA, ConfigurationSource, InvalidConfiguration, JsFileSource } from '@spinajs/configuration';
import type { Configuration, IConfigurationSchema } from '@spinajs/configuration';
import { Container } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';

import { AUTHZ_REBAC_CONFIGURATION_SCHEMA, MemoryTupleStore, RebacModel } from '../../src/index.js';

const DEFAULTS = { store: 'DbTupleStore', limit: { maxDepth: 8, maxCalls: 10_000 }, namespaces: {}, permissions: {}, caveats: {} };
const TOKEN_SCHEMA = { $id: 'test/authz-token', $configurationModule: 'authz.token', type: 'object' };
const PERMISSIONS = { 'invoice:read': { types: ['invoice'] } };
const section = { namespaces: { user: {}, invoice: { relations: { viewer: ['user'] } } }, permissions: { 'invoice:read': 'invoice#viewer' } };
const alice = userPrincipal('alice');
const invoice = { type: 'invoice', id: 'i1' };
const aliceViews = { object: invoice, relation: 'viewer', subject: { type: 'user', id: 'alice' } };

describe('authz-rebac: the configuration section of a named model', () => {
  const children: IContainer[] = [];
  let uninstallLog: () => void;

  before(() => {
    uninstallLog = installTestLog();
  });

  after(() => uninstallLog());

  afterEach(async () => {
    for (const c of children.splice(0)) await c.dispose();
  });

  /** A root domain over `authz` whose only model is named `name`. Outside DI's root container, where other suites leave contributors. */
  async function host(name: string, authz: Record<string, unknown> = {}): Promise<{ root: IContainer; configuration: Configuration }> {
    const isolated = new Container();
    // The Configuration needs one registered; it loads none here.
    isolated.register(JsFileSource).as(ConfigurationSource);
    const { child, configuration } = await bootConfiguration({ authz: { permissions: PERMISSIONS, models: ['NamedRebacModel'], cache: { maxEntries: 0 }, ...authz } }, [AUTHZ_CONFIGURATION_SCHEMA, TOKEN_SCHEMA], isolated);
    children.push(child);
    child.register(DefaultAuthzDomains).as(AuthzDomains);
    child.register(DefaultAuthzService).as(AuthzService);
    child.register(InProcessChangeBus).as(ChangeBus);
    child.register(SystemClock).as(AuthzClock);
    child.register(Object.defineProperty(() => new RebacModel({ name, store: new MemoryTupleStore([aliceViews]) }), 'name', { value: 'NamedRebacModel' })).as(AuthorizationModel);
    return { root: child, configuration };
  }

  const boot = async (c: IContainer): Promise<AuthzService> => c.resolve<AuthzService>(AuthzService);
  const failure = (p: Promise<unknown>): Promise<Error> =>
    p.then(
      () => expect.fail('expected a rejection'),
      (e: unknown) => e as Error,
    );
  const registrations = (c: IContainer, name: string): number => ((c.Cache.get(CONFIGURATION_SCHEMA.key, false) ?? []) as (IConfigurationSchema & { $id?: string })[]).filter((s) => s.$id === `${AUTHZ_REBAC_CONFIGURATION_SCHEMA.$id}/${name}`).length;

  it('gets the defaults when the app never set it', async () => {
    const { root, configuration } = await host('shares');
    const service = await boot(root);

    expect(configuration.get('authz.shares')).to.deep.equal(DEFAULTS);
    expect(service.models().map((m) => m.name)).to.deep.equal(['shares']);
  });

  it('is read by the model with the unset keys filled', async () => {
    const { root, configuration } = await host('shares', { shares: section });

    expect(await (await boot(root)).can(alice, 'invoice:read', invoice)).to.equal(true);
    expect(configuration.get('authz.shares')).to.deep.equal({ ...DEFAULTS, ...section });
  });

  it('fails the boot with an InvalidConfiguration that names the section', async () => {
    const { root } = await host('shares', { shares: { store: 'Nope', limit: { maxDepth: 0 } } });
    const error = await failure(boot(root));

    expect(error).to.be.instanceOf(AuthzConfigError).and.have.property('cause').instanceOf(InvalidConfiguration);
    expect((error.cause as InvalidConfiguration).violations.map((v) => v.path)).to.have.members(['authz.shares.store', 'authz.shares.limit.maxDepth']);
    expect(error.message).to.include('authz.shares.store');
  });

  it('stays checked after the boot: a set() is refused and a reload keeps the defaults', async () => {
    const { root, configuration } = await host('shares');
    await boot(root);

    expect(() => configuration.set('authz.shares.store', 'Nope')).to.throw(InvalidConfiguration, 'authz.shares.store');
    await configuration.load();
    expect(configuration.get('authz.shares')).to.deep.equal(DEFAULTS);
  });

  it('is the one key a name with a dot indexes, never a nested section', async () => {
    const { root, configuration } = await host('shares.eu', { 'shares.eu': section, shares: { eu: { store: 'other data' } } });

    expect(await (await boot(root)).can(alice, 'invoice:read', invoice)).to.equal(true);
    expect(configuration.get(['authz', 'shares.eu'])).to.deep.equal({ ...DEFAULTS, ...section });
    expect(configuration.get('authz.shares')).to.deep.equal({ eu: { store: 'other data' } });

    const bad = await host('shares.eu', { 'shares.eu': { store: 'Nope' } });
    expect((await failure(boot(bad.root))).message).to.include('authz["shares.eu"].store');
  });

  it('is refused under a name whose section another schema covers', async () => {
    for (const [name, owner] of [
      ['fields', 'spinajs/authz.configuration.schema.json'],
      ['admin', 'spinajs/authz.configuration.schema.json'],
      ['token', 'test/authz-token'],
    ]) {
      const { root, configuration } = await host(name);
      const before = structuredClone(configuration.get(`authz.${name}`));
      const error = await failure(boot(root));

      expect(error, name).to.be.instanceOf(AuthzConfigError);
      expect(error.message).to.include(`authz.${name} is covered by the configuration schema ${owner}`);
      expect(configuration.get(`authz.${name}`), name).to.deep.equal(before);
    }
  });

  it('is registered once, next to the Configuration, for two domains and for a second init', async () => {
    const { root, configuration } = await host('shares', { models: [], domains: { a: { models: ['NamedRebacModel'] }, b: { models: ['NamedRebacModel'] } }, shares: section });
    await boot(root);
    const domains = await root.resolve<AuthzDomains>(AuthzDomains);

    for (const name of ['a', 'b']) {
      expect(await (await domains.service(name)).can(alice, 'invoice:read', invoice), name).to.equal(true);
      expect(registrations(domains.container(name), 'shares'), name).to.equal(0);
    }
    const again = new RebacModel({ name: 'shares', store: new MemoryTupleStore() });
    await again.init({ ...fakeModelInitContext({ container: root }), config: (path) => configuration.get(`authz.shares.${path}`) });
    await again.dispose();
    await again.init({ ...fakeModelInitContext({ container: root }), config: (path) => configuration.get(`authz.shares.${path}`) });
    await again.dispose();

    expect(registrations(root, 'shares')).to.equal(1);
  });
});
