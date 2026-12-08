import 'mocha';
import { expect } from 'chai';
import type { Manifest, MiddlewareRef } from '@spinajs/manifest';
import type { DoctorRule } from '../../src/doctor/rule.js';
import { CACHE_DECLARATIONS } from '../../src/doctor/rules/cache-declarations.js';
import { misplacedCacheDeclaration, publicWithoutVary } from '../../src/doctor/rules/cache-rules.js';
import { controller, fixture, route, src } from './fixture.js';

const ctx = { cwd: '/fixture', fileExists: () => true, fragmentMtime: () => undefined, libMtime: () => undefined };
const cacheControl = (...args: unknown[]): MiddlewareRef => ({ type: 'CacheControl', options: args });
const findings = (rule: DoctorRule, m: Manifest): unknown[][] => rule.run(m, ctx).map((d) => [d.code, d.severity, d.message, d.source?.line]);

const NOTHING = 'a reply without a body, or one the action writes to res itself, has nothing to cache.';
const SHARED =
  "is cached as public by CacheControl and has @Access or @Policy, but names no vary: a shared cache may hand one user's reply to another. Name the request headers the reply depends on (vary: ['Cookie']), vary: [] when it is the same for everyone allowed, or declare private: true.";

describe('CACHE001 misplaced cache declarations', () => {
  it('reports CacheControl on a route it never mounts on', () => {
    const m = fixture({
      controllers: [
        controller({
          className: 'Orders',
          routes: [
            route({ handler: 'create', method: 'post', returnType: { text: 'OrderDto' }, middlewares: [cacheControl(60)], source: src('src/orders.ts', 4) }),
            route({ handler: 'list', returnType: { text: 'OrderDto[]' }, middlewares: [cacheControl(60)] }),
            route({ handler: 'peek', method: 'head', returnType: { text: 'OrderDto' }, middlewares: [cacheControl(60)] }),
            route({ handler: 'download', method: 'file', returnType: { text: 'Response' }, middlewares: [cacheControl(60)] }),
          ],
        }),
      ],
    });
    expect(findings(misplacedCacheDeclaration, m)).to.deep.equal([
      ['CACHE001', 'warning', 'Orders.create declares CacheControl on a POST route, where it never runs: CacheControl mounts on GET, HEAD and FILE routes only.', 4],
    ]);
  });

  it('reports CacheControl on a route that returns nothing or a stream', () => {
    const m = fixture({
      controllers: [
        controller({
          className: 'Orders',
          routes: [
            route({ handler: 'nothing', middlewares: [cacheControl(60)], source: src('src/orders.ts', 3) }),
            route({ handler: 'nulled', returnType: { text: 'null' }, middlewares: [cacheControl(60)], source: src('src/orders.ts', 5) }),
            route({ handler: 'exported', returnType: { text: 'Readable' }, middlewares: [cacheControl(60)], source: src('src/orders.ts', 7) }),
            route({ handler: 'either', returnType: { text: 'OrderDto | Readable' }, middlewares: [cacheControl(60)], source: src('src/orders.ts', 9) }),
            route({ handler: 'body', returnType: { text: 'OrderDto | ValidationProblem' }, middlewares: [cacheControl(60)] }),
          ],
        }),
      ],
    });
    expect(findings(misplacedCacheDeclaration, m)).to.deep.equal([
      ['CACHE001', 'warning', `Orders.nothing declares CacheControl but returns nothing (void): ${NOTHING}`, 3],
      ['CACHE001', 'warning', `Orders.nulled declares CacheControl but returns nothing (null): ${NOTHING}`, 5],
      ['CACHE001', 'warning', 'Orders.exported declares CacheControl but returns a stream (Readable), which no cache keeps.', 7],
      ['CACHE001', 'warning', 'Orders.either declares CacheControl but returns a stream (OrderDto | Readable), which no cache keeps.', 9],
    ]);
  });

  it("checks the route's own declarations only", () => {
    const m = fixture({
      controllers: [
        controller({
          className: 'Mixed',
          middlewares: [cacheControl(60)],
          routes: [route({ handler: 'create', method: 'post' }), route({ handler: 'nothing' }), route({ handler: 'secret', middlewares: [{ type: 'NoStore', options: [] }] })],
        }),
      ],
    });
    expect(findings(misplacedCacheDeclaration, m)).to.deep.equal([]);
  });

  it('points an inherited route at the subclass', () => {
    const m = fixture({
      controllers: [
        controller({
          className: 'AppOrders',
          source: src('src/app-orders.ts', 2),
          routes: [route({ handler: 'create', method: 'post', inheritedFrom: 'lib:BaseOrders', returnType: { text: 'OrderDto' }, middlewares: [cacheControl(60)], source: src('src/base.ts', 9, 'lib') })],
        }),
      ],
    });
    expect(findings(misplacedCacheDeclaration, m)).to.deep.equal([
      ['CACHE001', 'warning', 'AppOrders.create (inherited from lib:BaseOrders) declares CacheControl on a POST route, where it never runs: CacheControl mounts on GET, HEAD and FILE routes only.', 2],
    ]);
  });

  it('knows CacheControl and the response cache of @spinajs/cache-http', () => {
    expect([...CACHE_DECLARATIONS.keys()]).to.deep.equal(['CacheControl', 'ResponseCacheMiddleware']);
  });

  it('reports @ResponseCache on a route that is not GET or HEAD, or that returns nothing', () => {
    const responseCache: MiddlewareRef = { type: 'ResponseCacheMiddleware', decoratorArgs: [{ ttl: '5m' }] };
    const m = fixture({
      controllers: [
        controller({
          className: 'Orders',
          routes: [
            route({ handler: 'create', method: 'post', returnType: { text: 'OrderDto' }, middlewares: [responseCache], source: src('src/orders.ts', 4) }),
            route({ handler: 'download', method: 'file', returnType: { text: 'Response' }, middlewares: [responseCache], source: src('src/orders.ts', 8) }),
            route({ handler: 'nothing', middlewares: [responseCache], source: src('src/orders.ts', 12) }),
            route({ handler: 'list', returnType: { text: 'OrderDto[]' }, middlewares: [responseCache] }),
            route({ handler: 'peek', method: 'head', returnType: { text: 'OrderDto' }, middlewares: [responseCache] }),
          ],
        }),
      ],
    });
    const never = 'where it never runs: ResponseCacheMiddleware mounts on GET and HEAD routes only.';
    expect(findings(misplacedCacheDeclaration, m)).to.deep.equal([
      ['CACHE001', 'warning', `Orders.create declares ResponseCacheMiddleware on a POST route, ${never}`, 4],
      ['CACHE001', 'warning', `Orders.download declares ResponseCacheMiddleware on a FILE route, ${never}`, 8],
      ['CACHE001', 'warning', `Orders.nothing declares ResponseCacheMiddleware but returns nothing (void): ${NOTHING}`, 12],
    ]);
  });
});

describe('CACHE004 public without vary', () => {
  it('reports public on a guarded route that names no vary', () => {
    const m = fixture({
      controllers: [
        controller({
          className: 'Catalog',
          access: ['catalog:read'],
          routes: [
            route({ handler: 'list', returnType: { text: 'ItemDto[]' }, middlewares: [cacheControl(300, { public: true })], source: src('src/catalog.ts', 7) }),
            route({ handler: 'byCookie', middlewares: [cacheControl(300, { public: true, vary: ['Cookie'] })] }),
            route({ handler: 'sameForAll', middlewares: [cacheControl(300, { public: true, vary: [] })] }),
            route({ handler: 'personal', middlewares: [cacheControl(300, { private: true })] }),
            route({ handler: 'opaque', middlewares: [{ type: 'CacheControl' }] }),
          ],
        }),
        controller({ className: 'Open', routes: [route({ handler: 'list', middlewares: [cacheControl(300, { public: true })] })] }),
        controller({
          className: 'Shared',
          middlewares: [cacheControl(60, { public: true })],
          routes: [
            route({ handler: 'item', policies: [[{ type: 'AuthPolicy' }]], source: src('src/shared.ts', 12) }),
            route({ handler: 'own', policies: [[{ type: 'AuthPolicy' }]], middlewares: [cacheControl(60)] }),
            route({ handler: 'create', method: 'post', policies: [[{ type: 'AuthPolicy' }]] }),
          ],
        }),
      ],
    });
    expect(findings(publicWithoutVary, m)).to.deep.equal([
      ['CACHE004', 'warning', `Catalog.list ${SHARED}`, 7],
      ['CACHE004', 'warning', `Shared.item ${SHARED}`, 12],
    ]);
  });
});
