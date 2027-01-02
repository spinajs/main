import 'mocha';
import chai, { expect } from 'chai';
import chaiHttp from 'chai-http';
import express from 'express';
import { useTestApp } from '@spinajs/testing';
import { CursorOk, DeprecationMiddleware, PagedMiddleware, PagedOk, jsonPageLinks, offsetLinks, pageIndexLinks, sendReply } from '../src/index.js';
import type { IMiddlewareContext, IPageInfo, Response, RouteMiddleware } from '../src/index.js';
import { enterMiddleware } from '../src/reply-pipeline.js';
import { contentRange, requestLink } from '../src/response-methods/paged.js';

chai.use(chaiHttp);

/** `GET /orders` answering `reply()` through the reply pipeline, inside `middleware` when given. */
function answering(reply: () => Response, middleware?: RouteMiddleware): express.Express {
  const app = express();
  app.get('/orders', (req, res, next) => {
    if (middleware) enterMiddleware(res, 'route', middleware, { req, res } as unknown as IMiddlewareContext);
    sendReply(req, res, reply()).catch(next);
  });
  app.use(((_err, _req, res, _next) => {
    res.status(500).end();
  }) as express.ErrorRequestHandler);
  return app;
}

const get = async (reply: () => Response, query = '', middleware?: RouteMiddleware) => {
  const res = await chai.request(answering(reply, middleware)).get(`/orders${query}`);
  return { status: res.status, body: res.body as unknown, header: res.header as Record<string, string | undefined> };
};

const page = (rows: object[], info: IPageInfo) => () => new PagedOk(rows, info);
const links = (header: string | undefined) => (header ?? '').split(', ');

describe('PagedOk', () => {
  useTestApp({ config: { http: { AcceptHeaders: 1 } }, bootstrap: false });

  it('sends the rows as a plain array with X-Total-Count, Content-Range, Link and Vary', async () => {
    const res = await get(page([{ id: 3 }, { id: 4 }], { total: 11, offset: 2, limit: 2, links: offsetLinks() }), '?status=open&offset=2&limit=2');

    expect(res.status).to.eq(200);
    expect(res.body).to.deep.eq([{ id: 3 }, { id: 4 }]);
    expect(res.header['x-total-count']).to.eq('11');
    expect(res.header['content-range']).to.eq('items 2-3/11');
    expect(links(res.header.link)).to.deep.eq([
      '</orders?status=open&offset=0&limit=2>; rel="first"',
      '</orders?status=open&offset=0&limit=2>; rel="prev"',
      '</orders?status=open&offset=4&limit=2>; rel="next"',
      '</orders?status=open&offset=10&limit=2>; rel="last"',
    ]);
    expect(res.header.vary).to.match(/\bAccept\b/);
  });

  it('carries X-Total-Count and Vary in its own headers before it runs', () => {
    const reply = new PagedOk([], { total: 7, offset: 0, limit: 10 });
    expect(reply.headers.find((h) => h.Name === 'X-Total-Count')?.Value).to.eq(7);
    expect(reply.headers.find((h) => h.Name === 'Vary')?.Value).to.eq('Accept');
  });

  it('answers a page past the end with an empty array and items */total, prev being the last page that has rows', async () => {
    const res = await get(page([], { total: 11, offset: 50, limit: 10, links: pageIndexLinks() }));
    expect(res.body).to.deep.eq([]);
    expect(res.header['content-range']).to.eq('items */11');
    expect(links(res.header.link)).to.deep.eq(['</orders?page=1&pageSize=10>; rel="first"', '</orders?page=2&pageSize=10>; rel="prev"', '</orders?page=2&pageSize=10>; rel="last"']);
  });

  it('answers an empty list with items */0 and first = last', async () => {
    const res = await get(page([], { total: 0, offset: 0, limit: 10, links: offsetLinks() }));
    expect(res.header['content-range']).to.eq('items */0');
    expect(links(res.header.link)).to.deep.eq(['</orders?offset=0&limit=10>; rel="first"', '</orders?offset=0&limit=10>; rel="last"']);
  });

  it('sends no Link without links, and none for limit 0', async () => {
    const plain = await get(page([{ id: 1 }], { total: 1, offset: 0, limit: 10 }));
    const countOnly = await get(page([], { total: 5, offset: 0, limit: 0, links: offsetLinks() }));
    expect(plain.header.link).to.eq(undefined);
    expect(countOnly.header.link).to.eq(undefined);
    expect(countOnly.header['content-range']).to.eq('items */5');
  });

  it('sends only next when the links pass 2048 characters, which still leads through every row', async () => {
    const all = Array.from({ length: 5 }, (_, id) => ({ id }));
    const read: unknown[] = [];
    let query: string | undefined = `?filter=${'x'.repeat(900)}&offset=0&limit=2`;
    while (query) {
      const offset = Number(new URLSearchParams(query).get('offset'));
      const rows = all.slice(offset, offset + 2);
      const res = await get(page(rows, { total: 5, offset, limit: 2, links: offsetLinks() }), query);

      expect(res.header['x-total-count']).to.eq('5');
      expect(res.header['content-range']).to.eq(`items ${offset}-${offset + rows.length - 1}/5`);
      read.push(...(res.body as unknown[]));
      const next = /^<\/orders([^>]+)>; rel="next"$/.exec(res.header.link ?? '');
      if (offset === 4) expect(res.header.link).to.eq(undefined);
      else expect(next, res.header.link).to.not.eq(null);
      query = next?.[1];
    }
    expect(read).to.deep.eq(all);
  });

  it('writes page-index and JSON page links', async () => {
    const indexed = await get(page([{}], { total: 30, offset: 10, limit: 10, links: pageIndexLinks('page', 'size', 0) }), '?page=1&size=10');
    expect(links(indexed.header.link)[2]).to.eq('</orders?page=2&size=10>; rel="next"');

    const json = await get(page([{}], { total: 30, offset: 10, limit: 10, links: jsonPageLinks() }));
    expect(decodeURIComponent(links(json.header.link)[2])).to.eq('</orders?pagination={"limit":10,"page":2}>; rel="next"');
  });

  it('keeps the Link of @Deprecated next to its own', async () => {
    const deprecated = new DeprecationMiddleware({ since: new Date('2026-01-01T00:00:00Z'), link: 'https://docs.example.test/sunset' });
    const res = await get(page([], { total: 0, offset: 0, limit: 10, links: offsetLinks() }), '', deprecated);
    expect(res.header.link).to.contain('rel="deprecation"');
    expect(res.header.link).to.contain('rel="first"');
  });

  it('puts Link into its own headers, which a stored or replayed reply keeps', async () => {
    const replies = [new PagedOk([], { total: 0, offset: 0, limit: 10, links: offsetLinks() }), new CursorOk([], { next: 'c2' })];
    for (const reply of replies) {
      const res = await get(() => reply);
      expect(reply.headers.find((h) => h.Name === 'Link')?.Value).to.eq(res.header.link).and.to.contain('rel=');
    }
  });

  it('never writes a link that leaves the path for another host', () => {
    // A network-path reference would let a crafted request URL point the link at another host.
    for (const url of ['//evil.test/orders?a=1', '/.//evil.test/orders?a=1']) expect(requestLink(url, { page: '2' }), url).to.match(/^\/[^/]/);
  });

  it('drops query keys that carry credentials from the links', () => {
    expect(requestLink('/orders?access_token=x&page=1&clientSecret=y', { page: '2' })).to.eq('/orders?page=2');
  });

  it('repeats every value of a repeated query key', () => {
    expect(requestLink('/orders?status=open&status=paid&page=1', { page: '2' })).to.eq('/orders?status=open&status=paid&page=2');
  });

  it('formats Content-Range', () => {
    expect([contentRange(0, 50, 1234), contentRange(1200, 34, 1234), contentRange(0, 0, 0)]).to.deep.eq(['items 0-49/1234', 'items 1200-1233/1234', 'items */0']);
  });
});

describe('CursorOk', () => {
  useTestApp({ config: { http: { AcceptHeaders: 1 } }, bootstrap: false });

  it('links the next page by its cursor and sends the total when known', async () => {
    const res = await get(() => new CursorOk([{ id: 'a' }], { next: 'wf_9', total: 3 }), '?limit=1&after=wf_1');
    expect(res.body).to.deep.eq([{ id: 'a' }]);
    expect(res.header.link).to.eq('</orders?limit=1&after=wf_9>; rel="next"');
    expect(res.header['x-total-count']).to.eq('3');
  });

  it('sends next with a query of any length', async () => {
    const res = await get(() => new CursorOk([{}], { next: 'c2' }), `?filter=${'x'.repeat(3000)}`);
    expect(res.header.link).to.match(/&after=c2>; rel="next"$/);
  });

  it('sends no Link and no total on the last page of an uncounted list', async () => {
    const res = await get(() => new CursorOk([], { next: null, param: 'cursor' }));
    expect(res.header.link).to.eq(undefined);
    expect(res.header['x-total-count']).to.eq(undefined);
  });

  it('leaves no Link on the error reply when the rows fail to load', async () => {
    const res = await get(() => new CursorOk(Promise.reject<object[]>(new Error('read failed')), { next: 'wf_9' }));
    expect(res.status).to.eq(500);
    expect(res.header.link).to.eq(undefined);
  });
});

describe('PagedMiddleware', () => {
  it('documents the offset headers', () => {
    expect(Object.keys(new PagedMiddleware().documentation().headers ?? {})).to.deep.eq(['X-Total-Count', 'Content-Range', 'Link']);
  });

  it('documents only Link for a cursor list', () => {
    expect(Object.keys(new PagedMiddleware('cursor').documentation().headers ?? {})).to.deep.eq(['Link']);
  });
});
