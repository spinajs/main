import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { MemoryCacheStore, cache } from '@spinajs/cache';
import { BaseController, BasePath, Get, Middleware, Ok, RouteMiddleware, ServerMiddleware } from '@spinajs/http';
import type { IReplyContext } from '@spinajs/http';
import { sleep } from '@spinajs/util';
import { ResponseCache, ResponseCacheMiddleware } from '../src/index.js';
import { collected, unseenRead } from './support/reads.js';
import { cacheWarnings, run, runs, useServer } from './support/server.js';

let status = 'open';

/** A write of another process replaces the rows while the action runs. */
let writeWhileRunning: (() => Promise<void>) | undefined;

const reply = (name: string): Ok => {
  run(name);
  return new Ok({ id: 1, status });
};

/** While `narrowed` the caller has lost `status`. */
class Narrowing extends RouteMiddleware {
  public static narrowed = false;

  public onAfter({ response }: IReplyContext): void {
    if (Narrowing.narrowed) response.data = { id: 1 };
  }
}

/** An application's own filter without the marker, whose onAfter is inherited, not its own. */
class OwnFilter extends Narrowing {}

/** A server middleware of the application that rewrites every reply per caller, marked. */
class Envelope extends ServerMiddleware {
  public static readonly PerPrincipalReply = true;

  public static narrowed = false;

  constructor() {
    super();
    this.Order = 100;
  }

  public onAfter({ response }: IReplyContext): void {
    if (Envelope.narrowed) response.data = { id: 1 };
  }
}

@BasePath('bodies')
class Bodies extends BaseController {
  @Get('invoices')
  @ResponseCache({ ttl: '1m' })
  public async invoices() {
    await collected({ tags: ['row:invoice:1'] });
    return reply('invoices');
  }

  @Get('etag-only')
  @ResponseCache({ ttl: '1m', store: 'validator', tags: ['settings'] })
  public etagOnly() {
    return reply('etag-only');
  }

  @Get('filtered')
  @ResponseCache({ ttl: '1m' })
  @Middleware(OwnFilter)
  public async filtered() {
    await collected({ tags: ['row:invoice:1'] });
    return reply('filtered');
  }

  @Get('unseen')
  @ResponseCache({ ttl: '1m' })
  public async unseen() {
    await collected({ tags: ['row:invoice:1'] });
    unseenRead();
    return reply('unseen');
  }

  @Get('mine')
  @ResponseCache({ ttl: '1m', scope: 'shared', sharedBecause: 'the test asserts that nothing is stored' })
  public async mine() {
    await collected({ tags: ['row:invoice:1'], principalScoped: true });
    return reply('mine');
  }

  @Get('mounted')
  @Middleware(ResponseCacheMiddleware, { ttl: '1m', scope: 'shared', sharedBecause: 'the test asserts that nothing is stored' })
  public async mounted() {
    await collected({ tags: ['row:invoice:1'], principalScoped: true });
    return reply('mounted');
  }

  @Get('named')
  @ResponseCache({ ttl: '1m', tags: ['settings'] })
  public named() {
    return reply('named');
  }

  @Get('raced')
  @ResponseCache({ ttl: '1m', tags: ['settings'] })
  public async raced() {
    await collected({ tags: ['row:invoice:1'] });
    run('raced');
    const seen = status;
    const write = writeWhileRunning;
    writeWhileRunning = undefined;
    await write?.();
    return new Ok({ id: 1, status: seen });
  }

  @Get('slow')
  @ResponseCache({ ttl: '300ms', swr: '1m' })
  public async slow() {
    await collected({ tags: ['row:invoice:1'] });
    run('slow');
    const seen = status;
    await sleep(300);
    return new Ok({ id: 1, status: seen });
  }

  @Get('recent')
  @ResponseCache({ ttl: '300ms', swr: '1m' })
  public async recent() {
    await collected({ tags: ['row:invoice:1'] });
    return reply('recent');
  }
}

describe('ResponseCacheMiddleware with reported tags', function () {
  this.timeout(60000);

  const { server, get } = useServer([Bodies]);

  beforeEach(() => {
    status = 'open';
    Narrowing.narrowed = false;
  });

  const invalidate = (tags: string[]): Promise<void> => cache('default', server.app!.container).invalidate(tags);

  it('drops a stored reply when a tag its action reported is invalidated', async () => {
    await get('/bodies/invoices', { 'x-user': 'ann' });
    // a reply is stored after it was sent
    await sleep(100);
    await get('/bodies/invoices', { 'x-user': 'ann' });
    expect(runs.get('invoices')).to.eq(1);

    status = 'paid';
    await invalidate(['row:invoice:1']);
    const after = await get('/bodies/invoices', { 'x-user': 'ann' });
    expect([after.body, runs.get('invoices')]).to.deep.eq([{ id: 1, status: 'paid' }, 2]);
  });

  it('answers a matching If-None-Match with 304 from the stored reply, without the action', async () => {
    const etag = String((await get('/bodies/invoices', { 'x-user': 'bea' })).headers.etag);
    await sleep(100);
    const same = await get('/bodies/invoices', { 'x-user': 'bea', 'if-none-match': etag });
    const other = await get('/bodies/invoices', { 'x-user': 'bea', 'if-none-match': 'W/"other"' });
    expect([same.status, same.headers.etag, other.status, other.body, runs.get('invoices')]).to.deep.eq([304, etag, 200, { id: 1, status: 'open' }, 1]);
  });

  it('names a reason to run uncached once per route', async () => {
    for (let i = 0; i < 2; i++) await get('/bodies/named');
    expect(cacheWarnings().filter((text) => text.includes('/bodies/named') && text.includes('without req.storage.Principal'))).to.have.length(1);
  });

  it('never answers a body route before the action when a middleware rewrites its reply on the way out', async () => {
    const etag = String((await get('/bodies/filtered', { 'x-user': 'cid' })).headers.etag);
    // a reply is stored after it was sent
    await sleep(200);
    Narrowing.narrowed = true;
    const narrowed = await get('/bodies/filtered', { 'x-user': 'cid', 'if-none-match': etag });
    expect([narrowed.status, narrowed.body, runs.get('filtered')]).to.deep.eq([200, { id: 1 }, 1]);

    // reported on such a route too: invalidating a tag the action reported drops the stored body
    await invalidate(['row:invoice:1']);
    await get('/bodies/filtered', { 'x-user': 'cid' });
    expect(runs.get('filtered')).to.eq(2);
  });

  it('stores nothing for a route that ran a read nobody described and names no tags', async () => {
    for (let i = 0; i < 3; i++) await get('/bodies/unseen', { 'x-user': 'dee' });
    expect(runs.get('unseen')).to.eq(3);
  });

  it('stores nothing for a shared route that read rows filtered per caller, also when @Middleware() mounts the cache', async () => {
    for (const name of ['mine', 'mounted']) {
      await get(`/bodies/${name}`, { 'x-user': 'ann' });
      await sleep(100);
      await get(`/bodies/${name}`, { 'x-user': 'bob' });
      expect(runs.get(name), name).to.eq(2);
    }
  });

  it('stores under the named tags as before when the action reports nothing', async () => {
    await get('/bodies/named', { 'x-user': 'eve' });
    await sleep(100);
    await get('/bodies/named', { 'x-user': 'eve' });
    expect(runs.get('named')).to.eq(1);
  });

  it('stores the reply of a refresh under the reported tags, so the next request is a fresh hit', async () => {
    await get('/bodies/recent', { 'x-user': 'fay' });
    await sleep(400);
    // stale: this request runs the route again and fills the stale entry through its own lookup
    await get('/bodies/recent', { 'x-user': 'fay' });
    await sleep(100);
    await get('/bodies/recent', { 'x-user': 'fay' });
    expect(runs.get('recent')).to.eq(2);
  });

  it('stores no body for rows a write replaced while the action ran, also when the first reading of a named tag answers late', async () => {
    let calls = 0;
    const stub = sinon.stub(MemoryCacheStore.prototype, 'versions');
    stub.callsFake(async function (this: MemoryCacheStore, tags: readonly string[]) {
      // the first is the lookup's, the second the reading a write is measured against, answered after the write below
      if (++calls === 2) await sleep(100);
      return stub.wrappedMethod.call(this, tags);
    });
    try {
      writeWhileRunning = async () => {
        status = 'paid';
        await invalidate(['settings']);
      };
      await get('/bodies/raced', { 'x-user': 'hal' });
      await sleep(300);
      const again = await get('/bodies/raced', { 'x-user': 'hal' });
      expect([again.body, runs.get('raced')]).to.deep.eq([{ id: 1, status: 'paid' }, 2]);
    } finally {
      stub.restore();
    }
  });

  it('keeps the swr of a reply stored under reported tags: a request during the refresh gets the stale reply', async () => {
    await get('/bodies/slow', { 'x-user': 'ike' });
    await sleep(450);
    status = 'paid';
    const refreshing = get('/bodies/slow', { 'x-user': 'ike' });
    await sleep(50);
    const during = await get('/bodies/slow', { 'x-user': 'ike' });
    await refreshing;
    expect([during.body, runs.get('slow')]).to.deep.eq([{ id: 1, status: 'open' }, 2]);
  });
});

describe('ResponseCacheMiddleware behind a server middleware that shapes the reply', function () {
  this.timeout(60000);

  const { get } = useServer([Bodies], { register: (c) => c.register(Envelope).as(ServerMiddleware) });

  beforeEach(() => {
    Envelope.narrowed = false;
  });

  it('never answers before the action when a marked server middleware rewrites the reply', async () => {
    const etag = String((await get('/bodies/invoices', { 'x-user': 'gus' })).headers.etag);
    await sleep(200);
    Envelope.narrowed = true;
    const narrowed = await get('/bodies/invoices', { 'x-user': 'gus', 'if-none-match': etag });
    expect([narrowed.status, narrowed.body, runs.get('invoices')]).to.deep.eq([200, { id: 1 }, 1]);
  });

  it('runs the action of a route that keeps only the ETag: its 304 would leave the caller with the body from before the rewrite', async () => {
    const etag = String((await get('/bodies/etag-only', { 'x-user': 'gus' })).headers.etag);
    await sleep(200);
    Envelope.narrowed = true;
    const narrowed = await get('/bodies/etag-only', { 'x-user': 'gus', 'if-none-match': etag });
    expect([narrowed.status, narrowed.body, runs.get('etag-only')]).to.deep.eq([200, { id: 1 }, 2]);
  });
});
