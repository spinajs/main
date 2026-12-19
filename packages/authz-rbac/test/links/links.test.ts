import { AuthorizationModel, AuthzConfigError, AuthzContributor, GLOBAL, LinkResolver, PermissionRegistryImpl } from '@spinajs/authz';
import type { PermissionInput, Principal, ResourceRef, Vote } from '@spinajs/authz';
import type { Assignment } from '../../src/contracts.js';
import { FakeScopeResolver, fakeEvaluationContext, fakeModelInitContext, testHost, userPrincipal } from '@spinajs/authz-testing';
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import '@spinajs/log';
import { Orm } from '@spinajs/orm';
import * as chai from 'chai';
import 'mocha';

import { bootDb } from '../support/db.js';
import type { TestDb } from '../support/db.js';

import { ConfigRoleStore, ConfigRuleStore, LINK_INVALID, LinkStore, MemoryAdminAssignmentStore, MemoryLinkStore, MemoryRoleStore, RbacContributor, RbacLinkResolver, RbacModel, RbacService, RoleStore, RuleStore, RulesExtension, DbRuleStore, linkCompanion } from '../../src/index.js';
import type { RoleDef } from '../../src/index.js';

const expect = chai.expect;

const NOW = new Date('2026-10-01T12:00:00.000Z');
const HOUR = 3_600_000;
const r = (type: string, id: string): ResourceRef => ({ type, id });
const [O1, P1, P2, f1, f2] = [r('org', 'o1'), r('project', 'p1'), r('project', 'p2'), r('file', 'f1'), r('file', 'f2')];
const role = (name: string, grants: string[]): RoleDef => ({ name, extends: [], assignable: true, source: 'test', grants: grants.map((permission) => ({ permission })) });
const ROLES = [role('viewer', ['file:read']), role('editor', ['file:read', 'file:edit']), role('admin', ['file:read', 'file:edit', 'file:admin'])];
const PERMISSIONS: PermissionInput[] = ['file:read', 'file:edit', 'file:admin'].map((name) => ({ name, types: ['org', 'project', 'file'] }));
const scopes = new FakeScopeResolver({ types: ['org', 'project', 'file'], nodes: [{ ref: O1 }, { ref: P1, parent: O1 }, { ref: P2, parent: O1 }, { ref: f1, parent: P1 }, { ref: f2, parent: P2 }] });
const ctx = () => fakeEvaluationContext({ now: NOW, scopeResolvers: [scopes] });
const alice = userPrincipal('alice');

function registry() {
  const reg = new PermissionRegistryImpl();
  reg.register(PERMISSIONS, 'test');
  reg.freeze();
  return reg;
}

async function world(opts: { readonly links?: boolean } = {}) {
  const rows: Assignment[] = [{ id: 'a1', subject: { type: 'user', id: 'alice' }, role: 'admin', scope: GLOBAL, source: 'test' }];
  const assignments = new MemoryAdminAssignmentStore({ assignments: rows });
  const links = new MemoryLinkStore(assignments, {
    links: [
      { link: { id: 'l1', scope: P1, expiresAt: new Date(NOW.getTime() + HOUR), attributes: { org_only: true } }, token: 'tok-l1', role: 'viewer' },
      { link: { id: 'l2', scope: P1, expiresAt: new Date(NOW.getTime() - 1), attributes: {} }, token: 'tok-l2', role: 'editor' },
    ],
  });
  const model = new RbacModel({ roles: new MemoryRoleStore(ROLES, []), assignments, ...(opts.links === false ? {} : { links }), log: { warn: () => undefined } });
  await model.init(fakeModelInitContext({ model: 'rbac', permissions: registry() }));
  return { model, links, service: new RbacService(model) };
}

const vote = (model: RbacModel, principal: Principal, permission: string, resource: ResourceRef): Promise<Vote> => Promise.resolve(model.evaluate({ principal, permission, resource }, ctx()));

/** A second in-memory rule store class, registered by its name. */
class OtherConfigRuleStore extends ConfigRuleStore {}

describe('authz-rbac share links', () => {
  describe('linkPrincipal and principalForToken', () => {
    it('build the link principal: its subject, the ceiling of its scope and expiry, its attributes, the companion', async () => {
      const { service } = await world();
      const p = await service.linkPrincipal('l1', alice);
      expect(p).to.deep.equal({
        type: 'link',
        id: 'l1',
        authenticated: true,
        source: 'link',
        companions: [{ type: 'user', id: 'alice' }],
        ceiling: { resources: [P1], expiresAt: new Date(NOW.getTime() + HOUR), reason: LINK_INVALID },
        attributes: { org_only: true },
      });
      expect(Object.isFrozen(p) && Object.isFrozen(p.ceiling) && Object.isFrozen(p.ceiling!.resources)).to.equal(true);
      expect(await service.principalForToken('tok-l1', alice)).to.deep.equal(p);
    });

    it('an expired link keeps its expiry: the engine denies it at its own clock', async () => {
      const { service } = await world();
      expect((await service.principalForToken('tok-l2')).ceiling).to.deep.equal({ resources: [P1], expiresAt: new Date(NOW.getTime() - 1), reason: LINK_INVALID });
    });

    it('an unknown id or token covers no resource, and the token appears nowhere in the principal', async () => {
      const { service } = await world();
      const byId = await service.linkPrincipal('ghost', alice);
      expect([byId.id, byId.ceiling]).to.deep.equal(['ghost', { resources: [], reason: LINK_INVALID }]);
      const byToken = await service.principalForToken('tok-secret-ghost');
      expect([byToken.id, byToken.ceiling, byToken.attributes]).to.deep.equal(['unresolved', { resources: [], reason: LINK_INVALID }, {}]);
      expect(JSON.stringify(byToken)).to.not.contain('tok-secret-ghost');
    });

    it('without a LinkStore it refuses to guess', async () => {
      const { service } = await world({ links: false });
      let thrown: unknown;
      try {
        await service.principalForToken('tok-l1');
      } catch (e) {
        thrown = e;
      }
      expect(thrown).to.be.instanceOf(AuthzConfigError);
    });
  });

  describe('the companion never widens the link (L1 hand-off)', () => {
    const switched = { ...alice, ceiling: { roles: ['viewer'] } } as Principal;
    const expired = { ...alice, ceiling: { expiresAt: new Date(NOW.getTime() - 1) } } as Principal;
    const agent = { ...userPrincipal('bot'), onBehalfOf: alice } as Principal;
    const link = { ...userPrincipal('l9'), type: 'link' } as Principal;

    it('a plain companion joins with its own assignments', async () => {
      const { model, service } = await world();
      expect((await vote(model, await service.linkPrincipal('l1', alice), 'file:admin', f1)).permitWhen.op).to.equal('true');
    });

    it('a role-switched admin carrying a link does not regain the switched-off roles', async () => {
      const { model, service } = await world();
      const p = await service.linkPrincipal('l1', switched);
      expect(p.companions).to.equal(undefined);
      expect((await vote(model, p, 'file:admin', f1)).permitWhen.op).to.equal('false');
      expect((await vote(model, p, 'file:read', f1)).permitWhen.op).to.equal('true');
    });

    it('a companion whose token expired does not act', async () => {
      const { model, service } = await world();
      const p = await service.principalForToken('tok-l1', expired);
      expect(p.companions).to.equal(undefined);
      expect((await vote(model, p, 'file:edit', f1)).permitWhen.op).to.equal('false');
    });

    it('an agent or another link is no companion', () => {
      expect([linkCompanion(agent), linkCompanion(link), linkCompanion(undefined)]).to.deep.equal([undefined, undefined, undefined]);
      expect(linkCompanion(alice)).to.deep.equal({ type: 'user', id: 'alice' });
    });
  });

  it('summarize for a link principal lists what its assignment gives inside the link scope', async () => {
    const { model, service } = await world();
    const summary = await model.summarize(await service.linkPrincipal('l1'), P1, ctx());
    expect(summary.permissions.map((p) => p.name)).to.deep.equal(['file:read']);
  });

  it('RbacLinkResolver is a LinkResolver over the RbacService in DI', async () => {
    const { service } = await world();
    const container = DI.child();
    try {
      container.register(testHost.instance(service)).as(RbacService);
      const resolver = await container.resolve(RbacLinkResolver);
      expect(resolver).to.be.instanceOf(LinkResolver);
      expect((await resolver.principal('tok-l1', alice)).id).to.equal('l1');
      expect((await resolver.principal('nope')).ceiling?.resources).to.deep.equal([]);
    } finally {
      await container.dispose();
    }
  });

  describe('RbacModel built by DI', function () {
    this.timeout(60000);

    let container: IContainer;
    // The DB stores refuse to boot without their tables.
    let db: TestDb | undefined;
    /** What a domain's boot does for a listed RbacModel: DI builds it in `c`, and its init wires `c`. */
    const wired = async (c: IContainer): Promise<RbacModel> => {
      const model = await c.resolve<RbacModel>(RbacModel);
      await model.init(fakeModelInitContext({ model: 'rbac', container: c, permissions: registry() }));
      return model;
    };
    const config = (stores?: Record<string, string[]>) => {
      const cfg = new testHost.TestConfiguration();
      if (stores) cfg.set(['authz', 'rbac', 'stores'], stores);
      container.register(testHost.instance(cfg)).as(Configuration);
      return cfg;
    };

    before(async function () {
      db = await bootDb(this, 'sqlite', 'links_di');
    });

    after(async () => {
      await db?.dispose();
    });

    beforeEach(() => {
      container = DI.child();
      container.register(testHost.instance(db!.orm)).as(Orm);
    });

    afterEach(async () => {
      await container.dispose();
    });

    it('wires the default store config: the stores, its contributor, RbacService and the LinkResolver', async () => {
      config();
      const model = await wired(container);
      expect(await container.resolve(RoleStore)).to.be.instanceOf(ConfigRoleStore);
      expect(await container.resolve(RuleStore)).to.be.instanceOf(ConfigRuleStore);
      expect(container.hasRegistered(LinkStore)).to.equal(true);
      expect(await container.resolve(AuthzContributor)).to.be.instanceOf(RbacContributor);
      const service = await container.resolve<RbacService>(RbacService);
      expect(service.model).to.equal(model);
      expect(model.linkStore).to.equal(await container.resolve(LinkStore));
      expect(await container.resolve(LinkResolver)).to.be.instanceOf(RbacLinkResolver);
    });

    it('gives each container its own instance', async () => {
      const other = DI.child();
      try {
        expect(await container.resolve(RbacModel)).to.not.equal(await other.resolve(RbacModel));
      } finally {
        await other.dispose();
      }
    });

    it('returns a LinkResolver bound to its RbacService, whatever container it ran on', async () => {
      const { service, links } = await world();
      const resolver = new RbacLinkResolver(service);
      expect((await resolver.principal('tok-l1')).id).to.equal('l1');
      expect(links).to.be.instanceOf(MemoryLinkStore);
    });

    it('takes the rule stores of design §8.5: ConfigRuleStore and DbRuleStore, both on every check', async () => {
      config({ roles: ['ConfigRoleStore'], assignments: ['DbAssignmentStore'], rules: ['ConfigRuleStore', 'DbRuleStore'], links: ['DbLinkStore'] });
      const model = await wired(container);
      const rules = model.extensions.find((e) => e instanceof RulesExtension) as RulesExtension;
      expect([rules.config, rules.db]).to.satisfy(([c, d]: unknown[]) => c instanceof ConfigRuleStore && d instanceof DbRuleStore);
    });

    it('refuses config rules that no ConfigRuleStore reads, before registering anything', async () => {
      const cfg = config({ roles: ['ConfigRoleStore'], assignments: ['DbAssignmentStore'], rules: ['DbRuleStore'] });
      cfg.set(['authz', 'rbac', 'rules'], [{ id: 'c', kind: 'cap', ladder: 'project', maxRole: 'viewer' }]);
      let thrown: unknown;
      try {
        await wired(container);
      } catch (e) {
        thrown = e;
      }
      expect((thrown as Error).message).to.contain('does not name ConfigRuleStore');
      for (const token of ['AuthorizationModel', 'RoleStore', 'RuleStore']) expect(container.hasRegistered(token, false), token).to.equal(false);
    });

    it('refuses two rule stores of one sort from their classes, before registering anything', async () => {
      container.register(OtherConfigRuleStore).asSelf();
      let thrown: unknown;
      try {
        config({ roles: ['ConfigRoleStore'], assignments: ['DbAssignmentStore'], rules: ['ConfigRuleStore', 'OtherConfigRuleStore'] });
        await wired(container);
      } catch (e) {
        thrown = e;
      }
      expect((thrown as Error).message).to.contain('one in-memory store and one other at most');
      for (const token of ['AuthorizationModel', 'RoleStore', 'RuleStore', 'AssignmentStore']) expect(container.hasRegistered(token, false), token).to.equal(false);
    });

    it('a child domain under a parent wired with RBAC reads its own rule stores only', async () => {
      container.register(OtherConfigRuleStore).asSelf();
      config({ roles: ['ConfigRoleStore'], assignments: ['DbAssignmentStore'], rules: ['OtherConfigRuleStore'] });
      await wired(container);
      const child = container.child();
      try {
        const cfg = new testHost.TestConfiguration();
        cfg.set(['authz', 'rbac', 'stores'], { roles: ['ConfigRoleStore'], assignments: ['DbAssignmentStore'], rules: ['ConfigRuleStore', 'DbRuleStore'] });
        cfg.set(['authz', 'rbac', 'rules'], [{ id: 'child-cap', kind: 'cap', ladder: 'project', maxRole: 'viewer' }]);
        child.register(testHost.instance(cfg)).as(Configuration);
        const model = await wired(child);
        const rules = model.extensions.find((e) => e instanceof RulesExtension) as RulesExtension;
        expect(rules.config).to.be.instanceOf(ConfigRuleStore).and.not.instanceOf(OtherConfigRuleStore);
        expect(rules.db).to.be.instanceOf(DbRuleStore);
        expect(rules.config!.all().map((r) => r.id)).to.deep.equal(['child-cap']);
      } finally {
        await child.dispose();
      }
    });

    it('turns rules and links off with empty lists', async () => {
      config({ roles: ['ConfigRoleStore'], assignments: ['DbAssignmentStore'], rules: [], links: [] });
      const model = await wired(container);
      expect(model.linkStore).to.equal(undefined);
      expect(container.hasRegistered(RuleStore, false)).to.equal(false);
    });

    it('refuses two stores of a kind, and a missing roles or assignments store, before registering anything', async () => {
      const refused: Record<string, string[]>[] = [{ roles: ['ConfigRoleStore', 'ConfigRoleStore2'] }, { assignments: [] }, { rules: ['ConfigRuleStore', 'DbRuleStore', 'ThirdRuleStore'] }];
      for (const stores of refused) {
        let thrown: unknown;
        try {
          config(stores);
          await wired(container);
        } catch (e) {
          thrown = e;
        }
        expect(thrown, JSON.stringify(stores)).to.be.instanceOf(AuthzConfigError);
        for (const token of [AuthorizationModel, AuthzContributor, RbacService, RoleStore, RuleStore, LinkStore].map((t) => t.name)) expect(container.hasRegistered(token, false), `${JSON.stringify(stores)} ${token}`).to.equal(false);
      }
    });
  });
});
