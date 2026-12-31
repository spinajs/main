import 'mocha';
import { expect } from 'chai';
import { BaseController, BasePath, Body, Get, Ok, Req } from '@spinajs/http';
import type { Request } from '@spinajs/http';
import { sleep } from '@spinajs/util';
import { ResponseCache } from '../src/index.js';
import { until } from './support/reads.js';
import { cacheWarnings, run, runs, useServer } from './support/server.js';
import type { Answer } from './support/server.js';

const statusOf = (req: Request): unknown => Reflect.get(Object(req.body), 'status');

@BasePath('bodies')
class Bodies extends BaseController {
  @Get('request')
  @ResponseCache({ ttl: '1m' })
  public request(@Req() req: Request) {
    return new Ok({ run: run('request'), status: statusOf(req) });
  }

  // no count in the reply: a kept ETag must name the same bytes on every run
  @Get('validated')
  @ResponseCache({ ttl: '1m', store: 'validator', tags: ['any:invoice'] })
  public validated(@Req() req: Request) {
    run('validated');
    return new Ok({ status: statusOf(req) ?? 'all' });
  }
}

@BasePath('declared')
class DeclaredBody extends BaseController {
  @Get('list')
  @ResponseCache({ ttl: '1m' })
  public list(@Body() filter?: { status?: string }) {
    return new Ok({ run: run('list'), status: filter?.status });
  }
}

type Send = ReturnType<typeof useServer>['send'];

// node's client declares no body length for a GET by itself
const ask = (send: Send, path: string, user: string, status: string, headers: Record<string, string> = {}): Promise<Answer> => {
  const body = JSON.stringify({ status });
  return send('GET', path, { 'x-user': user, 'content-type': 'application/json', 'content-length': String(body.length), ...headers }, body);
};

describe('@ResponseCache and a request with a body', function () {
  this.timeout(60000);

  const { send, get } = useServer([Bodies]);

  it('answers two bodies on one URL with their own replies, and does not warn again', async () => {
    const path = '/bodies/request';
    const warnings = () => cacheWarnings().filter((text) => text.includes(path) && text.includes('a request with a body runs uncached')).length;
    expect((await ask(send, path, 'ann', 'open')).body).to.deep.eq({ run: 1, status: 'open' });
    const warned = warnings();
    expect(warned).to.be.greaterThan(0);
    expect((await ask(send, path, 'ann', 'paid')).body).to.deep.eq({ run: 2, status: 'paid' });
    expect(warnings()).to.eq(warned);
  });

  it('runs a request with a chunked body uncached', async () => {
    const body = JSON.stringify({ status: 'open' });
    const chunked = { 'x-user': 'bea', 'content-type': 'application/json', 'transfer-encoding': 'chunked' };
    expect((await send('GET', '/bodies/request', chunked, body)).body).to.deep.eq({ run: 1, status: 'open' });
    expect((await send('GET', '/bodies/request', chunked, body)).body).to.deep.eq({ run: 2, status: 'open' });
  });

  it('still caches a request without a body, or with an empty one, apart from the replies to a body', async () => {
    const path = '/bodies/request';
    const as = { 'x-user': 'cid' };
    await ask(send, path, 'cid', 'open');
    expect((await get(path, as)).body).to.deep.eq({ run: 2 });
    expect((await get(path, as)).body).to.deep.eq({ run: 2 });
    expect((await get(path, { ...as, 'content-length': '0' })).body).to.deep.eq({ run: 2 });
    expect((await ask(send, path, 'cid', 'paid')).body).to.deep.eq({ run: 3, status: 'paid' });
  });

  it('answers no 304 before the action to a request with a body, and keeps no ETag of its reply', async () => {
    const path = '/bodies/validated';
    const etag = String((await get(path, { 'x-user': 'dee' })).headers.etag);
    await until(async () => {
      const before = runs.get('validated');
      return (await get(path, { 'x-user': 'dee', 'if-none-match': etag })).status === 304 && runs.get('validated') === before;
    });

    const paid = await ask(send, path, 'dee', 'paid', { 'if-none-match': etag });
    expect([paid.status, paid.body]).to.deep.eq([200, { status: 'paid' }]);

    const open = await ask(send, path, 'eli', 'open');
    await sleep(200);
    const plain = await get(path, { 'x-user': 'eli', 'if-none-match': String(open.headers.etag) });
    expect([plain.status, plain.body]).to.deep.eq([200, { status: 'all' }]);
  });
});

describe('@ResponseCache on a route that declares @Body', function () {
  this.timeout(60000);

  const { send, get } = useServer([DeclaredBody]);

  it('mounts per principal, and caches only the requests without a body', async () => {
    const path = '/declared/list';
    expect((await ask(send, path, 'ann', 'open')).body).to.deep.eq({ run: 1, status: 'open' });
    expect((await ask(send, path, 'ann', 'paid')).body).to.deep.eq({ run: 2, status: 'paid' });
    expect((await get(path, { 'x-user': 'ann' })).body).to.deep.eq({ run: 3 });
    expect((await get(path, { 'x-user': 'ann' })).body).to.deep.eq({ run: 3 });
  });
});
