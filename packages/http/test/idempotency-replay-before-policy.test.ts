import 'mocha';
import { randomUUID } from 'node:crypto';
import { expect } from 'chai';
import sinon from 'sinon';
import { DI } from '@spinajs/di';
import { Forbidden } from '@spinajs/exceptions';
import { IdempotencyService, idempotencyKey } from '@spinajs/idempotency';
import { Intl } from '@spinajs/intl';
import { Log } from '@spinajs/log';
import type { TestApp } from '@spinajs/testing';
import { httpApp, req, TestConfiguration } from './common.js';
import { BaseController, BasePath, BasePolicy, Controllers, Del, HttpServer, IdempotencyScopePart, Idempotent, Middleware, Ok, Param, Policy, ReplayedResponse, RouteMiddleware } from '../src/index.js';
import type { IActionLocalStoregeContext, IFinishContext, IMiddlewareContext, IReplyContext, MiddlewareStage, Request } from '../src/index.js';

const state = {
  rows: new Set<string>(),
  actionCalls: 0,
  policyCalls: 0,
  hold: undefined as Promise<void> | undefined,
  beforePolicyAfter: [] as Array<{ status: number; replay: boolean }>,
  outerAfter: [] as number[],
  beforePolicyKeys: [] as (string | undefined)[],
};

interface ReplayRecord {
  readonly status: number;
  readonly method: string;
  readonly principal?: { readonly type: string; readonly id: string } | null;
}

type WithPrincipal = IActionLocalStoregeContext & { Principal?: { readonly type: string; readonly id: string } | null };

/** A recorder at 'beforePolicy', as the Audit middleware of `@spinajs/audit-http` is: it must see a replay too. */
class ReplayRecorder extends RouteMiddleware {
  public static records: ReplayRecord[] = [];

  public override readonly Stage: MiddlewareStage = 'beforePolicy';

  public onFinish({ req, res, storage }: IFinishContext): void {
    ReplayRecorder.records.push({ status: res.statusCode, method: req.method, principal: (storage as WithPrincipal).Principal });
  }
}

/**
 * Stands for the Authn/Principal server middlewares: the principal is known before the policy gate. x-ceiling: a scoped
 * token or a role switch; x-impersonator: an admin impersonating x-user; x-link: a share link bearer, x-companion the
 * user signed in behind it.
 */
class SignIn extends RouteMiddleware {
  public override readonly Stage: MiddlewareStage = 'beforePolicy';

  public onBefore({ req, storage }: IMiddlewareContext): Ok | undefined {
    const id = req.headers['x-user'];
    const link = req.headers['x-link'];
    const header = (name: string) => (typeof req.headers[name] === 'string' ? req.headers[name] : undefined);
    if (typeof id === 'string' || typeof link === 'string') {
      const ceiling = header('x-ceiling');
      const impersonator = header('x-impersonator');
      const companion = header('x-companion');
      Object.assign(storage, {
        Principal: {
          type: link ? 'link' : 'user',
          id: link ?? id,
          authenticated: true,
          source: link ? 'link' : 'test',
          attributes: {},
          ...(ceiling ? { ceiling: { roles: [ceiling] } } : {}),
          ...(link ? { ceiling: { resources: [{ type: 'item' }], reason: 'link_invalid' } } : {}),
          ...(companion ? { companions: [{ type: 'user', id: companion }] } : {}),
          ...(impersonator ? { authn: { method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date(0), impersonator: { type: 'user', id: impersonator } } } : {}),
        },
      });
    }
    const zone = header('x-zone');
    if (zone) Reflect.set(storage, 'Zone', zone);
    return req.headers['x-maintenance'] ? new Ok({ maintenance: true }) : undefined;
  }

  public onAfter({ response, storage }: IReplyContext): void {
    state.beforePolicyAfter.push({ status: response.statusCode, replay: response instanceof ReplayedResponse });
    state.beforePolicyKeys.push(storage.IdempotencyKey);
  }
}

/** Stands for the tenant scope part of @spinajs/tenancy-http: x-zone is the request's tenant; `unreadable` cannot be read. */
class ZonePart extends IdempotencyScopePart {
  public partOf(store: object): string | undefined {
    const zone: unknown = Reflect.get(store, 'Zone');
    if (zone === 'unreadable') {
      throw new Error('zone store down');
    }
    return typeof zone === 'string' ? `zone:${zone}` : undefined;
  }
}

class OuterProbe extends RouteMiddleware {
  public override readonly Stage: MiddlewareStage = 'outer';

  public onAfter({ response }: IReplyContext): void {
    state.outerAfter.push(response.statusCode);
  }
}

/** Judges the current state: once the row is deleted, a resend is refused. */
class RowExists extends BasePolicy {
  public isEnabled(): boolean {
    return true;
  }

  public async execute(req: Request): Promise<void> {
    state.policyCalls++;
    if (!state.rows.has(String(req.params.id))) {
      throw new Forbidden('no such item');
    }
  }
}

@BasePath('replay-items')
@Middleware(ReplayRecorder)
@Middleware(SignIn)
@Middleware(OuterProbe)
class ReplayItemsController extends BaseController {
  @Del(':id')
  @Idempotent()
  @Policy(RowExists)
  public async remove(@Param() id: string) {
    state.actionCalls++;
    if (state.hold) {
      await state.hold;
    }
    state.rows.delete(id);
    return new Ok({ deleted: id, call: state.actionCalls });
  }

  @Del('open/:id')
  @Idempotent()
  public async removeOpen(@Param() id: string) {
    state.actionCalls++;
    return new Ok({ deleted: id, call: state.actionCalls });
  }

  @Del('any-key/:id')
  @Idempotent({ sharedScope: 'any' })
  public async removeAnyKey(@Param() id: string) {
    state.actionCalls++;
    return new Ok({ deleted: id, call: state.actionCalls });
  }

  @Del('keyed/:id')
  @Idempotent({ required: true })
  public async removeKeyed(@Param() id: string) {
    state.actionCalls++;
    return new Ok({ deleted: id, call: state.actionCalls });
  }
}

class ReplayConfiguration extends TestConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    this.Config.idempotency = { store: 'MemoryIdempotencyStore', lease: '30s', sweepBatch: 500, sweepEvery: '5m' };
  }
}

interface Reply {
  readonly status: number;
  readonly text: string;
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly body: { readonly code?: string };
}

const send = async (pending: PromiseLike<unknown>): Promise<Reply> => (await pending) as Reply;

const remove = (id: string, key?: string, user?: string, extra: Record<string, string> = {}) => {
  const headers: Record<string, string> = { Accept: 'application/json', ...extra };
  if (key !== undefined) headers['Idempotency-Key'] = key;
  if (user !== undefined) headers['x-user'] = user;
  return send(req().delete(`replay-items/${id}`).set(headers));
};

async function waitFor(condition: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('waitFor: condition not met');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe('Idempotency-Key replay before the policy gate', function () {
  this.timeout(60_000);

  let app: TestApp;

  before(async () => {
    app = await httpApp({
      configuration: ReplayConfiguration,
      register: (c) => {
        c.register(ReplayItemsController).as(BaseController);
        c.register(ZonePart).as(IdempotencyScopePart);
      },
      resolve: [Intl, Controllers],
    });
    await (await app.resolve(HttpServer)).start();
  });

  after(() => app.dispose());

  beforeEach(() => {
    state.rows = new Set(['a', 'b', 'c']);
    state.actionCalls = 0;
    state.policyCalls = 0;
    state.hold = undefined;
    state.beforePolicyAfter = [];
    state.outerAfter = [];
    state.beforePolicyKeys = [];
    ReplayRecorder.records = [];
  });

  afterEach(() => sinon.restore());

  it('replays a completed key of the same principal although the policy now refuses, without the policy or the action', async () => {
    const first = await remove('a', 'del-1', 'u1');
    const again = await remove('a', 'del-1', 'u1');

    expect(first.status).to.eq(200);
    expect(first.body).to.deep.eq({ deleted: 'a', call: 1 });
    expect(again.status).to.eq(200);
    expect(again.text).to.eq(first.text);
    expect(again.headers['idempotent-replayed']).to.eq('true');
    expect(state.actionCalls).to.eq(1);
    expect(state.policyCalls).to.eq(1);
  });

  it('judges the resend of an anonymous caller by the policies: anonymous callers share one scope', async () => {
    const key = randomUUID();
    const first = await remove('a', key);
    const again = await remove('a', key);

    expect(first.status).to.eq(200);
    expect(again.status).to.eq(403);
    expect(again.headers['idempotent-replayed']).to.eq(undefined);
    expect(state.actionCalls).to.eq(1);
    expect(state.policyCalls).to.eq(2);
  });

  it("judges another principal's request with the same key by the policies", async () => {
    await remove('a', 'del-other-1', 'u1');
    const other = await remove('a', 'del-other-1', 'u2');

    expect(other.status).to.eq(403);
    expect(state.policyCalls).to.eq(2);
  });

  it('runs the policies when the key has no record', async () => {
    const missing = await remove('zz', 'del-none-1', 'u1');
    const first = await remove('b', 'del-none-2', 'u1');

    expect(missing.status).to.eq(403);
    expect(first.status).to.eq(200);
    expect(first.headers['idempotent-replayed']).to.eq(undefined);
    expect(state.policyCalls).to.eq(2);
    expect(state.actionCalls).to.eq(1);
  });

  it('leaves a key in flight to the policies and the claim: 409 while the row still exists', async () => {
    let release!: () => void;
    state.hold = new Promise<void>((resolve) => (release = resolve));

    const first = remove('a', 'del-race-1', 'u1').then((res) => res);
    await waitFor(() => state.actionCalls === 1);

    const second = await remove('a', 'del-race-1', 'u1');
    expect(second.status).to.eq(409);
    expect(second.body.code).to.eq('idempotency.in-flight');
    expect(state.policyCalls).to.eq(2);

    release();
    expect((await first).status).to.eq(200);
    const third = await remove('a', 'del-race-1', 'u1');
    expect(third.status).to.eq(200);
    expect(third.headers['idempotent-replayed']).to.eq('true');
    expect(state.policyCalls).to.eq(2);
    expect(state.actionCalls).to.eq(1);
  });

  it('refuses the key on another request with 422 after the policies, never replays it', async () => {
    await remove('a', 'del-reuse-1', 'u1');
    const reuse = await remove('b', 'del-reuse-1', 'u1');

    expect(reuse.status).to.eq(422);
    expect(reuse.body.code).to.eq('idempotency.key-reuse');
    expect(state.policyCalls).to.eq(2);
    expect(state.rows.has('b')).to.eq(true);
  });

  it("sends the replay through the reply pipeline: the 'beforePolicy' middlewares see it, a recorder there records it, the outer ones are not entered", async () => {
    await remove('a', 'del-audit-1', 'u1');
    const again = await remove('a', 'del-audit-1', 'u1');

    expect(again.status).to.eq(200);
    expect(state.beforePolicyAfter).to.deep.eq([
      { status: 200, replay: false },
      { status: 200, replay: true },
    ]);
    expect(state.outerAfter).to.deep.eq([200]);

    await waitFor(() => ReplayRecorder.records.length === 2);
    const [, replayed] = ReplayRecorder.records;
    expect(replayed.status).to.eq(200);
    expect(replayed.method).to.eq('DELETE');
    expect(replayed.principal).to.include({ type: 'user', id: 'u1' });
  });

  it('puts no idempotency key on the request store of a replay answered before the policies', async () => {
    await remove('a', 'del-key-1', 'u1');
    const again = await remove('a', 'del-key-1', 'u1');

    expect(again.headers['idempotent-replayed']).to.eq('true');
    expect(state.outerAfter).to.deep.eq([200]);
    expect(state.beforePolicyKeys).to.have.length(2);
    expect(state.beforePolicyKeys[0]).to.match(/^[0-9a-f]{64}$/);
    expect(state.beforePolicyKeys[1]).to.eq(undefined);
  });

  it("judges an answer of a 'beforePolicy' middleware by the policies instead of replaying", async () => {
    await remove('a', 'del-maint-1', 'u1');
    const answered = await remove('a', 'del-maint-1', 'u1', { 'x-maintenance': '1' });

    expect(answered.status).to.eq(403);
    expect(state.policyCalls).to.eq(2);
  });

  it('runs the policies and the claim when the store fails on the replay check, and logs it', async () => {
    await remove('a', 'del-store-1', 'u1');

    const service = await app.resolve(IdempotencyService);
    sinon.stub(service, 'peek').rejects(new Error('store down'));
    const warn = sinon.spy(DI.resolve(Log, ['http']), 'warn');

    const again = await remove('a', 'del-store-1', 'u1');
    expect(again.status).to.eq(403);
    expect(state.policyCalls).to.eq(2);
    expect(state.actionCalls).to.eq(1);
    expect(warn.args.some(([, message]) => String(message).includes('reading its key before the policies failed'))).to.eq(true);
  });

  for (const [tag, name, restricted] of [
    ['ceiling', 'a scoped token or a role switch (ceiling)', { 'x-ceiling': 'viewer' }],
    ['impersonator', 'an impersonating admin', { 'x-impersonator': 'admin' }],
  ] as const) {
    it(`judges ${name} of the same user by the policies, never replaying the full session's reply`, async () => {
      await remove('a', `del-narrow-${tag}`, 'u1');
      const narrowed = await remove('a', `del-narrow-${tag}`, 'u1', restricted);

      expect(narrowed.status).to.eq(403);
      expect(narrowed.headers['idempotent-replayed']).to.eq(undefined);
      expect(state.policyCalls).to.eq(2);
    });

    it(`keeps ${name} in a key scope of its own, also after the policies`, async () => {
      await remove('a', `del-scope-${tag}`, 'u1');
      state.rows.add('a');
      const narrowed = await remove('a', `del-scope-${tag}`, 'u1', restricted);
      state.rows.add('a');
      const full = await remove('a', `del-scope-${tag}`, 'u1');

      expect(narrowed.status).to.eq(200);
      expect(narrowed.headers['idempotent-replayed']).to.eq(undefined);
      expect(narrowed.body).to.deep.eq({ deleted: 'a', call: 2 });
      expect(full.headers['idempotent-replayed']).to.eq('true');
      expect(full.body).to.deep.eq({ deleted: 'a', call: 1 });
    });

    it(`still replays ${name} its own reply, through the policies and the claim`, async () => {
      await remove('a', `del-own-${tag}`, 'u1', restricted);
      const gone = await remove('a', `del-own-${tag}`, 'u1', restricted);
      state.rows.add('a');
      const again = await remove('a', `del-own-${tag}`, 'u1', restricted);

      expect(gone.status).to.eq(403);
      expect(again.status).to.eq(200);
      expect(again.headers['idempotent-replayed']).to.eq('true');
      expect(state.actionCalls).to.eq(1);
      expect(state.policyCalls).to.eq(3);
    });
  }

  it('judges a link bearer by the policies, and keeps a bearer with a companion apart from one without', async () => {
    const key = randomUUID();
    await remove('a', key, undefined, { 'x-link': 'L1' });
    const other = await remove('a', key, undefined, { 'x-link': 'L1' });
    state.rows.add('a');
    const withCompanion = await remove('a', key, undefined, { 'x-link': 'L1', 'x-companion': 'alice' });

    expect(other.status).to.eq(403);
    expect(state.policyCalls).to.eq(3);
    expect(withCompanion.status).to.eq(200);
    expect(withCompanion.headers['idempotent-replayed']).to.eq(undefined);
    expect(state.actionCalls).to.eq(2);
  });

  it('does not read the key before a route without policies: the claim replays', async () => {
    const service = await app.resolve(IdempotencyService);
    const peek = sinon.spy(service, 'peek');

    const first = await send(req().delete('replay-items/open/a').set({ Accept: 'application/json', 'Idempotency-Key': 'open-1', 'x-user': 'u1' }));
    const again = await send(req().delete('replay-items/open/a').set({ Accept: 'application/json', 'Idempotency-Key': 'open-1', 'x-user': 'u1' }));

    expect(first.status).to.eq(200);
    expect(again.headers['idempotent-replayed']).to.eq('true');
    expect(state.actionCalls).to.eq(1);
    expect(peek.called).to.eq(false);
  });

  describe('in a shared scope (an anonymous caller, a share link without a signed-in companion)', () => {
    const anonymousRecord = async (key: string) => (await app.resolve(IdempotencyService)).peek({ namespace: 'http:DELETE /replay-items/:id', principal: 'anonymous' }, key);

    const expectNotRandom = (res: { status: number; body: { code?: string } }) => {
      expect(res.status).to.eq(400);
      expect(res.body.code).to.eq('idempotency.key-not-random');
    };

    it('refuses an anonymous key that is not a random UUID with 400, without running or claiming it', async () => {
      expectNotRandom(await remove('a', 'order-1'));
      expect(state.actionCalls).to.eq(0);
      expect(await anonymousRecord('order-1')).to.eq(undefined);
    });

    it('runs an anonymous random UUID once and replays its resend, bare or quoted, through the policies', async () => {
      const key = randomUUID();
      const first = await remove('a', key);
      state.rows.add('a');
      const again = await remove('a', key);
      const quoted = await remove('a', `"${key}"`);

      expect(first.status).to.eq(200);
      expect(again.status).to.eq(200);
      expect(again.headers['idempotent-replayed']).to.eq('true');
      expect(again.text).to.eq(first.text);
      expect(quoted.headers['idempotent-replayed']).to.eq('true');
      expect(state.actionCalls).to.eq(1);
      expect(state.policyCalls).to.eq(3);
      expect((await anonymousRecord(key))?.state).to.eq('done');
    });

    it('lets the policies refuse first: a 403 wins over the key check', async () => {
      const refused = await remove('zz', 'order-1');

      expect(refused.status).to.eq(403);
      expect(state.policyCalls).to.eq(1);
    });

    it('refuses a link bearer without a companion a key that is not a random UUID', async () => {
      expectNotRandom(await remove('a', 'order-1', undefined, { 'x-link': 'L1' }));
      expect(state.actionCalls).to.eq(0);
    });

    it('runs each random UUID of the bearers of one link apart', async () => {
      const first = await remove('a', randomUUID(), undefined, { 'x-link': 'L1' });
      state.rows.add('a');
      const second = await remove('a', randomUUID(), undefined, { 'x-link': 'L1' });

      expect(first.status).to.eq(200);
      expect(second.status).to.eq(200);
      expect(second.headers['idempotent-replayed']).to.eq(undefined);
      expect(state.actionCalls).to.eq(2);
    });

    it('takes any key from a link bearer with a signed-in companion and from a signed-in user', async () => {
      const withCompanion = await remove('a', 'order-1', undefined, { 'x-link': 'L1', 'x-companion': 'alice' });
      state.rows.add('a');
      const user = await remove('a', 'order-1', 'u1');

      expect(withCompanion.status).to.eq(200);
      expect(user.status).to.eq(200);
      expect(user.headers['idempotent-replayed']).to.eq(undefined);
      expect(state.actionCalls).to.eq(2);
    });

    it("takes any key with sharedScope: 'any'", async () => {
      const first = await send(req().delete('replay-items/any-key/a').set({ Accept: 'application/json', 'Idempotency-Key': 'order-1' }));
      const again = await send(req().delete('replay-items/any-key/a').set({ Accept: 'application/json', 'Idempotency-Key': 'order-1' }));

      expect(first.status).to.eq(200);
      expect(again.headers['idempotent-replayed']).to.eq('true');
      expect(state.actionCalls).to.eq(1);
    });

    it('refuses a missing key of a required route as missing, not as not random', async () => {
      const missing = await send(req().delete('replay-items/keyed/a').set({ Accept: 'application/json' }));

      expect(missing.status).to.eq(400);
      expect(missing.body.code).to.eq('idempotency.key-required');
      expect(state.actionCalls).to.eq(0);
    });
  });

  describe('with a registered IdempotencyScopePart (a tenant)', () => {
    const z1 = { 'x-zone': 'z1' };
    const z2 = { 'x-zone': 'z2' };

    it('runs the same principal and key again in another zone, and replays each zone its own reply', async () => {
      const first = await remove('open/a', 'zone-1', 'u1', z1);
      const other = await remove('open/a', 'zone-1', 'u1', z2);
      const firstAgain = await remove('open/a', 'zone-1', 'u1', z1);
      const otherAgain = await remove('open/a', 'zone-1', 'u1', z2);

      expect(first.body).to.deep.eq({ deleted: 'a', call: 1 });
      expect(other.status).to.eq(200);
      expect(other.headers['idempotent-replayed']).to.eq(undefined);
      expect(other.body).to.deep.eq({ deleted: 'a', call: 2 });
      expect([firstAgain.headers['idempotent-replayed'], firstAgain.text]).to.deep.eq(['true', first.text]);
      expect([otherAgain.headers['idempotent-replayed'], otherAgain.text]).to.deep.eq(['true', other.text]);
      expect(state.actionCalls).to.eq(2);
    });

    it('runs an anonymous random key again in another zone', async () => {
      const key = randomUUID();
      await remove('open/a', key, undefined, z1);
      const other = await remove('open/a', key, undefined, z2);

      expect(other.status).to.eq(200);
      expect(other.headers['idempotent-replayed']).to.eq(undefined);
      expect(state.actionCalls).to.eq(2);
    });

    it("never replays another zone's reply before the policies: the policies judge it", async () => {
      await remove('a', 'zone-peek-1', 'u1', z1);
      const other = await remove('a', 'zone-peek-1', 'u1', z2);
      const again = await remove('a', 'zone-peek-1', 'u1', z1);

      expect(other.status).to.eq(403);
      expect(other.headers['idempotent-replayed']).to.eq(undefined);
      expect(again.headers['idempotent-replayed']).to.eq('true');
      expect(state.policyCalls).to.eq(2);
      expect(state.actionCalls).to.eq(1);
    });

    it('does not refuse a key another zone holds in flight', async () => {
      let release!: () => void;
      state.hold = new Promise<void>((resolve) => (release = resolve));

      const held = remove('a', 'zone-race-1', 'u1', z1).then((res) => res);
      await waitFor(() => state.actionCalls === 1);
      const other = remove('a', 'zone-race-1', 'u1', z2).then((res) => res);
      await waitFor(() => state.actionCalls === 2);
      release();

      expect([(await held).status, (await other).status]).to.deep.eq([200, 200]);
    });

    it('does not refuse as key reuse a key another zone used on another request', async () => {
      await remove('a', 'zone-reuse-1', 'u1', z1);
      const other = await remove('b', 'zone-reuse-1', 'u1', z2);

      expect(other.status).to.eq(200);
      expect(other.body).to.deep.eq({ deleted: 'b', call: 2 });
    });

    it('fails closed when a part cannot be read: the claim answers 500 and the route does not run', async () => {
      const res = await remove('open/a', 'zone-unreadable-1', 'u1', { 'x-zone': 'unreadable' });

      expect(res.status).to.eq(500);
      expect(state.actionCalls).to.eq(0);
    });

    it('goes on to the policies and the claim when a part cannot be read before them, and never replays', async () => {
      await remove('a', 'zone-unreadable-2', 'u1');
      state.rows.add('a');
      const res = await remove('a', 'zone-unreadable-2', 'u1', { 'x-zone': 'unreadable' });

      expect(res.status).to.eq(500);
      expect(res.headers['idempotent-replayed']).to.eq(undefined);
      expect(state.policyCalls).to.eq(2);
      expect(state.actionCalls).to.eq(1);
    });

    it('keeps the key of a request outside any zone as it was without parts', async () => {
      const run = sinon.spy(await app.resolve(IdempotencyService), 'run');

      await remove('open/a', 'zone-none-1', 'u1');

      const [scope, key] = run.firstCall.args;
      expect(idempotencyKey(scope, key)).to.eq(idempotencyKey({ namespace: 'http:DELETE /replay-items/open/:id', principal: 'user:u1' }, 'zone-none-1'));
    });
  });
});
