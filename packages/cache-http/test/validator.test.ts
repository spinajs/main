import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { MemoryCacheStore, cache } from '@spinajs/cache';
import { Forbidden } from '@spinajs/exceptions';
import { BaseController, BasePath, BasePolicy, CacheControl, Controllers, Get, Middleware, Ok, Policy, RouteMiddleware, ServerMiddleware } from '@spinajs/http';
import type { IMiddlewareContext, IReplyContext, IRoute, Request } from '@spinajs/http';
import { Perf } from '@spinajs/log-common';
import { sleep } from '@spinajs/util';
import { ResponseCache, ResponseValidatorMiddleware } from '../src/index.js';
import { collected, until } from './support/reads.js';
import { cacheWarnings, run, runs, useServer } from './support/server.js';
import './support/stores.js';

/** The body of most routes below; a test changes it, then invalidates the tag a write through the ORM would bump. */
let status = 'open';

/** What /tagged/clock answers; no tag covers it. */
let now = 1;

/** What /tagged/raced read; a write of another process replaces it while the action runs. */
let raced = 'open';
let writeWhileRunning: (() => Promise<void>) | undefined;

const reply = (name: string): Ok => {
  run(name);
  return new Ok({ id: 1, status });
};

/** Stands in for authz-http's field filter: while `narrowed` the caller has lost the field `status`. */
class FieldGate extends RouteMiddleware {
  public static readonly PerPrincipalReply = true;

  public static narrowed = false;

  public onAfter({ response }: IReplyContext): void {
    if (FieldGate.narrowed) response.data = { id: 1 };
  }
}

/** The same filter for every route through http.routes.middlewares, enabled on one. */
class GlobalFieldGate extends FieldGate {
  public isEnabled(route: IRoute): boolean {
    return route.Method === 'globally';
  }
}

class DenyOnHeader extends BasePolicy {
  public isEnabled(): boolean {
    return true;
  }

  public execute(req: Request): Promise<void> {
    return req.headers['x-deny'] === undefined ? Promise.resolve() : Promise.reject(new Forbidden('denied'));
  }
}

const VALIDATOR = { ttl: '1m', store: 'validator', tags: ['any:invoice'] } as const;

@BasePath('tagged')
class Tagged extends BaseController {
  @Get('invoices')
  @ResponseCache(VALIDATOR)
  @Middleware(CacheControl, 60)
  @Policy(DenyOnHeader)
  public invoices() {
    return reply('invoices');
  }

  @Get('gated')
  @ResponseCache(VALIDATOR)
  @Middleware(FieldGate) // below: entered before the validator, as the docs ask of the field filter
  public gated() {
    return reply('gated');
  }

  @Get('globally')
  @ResponseCache(VALIDATOR)
  public globally() {
    return reply('globally');
  }

  @Get('above')
  @Middleware(FieldGate) // above: mounted after the validator
  @ResponseCache(VALIDATOR)
  public above() {
    return reply('above');
  }

  @Get('brief')
  @ResponseCache({ ...VALIDATOR, ttl: '300ms' })
  public brief() {
    return reply('brief');
  }

  @Get('untagged')
  @ResponseCache({ ttl: '1m', store: 'validator' })
  public untagged() {
    return reply('untagged');
  }

  @Get('reported')
  @ResponseCache({ ttl: '1m', store: 'validator' })
  public async reported() {
    await collected({ tags: ['row:invoice:1'] });
    return reply('reported');
  }

  @Get('scoped')
  @ResponseCache(VALIDATOR)
  public async scoped() {
    await collected({ tags: ['row:invoice:1'], principalScoped: true });
    return reply('scoped');
  }

  @Get('unversioned')
  @ResponseCache({ ...VALIDATOR, cache: 'untold' })
  public unversioned() {
    return reply('unversioned');
  }

  @Get('clock')
  @ResponseCache(VALIDATOR)
  public clock() {
    run('clock');
    return new Ok({ now });
  }

  @Get('raced')
  @ResponseCache(VALIDATOR)
  public async raced() {
    run('raced');
    const seen = raced;
    const write = writeWhileRunning;
    writeWhileRunning = undefined;
    await write?.();
    return new Ok({ id: 1, status: seen });
  }
}

@BasePath('gated-controller')
@Middleware(FieldGate)
class GatedController extends BaseController {
  @Get('onController')
  @ResponseCache(VALIDATOR)
  public onController() {
    return reply('onController');
  }
}

/** Does what authn-http does on a request with a session or a principal. */
class SignedIn extends ServerMiddleware {
  public onBefore({ req, res }: IMiddlewareContext): void {
    if (req.headers['x-user'] !== undefined) res.setHeader('Cache-Control', 'no-store');
  }
}

@BasePath('signed-in')
class ForSignedIn extends BaseController {
  @Get('report')
  @ResponseCache(VALIDATOR)
  public report() {
    run('report');
    return new Ok({ id: 1 }, { Headers: [{ Name: 'Cache-Control', Value: 'private, max-age=0' }] });
  }

  @Get('silent')
  @ResponseCache(VALIDATOR)
  public silent() {
    return reply('silent');
  }

  @Get('public')
  @ResponseCache({ ...VALIDATOR, scope: 'shared', sharedBecause: 'the test reply is the same for every caller' })
  @Middleware(CacheControl, 300, { public: true })
  public forAll() {
    run('public');
    return new Ok({ id: 1 });
  }
}

describe('ResponseValidatorMiddleware', function () {
  this.timeout(60000);

  const { server, get } = useServer([Tagged, GatedController], { register: (c) => c.register(GlobalFieldGate).as(RouteMiddleware), routeMiddlewares: ['GlobalFieldGate'] });

  beforeEach(() => {
    status = 'open';
    now = 1;
    FieldGate.narrowed = false;
  });

  const invalidate = (tags: string[]): Promise<void> => cache('default', server.app!.container).invalidate(tags);

  /** The key the validator of `method` keeps under for `user`, as another replica would compute it. */
  async function validatorKey(method: string, url: string, user: string): Promise<string> {
    const listed = await (await server.app!.resolve(Controllers)).Controllers;
    const validator = listed.flatMap((c) => (c.instance instanceof BaseController ? c.instance.MountedMiddlewares(method) : [])).find((m) => m instanceof ResponseValidatorMiddleware);
    const keyOf: unknown = Reflect.get(validator ?? {}, 'keyOf');
    if (typeof keyOf !== 'function') throw new Error(`no validator on ${method}`);
    const principal = { type: 'user', id: user, authenticated: true, source: 'test', attributes: {} };
    return String(await Reflect.apply(keyOf, validator, [{ originalUrl: url, headers: { accept: 'application/json' } }, { Principal: principal }]));
  }

  const etagOf = async (path: string, user: string): Promise<string> => String((await get(path, { 'x-user': user })).headers.etag);

  /** A 304 without a run of the action; Express answers 304 too, but after the action. */
  async function spared(path: string, user: string, ifNoneMatch: string, more: Record<string, string> = {}): Promise<boolean> {
    const name = path.replace(/\?.*$/, '').split('/').pop() ?? '';
    const before = runs.get(name) ?? 0;
    const answer = await get(path, { 'x-user': user, 'if-none-match': ifNoneMatch, ...more });
    return answer.status === 304 && (runs.get(name) ?? 0) === before;
  }

  it("answers 304 before the action with the reply's own ETag, after the policy, while its tags keep their versions", async () => {
    const first = await get('/tagged/invoices', { 'x-user': 'ann' });
    const etag = String(first.headers.etag);
    expect(first.status).to.eq(200);
    expect(etag).to.match(/^W\/"[0-9a-f]+-/);

    await until(() => spared('/tagged/invoices', 'ann', etag));
    const again = await get('/tagged/invoices', { 'x-user': 'ann', 'if-none-match': etag });
    expect([again.status, again.headers.etag, again.headers['cache-control']]).to.deep.eq([304, etag, 'max-age=60']);
    expect((await get('/tagged/invoices', { 'x-user': 'ann', 'if-none-match': etag, 'x-deny': '1' })).status).to.eq(403);
  });

  it('gives one body one ETag whatever the key and the tag versions, and a new body another', async () => {
    const first = await etagOf('/tagged/invoices?page=1', 'bea');
    const other = await etagOf('/tagged/invoices?page=2', 'bea');
    await invalidate(['any:invoice']);
    const same = await etagOf('/tagged/invoices?page=1', 'bea');
    status = 'paid';
    await invalidate(['any:invoice']);
    const changed = await etagOf('/tagged/invoices?page=1', 'bea');

    expect([other, same]).to.deep.eq([first, first]);
    expect(changed).to.not.eq(first);
  });

  it('answers with the new body once a tag of the kept ETag is invalidated', async () => {
    const etag = await etagOf('/tagged/invoices', 'cid');
    await until(() => spared('/tagged/invoices', 'cid', etag));
    status = 'paid';
    await invalidate(['any:invoice']);
    const after = await get('/tagged/invoices', { 'x-user': 'cid', 'if-none-match': etag });

    expect([after.status, after.body]).to.deep.eq([200, { id: 1, status: 'paid' }]);
    expect(after.headers.etag).to.not.eq(etag);
  });

  it('answers before the action only an If-None-Match that names the kept ETag, as Express compares them', async () => {
    const etag = await etagOf('/tagged/invoices', 'dee');
    await until(() => spared('/tagged/invoices', 'dee', etag));
    const answers: boolean[] = [];
    for (const ask of [etag.replace(/^W\//, ''), `"other", ${etag}`, '*', 'W/"other"']) answers.push(await spared('/tagged/invoices', 'dee', ask));
    answers.push(await spared('/tagged/invoices', 'dee', etag, { 'cache-control': 'no-cache' }));

    expect(answers).to.deep.eq([true, true, true, false, false]);
  });

  it('keeps the ETag again from a 304 Express answered after the action, once the kept one ended (CH3-D8)', async () => {
    const etag = await etagOf('/tagged/brief', 'eve');
    await until(() => spared('/tagged/brief', 'eve', etag));
    await sleep(400);
    const before = runs.get('brief') ?? 0;
    const late = await get('/tagged/brief', { 'x-user': 'eve', 'if-none-match': etag });

    expect([late.status, late.headers.etag, runs.get('brief')]).to.deep.eq([304, etag, before + 1]);
    await until(() => spared('/tagged/brief', 'eve', etag));
  });

  it('never answers before the action where a filter shapes the reply per caller, wherever it is mounted', async () => {
    for (const path of ['/tagged/gated', '/tagged/globally', '/gated-controller/onController', '/tagged/above']) {
      FieldGate.narrowed = false;
      const etag = await etagOf(path, 'fay');
      // long enough for an entry kept after the response finished, had the validator kept one
      await sleep(200);
      const unchanged = await get(path, { 'x-user': 'fay', 'if-none-match': etag });
      FieldGate.narrowed = true;
      const narrowed = await get(path, { 'x-user': 'fay', 'if-none-match': etag });

      // the first 304 is Express's, after the action: the action ran for all three requests
      expect([unchanged.status, narrowed.status, narrowed.body, runs.get(path.split('/').pop() ?? '')], path).to.deep.eq([304, 200, { id: 1 }, 3]);
    }
  });

  it('still answers before the action on a route without such a filter', async () => {
    const etag = await etagOf('/tagged/invoices', 'gus');
    await until(() => spared('/tagged/invoices', 'gus', etag));
  });

  it('keeps nothing for a route that names no tags and reports no read (CH3-D7)', async () => {
    const etag = await etagOf('/tagged/untagged', 'hal');
    await sleep(200);

    expect([await spared('/tagged/untagged', 'hal', etag), await spared('/tagged/untagged', 'hal', etag), runs.get('untagged')]).to.deep.eq([false, false, 3]);
  });

  it('keeps nothing when the action read rows filtered per caller, also under named tags, and says so once', async () => {
    const etag = await etagOf('/tagged/scoped', 'ivy');
    await sleep(200);

    expect([await spared('/tagged/scoped', 'ivy', etag), await spared('/tagged/scoped', 'ivy', etag)]).to.deep.eq([false, false]);
    expect(cacheWarnings().filter((text) => text.includes('/tagged/scoped') && text.includes('filtered by who is asking'))).to.have.length(1);
  });

  it('counts cache.skip with the reason when it keeps nothing', async () => {
    const count = sinon.spy(Perf, 'count');
    try {
      await etagOf('/tagged/scoped', 'kim');
      await etagOf('/tagged/untagged', 'kim');
      await sleep(200);
      const skips = count.getCalls().filter((call) => call.args[0] === 'cache.skip' && Reflect.get(Object(call.args[2]), 'layer') === 'http');
      expect(skips.map((call) => call.args[2])).to.deep.eq([
        { cache: 'default', layer: 'http', reason: 'principal' },
        { cache: 'default', layer: 'http', reason: 'empty' },
      ]);
    } finally {
      count.restore();
    }
  });

  it('counts its lookups as misses and hits of the layer http', async () => {
    const etag = await etagOf('/tagged/invoices', 'pia');
    await sleep(100);
    const count = sinon.spy(Perf, 'count');
    try {
      expect(await spared('/tagged/invoices', 'pia', etag)).to.eq(true);
      await get('/tagged/invoices?page=9', { 'x-user': 'pia', 'if-none-match': etag });
      const looked = count.getCalls().filter((call) => call.args[0] === 'cache.hit' || call.args[0] === 'cache.miss');
      expect(looked.slice(0, 2).map((call) => [call.args[0], call.args[2]])).to.deep.eq([
        ['cache.hit', { cache: 'default', layer: 'http' }],
        ['cache.miss', { cache: 'default', layer: 'http' }],
      ]);
    } finally {
      count.restore();
    }
  });

  it('runs the action after cache.http.timeout when the store does not tell the versions of the named tags, and keeps nothing', async function () {
    // a run that waits for the store never ends
    this.timeout(5000);
    const etag = await etagOf('/tagged/unversioned', 'ola');

    expect([await spared('/tagged/unversioned', 'ola', etag), runs.get('unversioned')]).to.deep.eq([false, 2]);
  });

  it('keeps the ETag under the tags the action reports, and drops it when one of them is invalidated', async () => {
    const etag = await etagOf('/tagged/reported', 'jay');
    await until(() => spared('/tagged/reported', 'jay', etag));
    await invalidate(['row:invoice:1']);

    expect(await spared('/tagged/reported', 'jay', etag)).to.eq(false);
  });

  it('drops a kept ETag that a run of the action contradicts', async () => {
    const first = await etagOf('/tagged/clock', 'kim');
    await until(() => spared('/tagged/clock', 'kim', first));
    now = 2;
    const second = await etagOf('/tagged/clock', 'kim');

    expect(second).to.not.eq(first);
    await until(async () => !(await spared('/tagged/clock', 'kim', first)));
    await until(() => spared('/tagged/clock', 'kim', second));
  });

  it('never answers before the action where a filter shapes the reply, also for an entry another replica kept', async () => {
    const etag = await etagOf('/tagged/gated', 'zed');
    await cache('default', server.app!.container).set(await validatorKey('gated', '/tagged/gated', 'zed'), { etag }, { ttl: '1m', tags: ['any:invoice'] });
    FieldGate.narrowed = true;
    const narrowed = await get('/tagged/gated', { 'x-user': 'zed', 'if-none-match': etag });

    expect([narrowed.status, narrowed.body, runs.get('gated')]).to.deep.eq([200, { id: 1 }, 2]);
  });

  it('never answers with a kept value that is not an entity-tag', async () => {
    await etagOf('/tagged/invoices', 'mal');
    await cache('default', server.app!.container).set(await validatorKey('invoices', '/tagged/invoices', 'mal'), { etag: 'not-quoted' }, { ttl: '1m', tags: ['any:invoice'] });
    const before = runs.get('invoices') ?? 0;
    const asked = await get('/tagged/invoices', { 'x-user': 'mal', 'if-none-match': 'not-quoted' });

    expect([asked.status, (runs.get('invoices') ?? 0) - before]).to.deep.eq([200, 1]);
  });

  it('leaves out a kept Cache-Control that no header can carry', async () => {
    const etag = await etagOf('/tagged/invoices', 'nia');
    const key = await validatorKey('invoices', '/tagged/invoices', 'nia');
    for (const cacheControl of ['a\r\nX-Injected: 1', 7, undefined]) {
      await cache('default', server.app!.container).set(key, { etag, cacheControl }, { ttl: '1m', tags: ['any:invoice'] });
      const asked = await get('/tagged/invoices', { 'x-user': 'nia', 'if-none-match': etag });
      expect([asked.status, asked.headers['cache-control'], asked.headers['x-injected']]).to.deep.eq([304, 'max-age=60', undefined]);
    }
    expect(runs.get('invoices')).to.eq(1);
  });

  it('keeps no ETag for rows a write replaced while the action ran, also when the first versions read answers late', async () => {
    let late = true;
    const stub = sinon.stub(MemoryCacheStore.prototype, 'versions');
    stub.callsFake(async function (this: MemoryCacheStore, tags: readonly string[]) {
      if (late) {
        late = false;
        // a slow or reconnecting store answers the validator's first reading after the write below
        await sleep(100);
      }
      return stub.wrappedMethod.call(this, tags);
    });
    try {
      writeWhileRunning = async () => {
        raced = 'paid';
        await invalidate(['any:invoice']);
      };
      const etag = await etagOf('/tagged/raced', 'lou');
      await sleep(300);
      const after = await get('/tagged/raced', { 'x-user': 'lou', 'if-none-match': etag });
      expect([after.status, after.body, runs.get('raced')]).to.deep.eq([200, { id: 1, status: 'paid' }, 2]);
    } finally {
      stub.restore();
      raced = 'open';
    }
  });
});

describe('ResponseValidatorMiddleware behind a server middleware that says no-store before the route', function () {
  this.timeout(60000);

  const { get } = useServer([ForSignedIn], { register: (c) => c.register(SignedIn).as(ServerMiddleware) });

  it('sends the 304 with the Cache-Control the route set on its reply', async () => {
    const as = { 'x-user': 'ann' };
    const first = await get('/signed-in/report', as);
    await sleep(100);
    const again = await get('/signed-in/report', { ...as, 'if-none-match': String(first.headers.etag) });
    expect([first.headers['cache-control'], again.status, again.headers['cache-control'], runs.get('report')]).to.deep.eq(['private, max-age=0', 304, 'private, max-age=0', 1]);
  });

  it('says on the 304 what the 200 says to the same caller: a visitor may keep the reply, a signed-in one not', async () => {
    const etag = String((await get('/signed-in/public')).headers.etag);
    await sleep(100);
    const as = { 'x-user': 'ann' };
    const said: unknown[] = [];
    for (const caller of [{}, as]) {
      const full = await get('/signed-in/public', caller);
      const early = await get('/signed-in/public', { ...caller, 'if-none-match': etag });
      said.push([full.status, full.headers['cache-control'], early.status, early.headers['cache-control']]);
    }
    expect(said).to.deep.eq([
      [200, 'public, max-age=300', 304, 'public, max-age=300'],
      [200, 'no-store', 304, 'no-store'],
    ]);
    expect(runs.get('public')).to.eq(3);
  });

  it('keeps nothing of a route that leaves the no-store on its reply', async () => {
    const as = { 'x-user': 'ann' };
    const first = await get('/signed-in/silent', as);
    await sleep(100);
    const again = await get('/signed-in/silent', { ...as, 'if-none-match': String(first.headers.etag) });
    expect([again.headers['cache-control'], runs.get('silent')]).to.deep.eq(['no-store', 2]);
  });
});
