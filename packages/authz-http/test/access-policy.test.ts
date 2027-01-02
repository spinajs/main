import 'mocha';
import { expect } from 'chai';
import { GLOBAL, ResourceAdapter, authzStorage } from '@spinajs/authz';
import type { DecisionRequest, ResourceRef } from '@spinajs/authz';
import { Model, ModelBase, Primary } from '@spinajs/orm';
import { BaseController, BasePath, Get, Ok, Req } from '@spinajs/http';
import type { Request } from '@spinajs/http';
import { FakeAdapter, testHost } from '@spinajs/authz-testing';
import type { ScriptedVote } from '@spinajs/authz-testing';

import { Access, fromModel, typedExtractor } from '../src/index.js';
import { startApp, stopApp } from './support/app.js';
import type { TestApp } from './support/app.js';
import { createDomain } from './support/domain.js';
import type { TestDomain } from './support/domain.js';
import { registerHeaderSource } from './support/principals.js';

const fromParamForTests = (param: string, type: string) => typedExtractor(type, (req) => ({ type, id: req.params[param] }));

const D = 'pol';
const OTHER = 'pol-other';
const LOCKED = { code: 'locked', priority: 50, sortKey: 'k', detail: 'd' };

const permissions = { 'file:read': {}, 'file:write': {}, 'authz:explain': {}, 'doc:read': {} };
const rows = { file: [{ id: 'f1', owner: 'alice' }, { id: 'f2', owner: 'bob' }] };

// alice: file:read on her own rows only (a residual); carol: denied with LOCKED; bob: authz:explain.
const votes = (req: DecisionRequest): ScriptedVote => {
  if (req.permission === 'doc:read') return req.principal.id === 'alice' ? { permitWhen: { op: 'cmp', field: 'Status', cmp: 'ne', value: 'archived' } } : {};
  if (req.permission === 'authz:explain') return req.principal.id === 'bob' ? { permitWhen: { op: 'true' } } : {};
  if (req.principal.id === 'carol') return { denyWhen: { op: 'true' }, denies: [{ when: { op: 'true' }, reason: LOCKED }] };
  if (req.principal.id === 'alice' && req.permission === 'file:read') return { permitWhen: { op: 'cmp', field: 'owner', cmp: 'eq', value: 'alice' } };
  return {};
};

// The wrapper as a second copy of the package would build it.
class UnloadedModel {
  constructor(public readonly instance: ModelBase) {}
}

const ok = (req: Request) => new Ok({ allowed: req.storage.AuthzDecision?.allowed ?? null, residual: req.storage.AuthzDecision?.residual.op ?? null });

@Model('policy_docs')
class Doc extends ModelBase {
  @Primary()
  public Id: string;

  // A default the engine must never read as the row (a fromModel instance is not loaded).
  public Status = 'draft';
}

class DocAdapter extends ResourceAdapter<Doc> {
  public readonly kind = 'test';
  public readonly types = ['doc'];
  public accepts(target: unknown): target is Doc {
    return target instanceof Doc;
  }
  public refOf(target: Doc): ResourceRef {
    return { type: 'doc', id: String(target.PrimaryKeyValue) };
  }
  public async ancestors(ref: ResourceRef): Promise<readonly ResourceRef[]> {
    return [ref, GLOBAL];
  }
}

@BasePath('pol')
class PolicyRoutes extends BaseController {
  @Get('files/:id')
  @Access('file:read', { domain: D, resource: fromParamForTests('id', 'file'), conditional: 'action' })
  public read(@Req() req: Request) {
    return ok(req);
  }

  @Get('loaded/:id')
  @Access('file:read', { domain: D, resource: fromParamForTests('id', 'file'), subject: 'load' })
  public loaded(@Req() req: Request) {
    return ok(req);
  }

  @Get('docs/:doc')
  @Access('doc:read', { domain: D, resource: fromModel(Doc, 'doc'), conditional: 'action' })
  public doc(@Req() req: Request) {
    return ok(req);
  }

  @Get('wrapped/:doc')
  @Access('doc:read', { domain: D, resource: (req: Request) => fromModel(Doc, 'doc')(req), conditional: 'action' })
  public wrapped(@Req() req: Request) {
    return ok(req);
  }

  @Get('foreign')
  @Access('doc:read', { domain: D, resource: () => new UnloadedModel(new Doc()), conditional: 'action' })
  public foreign(@Req() req: Request) {
    return ok(req);
  }

  @Get('nothing')
  @Access('file:read', { domain: D, resource: () => undefined as unknown as object })
  public nothing(@Req() req: Request) {
    return ok(req);
  }

  // alice may read f1 only: the route answers 200 when the extractor ran in the request's store.
  @Get('in-store')
  @Access('file:read', { domain: D, resource: (req: Request) => ({ type: 'file', id: authzStorage().getStore()?.Principal === req.storage.Principal ? 'f1' : 'f2' }), subject: 'load' })
  public inStore(@Req() req: Request) {
    return ok(req);
  }

  @Get('other/:id')
  @Access('file:read', { domain: OTHER, resource: fromParamForTests('id', 'file') })
  public other(@Req() req: Request) {
    return ok(req);
  }
}

describe('AccessPolicy', function () {
  this.timeout(30000);

  let app: TestApp;
  let domain: TestDomain;
  let other: TestDomain;
  let unregisterSource: () => void;

  // The policy reads engine.explain as the domain's service booted with it.
  const bootDomain = async (engine?: { explain: boolean }) => {
    await domain?.dispose();
    domain = await createDomain(D, { permissions, model: { votes }, adapters: [new FakeAdapter({ types: ['file'], rows }), new DocAdapter()], ...(engine ? { domain: { engine } } : {}) });
  };

  before(async () => {
    unregisterSource = registerHeaderSource();
    app = await startApp({ controllers: [PolicyRoutes] });
    await bootDomain();
    other = await createDomain(OTHER, { permissions, model: { votes: () => ({}) } });
  });

  after(async () => {
    await other?.dispose();
    await domain?.dispose();
    await stopApp();
    unregisterSource();
  });

  const explain = async (on: boolean, production: boolean) => {
    await bootDomain({ explain: on });
    testHost.config().set(['configuration', 'isProduction'], production);
  };

  afterEach(() => {
    testHost.config().unset(['configuration', 'isProduction']);
  });

  it('answers a denial 403 { error, permission, resource, reason } with the reason payload, without priority and sortKey', async () => {
    const res = await app.request().get('/pol/files/f1').set('x-user', 'carol');

    expect(res.status).to.eq(403);
    expect(res.body).to.deep.include({ error: 'forbidden', permission: 'file:read', resource: { type: 'file', id: 'f1' }, reason: { code: 'locked', model: 'm1', detail: 'd' } });
    expect(res.body).to.not.have.property('decision');
  });

  it('answers a request without an authenticated principal 401 { error: unauthenticated }', async () => {
    const res = await app.request().get('/pol/files/f1');

    expect(res.status).to.eq(401);
    expect(res.body).to.deep.include({ error: 'unauthenticated' });
  });

  it("conditional: 'action' lets a conditional allow through and keeps it, with its residual, for the ORM", async () => {
    const res = await app.request().get('/pol/files/f2').set('x-user', 'alice');

    expect(res.status).to.eq(200);
    expect(res.body).to.deep.eq({ allowed: true, residual: 'cmp' });
  });

  it("subject: 'load' settles a conditional allow against the row the adapter loads", async () => {
    const own = await app.request().get('/pol/loaded/f1').set('x-user', 'alice');
    expect(own.status).to.eq(200);
    expect(own.body.allowed).to.eq(true);

    expect((await app.request().get('/pol/loaded/f2').set('x-user', 'alice')).status).to.eq(403);
    expect((await app.request().get('/pol/loaded/missing').set('x-user', 'alice')).status).to.eq(403);
  });

  for (const [name, path] of [
    ['fromModel', 'docs'],
    ['an own extractor that calls fromModel', 'wrapped'],
  ]) {
    it(`${name} checks the ref the domain adapter gives, never the unloaded instance`, async () => {
      domain.model.calls.length = 0;
      const res = await app.request().get(`/pol/${path}/d1`).set('x-user', 'alice');

      expect(res.status).to.eq(200);
      expect(res.body.residual).to.eq('cmp');
      const req = domain.model.requests.find((r) => r.permission === 'doc:read')!;
      expect(req.resource).to.deep.eq({ type: 'doc', id: 'd1' });
      expect(req.subject).to.eq(undefined);
    });
  }

  it('refuses an UnloadedModel that the policy does not know', async () => {
    domain.model.calls.length = 0;

    expect((await app.request().get('/pol/foreign').set('x-user', 'alice')).status).to.eq(500);
    expect(domain.model.requests).to.deep.eq([]);
  });

  it("runs the resource extractor in the request's store, where a route middleware's scope is", async () => {
    expect((await app.request().get('/pol/in-store').set('x-user', 'alice')).status).to.eq(200);
  });

  it('answers 400 when a custom extractor finds no resource', async () => {
    expect((await app.request().get('/pol/nothing').set('x-user', 'alice')).status).to.eq(400);
  });

  it('checks in the domain the @Access names', async () => {
    domain.model.calls.length = 0;
    const res = await app.request().get('/pol/other/f1').set('x-user', 'alice');

    expect(res.status).to.eq(403);
    expect(domain.model.requests.some((r) => r.resource.id === 'f1' && r.principal.id === 'alice')).to.eq(false);
  });

  describe('trace in a 403 (B23, B41)', () => {
    beforeEach(() => {
      domain.model.calls.length = 0;
    });

    it('outside production, with engine.explain on and a caller holding authz:explain, carries the trace', async () => {
      await explain(true, false);
      const res = await app.request().get('/pol/files/f1').set('x-user', 'bob');

      expect(res.status).to.eq(403);
      expect(res.body.trace).to.be.an('object');
    });

    it('in production never', async () => {
      await explain(true, true);
      const res = await app.request().get('/pol/files/f1').set('x-user', 'bob');

      expect(res.status).to.eq(403);
      expect(res.body).to.not.have.property('trace');
    });

    it('not while engine.explain is off', async () => {
      await explain(false, false);
      expect((await app.request().get('/pol/files/f1').set('x-user', 'bob')).body).to.not.have.property('trace');
    });

    it('not for a caller without authz:explain', async () => {
      await explain(true, false);
      expect((await app.request().get('/pol/files/f1').set('x-user', 'carol')).body).to.not.have.property('trace');
    });
  });
});
