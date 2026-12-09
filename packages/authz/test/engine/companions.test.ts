import * as chai from 'chai';
import 'mocha';

import { Authorizer } from '../../src/engine/authorizer.js';
import type { AuthorizerOptions } from '../../src/engine/authorizer.js';
import { AuthzConfigError, FALSE, TRUE } from '../../src/index.js';
import type { DecisionRequest, ModelSummary, Principal, Vote } from '../../src/index.js';
import { ListModel, RecordingAudit, StaticModel, permit, principal, registryOf } from './fakes.js';

const expect = chai.expect;

const registry = registryOf([{ name: 'doc:read', types: ['doc'], list: true }]);
const D1 = { type: 'doc', id: 'd1' };
const REFUSED = { code: 'companions_refused' };

const alice = principal('user', 'alice');
const link = principal('link', 'l1', { companions: [{ type: 'user', id: 'alice' }] });

function setup(config: AuthorizerOptions['config'] = {}): { a: Authorizer; m: ListModel; audit: RecordingAudit } {
  const m = new ListModel('m', { vote: permit(), listPlan: { kind: 'all' } });
  const audit = new RecordingAudit();
  return { m, audit, a: new Authorizer({ domain: 'root', registry, models: [m], audit, config }) };
}

/** An empty summary, so covers compares the checks' answers alone. */
class Summarizing extends StaticModel {
  summarize(): Promise<ModelSummary> {
    return Promise.resolve({ model: this.name, permissions: [] });
  }
}

const agentFor =(p: Principal, delegation: 'inherit' | 'intersect'): Principal => principal('agent', 'a1', { onBehalfOf: p, delegation });

describe("authz.principals.companions: 'refuse' in the engine", () => {
  it('allows a principal with companions by default, as before', async () => {
    const { a } = setup();
    expect((await a.check({ principal: link, permission: 'doc:read', resource: D1 })).allowed).to.equal(true);
  });

  it('denies a principal with companions before any model runs, and audits the denial', async () => {
    const { a, m, audit } = setup({ companions: 'refuse' });
    const d = await a.check({ principal: link, permission: 'doc:read', resource: D1 });
    expect([d.allowed, d.residual, d.reason, d.principal]).to.deep.equal([false, FALSE, REFUSED, { type: 'link', id: 'l1' }]);
    expect(m.calls).to.have.length(0);
    expect(audit.entries).to.deep.include({ kind: 'deny', principal: { type: 'link', id: 'l1' }, permission: 'doc:read', resource: D1, reason: 'companions_refused' });
    expect((await a.check({ principal: alice, permission: 'doc:read', resource: D1 })).allowed).to.equal(true);
  });

  it('denies a principal that acts for one with companions, under either delegation; an empty list is no companion', async () => {
    const { a, m } = setup({ companions: 'refuse' });
    for (const delegation of ['inherit', 'intersect'] as const) {
      expect((await a.check({ principal: agentFor(link, delegation), permission: 'doc:read', resource: D1 })).reason, delegation).to.deep.equal(REFUSED);
    }
    const hostile = { ...principal('user', 'eve'), get companions(): never { throw new Error('boom'); } } as Principal;
    expect((await a.check({ principal: hostile, permission: 'doc:read', resource: D1 })).reason).to.deep.equal(REFUSED);
    expect(m.calls).to.have.length(0);
    expect((await a.check({ principal: principal('user', 'bob', { companions: [] }), permission: 'doc:read', resource: D1 })).allowed).to.equal(true);
  });

  it("does not read the request actor's companions: no model matches them", async () => {
    const { a } = setup({ companions: 'refuse' });
    expect((await a.check({ principal: alice, actor: link, permission: 'doc:read', resource: D1 })).allowed).to.equal(true);
  });

  it('explain, checkMany, checkAll, the access plan, summary, covers and preload answer as check does', async () => {
    const { a, m } = setup({ companions: 'refuse' });
    const explained = await a.explain({ principal: link, permission: 'doc:read', resource: D1 });
    expect(explained.reason).to.deep.equal(REFUSED);
    expect(explained.trace?.steps).to.deep.include({ by: 'core', step: 'principal', note: 'denied before the models: companions_refused' });
    expect((await a.checkMany(link, ['doc:read'], D1)).get('doc:read')?.reason).to.deep.equal(REFUSED);
    expect((await a.checkAll(link, [{ permission: 'doc:read', resource: D1 }]))[0].reason).to.deep.equal(REFUSED);
    expect(await a.accessPlan(link, 'doc:read', 'doc')).to.deep.equal({ kind: 'none', reason: REFUSED });
    expect(await a.summary(link)).to.deep.equal({ principal: { type: 'link', id: 'l1' }, models: [], permissions: [] });
    expect(await a.covers(alice, link)).to.equal(false);
    expect(await a.covers(link, alice)).to.equal(false);
    await a.preload(link);
    expect([m.calls.length, m.planCalls.length, m.preloads.length]).to.deep.equal([0, 0, 0]);
  });

  it('covers fails closed on a refused target that a holder covers while companions are allowed', async () => {
    const vote = (req: DecisionRequest): Vote => ({ model: 's', permitWhen: req.principal.id === 'alice' ? TRUE : FALSE, denyWhen: FALSE, cacheable: true });
    const covers = (config: AuthorizerOptions['config']): Promise<boolean> => new Authorizer({ domain: 'root', registry, models: [new Summarizing('s', { vote })], config }).covers(alice, link);
    expect(await covers({})).to.equal(true);
    expect(await covers({ companions: 'refuse' })).to.equal(false);
  });

  it('summary of a refused principal lists no model summary and no permission, whatever the models summarize', async () => {
    class Listing extends StaticModel {
      summarize(): Promise<ModelSummary> {
        return Promise.resolve({ model: this.name, roles: [{ role: 'viewer', scope: D1 }], permissions: [{ name: 'doc:read', conditional: true }] });
      }
    }
    const vote = (): Vote => ({ model: 's', permitWhen: FALSE, denyWhen: FALSE, cacheable: true });
    const summary = (config: AuthorizerOptions['config']) => new Authorizer({ domain: 'root', registry, models: [new Listing('s', { vote })], config }).summary(link);
    expect((await summary({})).permissions).to.deep.equal([{ name: 'doc:read', conditional: true }]);
    expect(await summary({ companions: 'refuse' })).to.deep.equal({ principal: { type: 'link', id: 'l1' }, models: [], permissions: [] });
  });

  it('rejects a config value other than allow or refuse', () => {
    const config = JSON.parse('{"companions":"maybe"}') as AuthorizerOptions['config'];
    expect(() => new Authorizer({ domain: 'root', registry, models: [], config })).to.throw(AuthzConfigError, /config\.companions must be 'allow' or 'refuse'/);
  });
});
