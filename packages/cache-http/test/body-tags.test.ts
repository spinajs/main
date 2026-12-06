import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { MemoryCacheStore, cache } from '@spinajs/cache';
import type { IContainer } from '@spinajs/di';
import { BaseController, BasePath, Get, Middleware, Ok, RouteMiddleware, ServerMiddleware } from '@spinajs/http';
import type { IReplyContext } from '@spinajs/http';
import { CachedResponse, ResponseCache } from '../src/index.js';
import { collected, eventually, settle, unseenRead } from './support/reads.js';
import { run, runs, useServer } from './support/server.js';

let status = 'open';

/** A write of another process replaces the rows while the action runs. */
let writeWhileRunning: (() => Promise<void>) | undefined;

const reply = (name: string): Ok => {
  run(name);
  return new Ok({ id: 1, status });
};

/** Has no onAfter, so a body route with it keeps the 304 before the action; onFinish alone must not end it either. */
class NoOnAfter extends RouteMiddleware {
  public onBefore(): void {
    run('before');
  }

  public onFinish(): void {
    run('finished');
  }
}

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
  @Middleware(NoOnAfter)
  public async invoices() {
    await collected({ tags: ['row:invoice:1'] });
    return reply('invoices');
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
    await settle(300);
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
    await settle(100);
    await get('/bodies/invoices', { 'x-user': 'ann' });
    expect(runs.get('invoices')).to.eq(1);

    status = 'paid';
    await invalidate(['row:invoice:1']);
    const after = await get('/bodies/invoices', { 'x-user': 'ann' });
    expect([after.body, runs.get('invoices')]).to.deep.eq([{ id: 1, status: 'paid' }, 2]);
  });

  it('answers 304 from the validator in front of the stored reply', async () => {
    const etag = String((await get('/bodies/invoices', { 'x-user': 'bea' })).headers.etag);
    // without the validator the body store answers: CachedResponse keeps the stored ETag and Express turns it into a 304
    const replays = sinon.spy(CachedResponse.prototype, 'execute');
    try {
      await eventually(async () => {
        const [ran, replayed] = [runs.get('invoices'), replays.callCount];
        const answer = await get('/bodies/invoices', { 'x-user': 'bea', 'if-none-match': etag });
        return answer.status === 304 && runs.get('invoices') === ran && replays.callCount === replayed;
      });
    } finally {
      replays.restore();
    }
    // NoOnAfter is mounted and both its hooks ran: a middleware without onAfter leaves the early 304 on
    expect([(runs.get('before') ?? 0) > 1, (runs.get('finished') ?? 0) > 0]).to.deep.eq([true, true]);
  });

  it('never answers a body route before the action when a middleware rewrites its reply on the way out', async () => {
    const etag = String((await get('/bodies/filtered', { 'x-user': 'cid' })).headers.etag);
    // long enough for an entry kept after the response finished, had the validator kept one
    await settle(200);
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

  it('stores nothing for a shared route that read rows filtered per caller', async () => {
    await get('/bodies/mine');
    await settle(100);
    await get('/bodies/mine');
    expect(runs.get('mine')).to.eq(2);
  });

  it('stores under the named tags as before when the action reports nothing', async () => {
    await get('/bodies/named', { 'x-user': 'eve' });
    await settle(100);
    await get('/bodies/named', { 'x-user': 'eve' });
    expect(runs.get('named')).to.eq(1);
  });

  it('stores the reply of a refresh under the reported tags, so the next request is a fresh hit', async () => {
    await get('/bodies/recent', { 'x-user': 'fay' });
    await settle(400);
    // stale: this request runs the route again and fills the stale entry through its own lookup
    await get('/bodies/recent', { 'x-user': 'fay' });
    await settle(100);
    await get('/bodies/recent', { 'x-user': 'fay' });
    expect(runs.get('recent')).to.eq(2);
  });

  it('stores no body for rows a write replaced while the action ran, also when the first reading of a named tag answers late', async () => {
    let late = true;
    const stub = sinon.stub(MemoryCacheStore.prototype, 'versions');
    stub.callsFake(async function (this: MemoryCacheStore, tags: readonly string[]) {
      if (late) {
        late = false;
        // the validator's first reading, answered after the write below
        await settle(100);
      }
      return stub.wrappedMethod.call(this, tags);
    });
    try {
      writeWhileRunning = async () => {
        status = 'paid';
        await invalidate(['settings']);
      };
      await get('/bodies/raced', { 'x-user': 'hal' });
      await settle(300);
      const again = await get('/bodies/raced', { 'x-user': 'hal' });
      expect([again.body, runs.get('raced')]).to.deep.eq([{ id: 1, status: 'paid' }, 2]);
    } finally {
      stub.restore();
    }
  });

  it('keeps the swr of a reply stored under reported tags: a request during the refresh gets the stale reply', async () => {
    await get('/bodies/slow', { 'x-user': 'ike' });
    await settle(450);
    status = 'paid';
    const refreshing = get('/bodies/slow', { 'x-user': 'ike' });
    await settle(50);
    const during = await get('/bodies/slow', { 'x-user': 'ike' });
    await refreshing;
    expect([during.body, runs.get('slow')]).to.deep.eq([{ id: 1, status: 'open' }, 2]);
  });
});

describe('ResponseCacheMiddleware behind a server middleware that shapes the reply', function () {
  this.timeout(60000);

  const { get } = useServer([Bodies], (c: IContainer) => void c.register(Envelope).as(ServerMiddleware));

  beforeEach(() => {
    Envelope.narrowed = false;
  });

  it('never answers before the action when a marked server middleware rewrites the reply', async () => {
    const etag = String((await get('/bodies/invoices', { 'x-user': 'gus' })).headers.etag);
    await settle(200);
    Envelope.narrowed = true;
    const narrowed = await get('/bodies/invoices', { 'x-user': 'gus', 'if-none-match': etag });
    expect([narrowed.status, narrowed.body, runs.get('invoices')]).to.deep.eq([200, { id: 1 }, 1]);
  });
});
