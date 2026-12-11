import 'mocha';
import { expect } from 'chai';
import type { Manifest, MiddlewareRef } from '@spinajs/manifest';
import type { DoctorRule } from '../../src/doctor/rule.js';
import { CACHE_DECLARATIONS } from '../../src/doctor/rules/cache-declarations.js';
import { misplacedCacheDeclaration, publicWithoutVary, sharedRedactedReply } from '../../src/doctor/rules/cache-rules.js';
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
            route({ handler: 'none', returnType: { text: 'NoContent' }, middlewares: [cacheControl(60)], source: src('src/orders.ts', 11) }),
            route({ handler: 'file', returnType: { text: 'ReadStream' }, middlewares: [cacheControl(60)], source: src('src/orders.ts', 13) }),
            route({ handler: 'maybe', returnType: { text: 'OrderDto | undefined' }, middlewares: [cacheControl(60)] }),
            route({ handler: 'wrapped', returnType: { text: 'Envelope<OrderDto | Readable | Problem>' }, middlewares: [cacheControl(60)] }),
            route({ handler: 'callback', returnType: { text: '(() => OrderDto) | Readable' }, middlewares: [cacheControl(60)], source: src('src/orders.ts', 15) }),
          ],
        }),
      ],
    });
    expect(findings(misplacedCacheDeclaration, m)).to.deep.equal([
      ['CACHE001', 'warning', `Orders.nothing declares CacheControl but returns nothing (void): ${NOTHING}`, 3],
      ['CACHE001', 'warning', `Orders.nulled declares CacheControl but returns nothing (null): ${NOTHING}`, 5],
      ['CACHE001', 'warning', 'Orders.exported declares CacheControl but returns a stream (Readable), which no cache keeps.', 7],
      ['CACHE001', 'warning', 'Orders.either declares CacheControl but returns a stream (OrderDto | Readable), which no cache keeps.', 9],
      ['CACHE001', 'warning', `Orders.none declares CacheControl but returns nothing (NoContent): ${NOTHING}`, 11],
      ['CACHE001', 'warning', 'Orders.file declares CacheControl but returns a stream (ReadStream), which no cache keeps.', 13],
      ['CACHE001', 'warning', 'Orders.callback declares CacheControl but returns a stream ((() => OrderDto) | Readable), which no cache keeps.', 15],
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
            route({ handler: 'token', policies: [[{ type: 'AuthPolicy' }]], middlewares: [{ type: 'NoStore', options: [] }] }),
          ],
        }),
        controller({
          className: 'Secrets',
          access: ['secrets:read'],
          middlewares: [{ type: 'NoStore', options: [] }],
          routes: [route({ handler: 'list', middlewares: [cacheControl(300, { public: true })] })],
        }),
        controller({
          className: 'PerUser',
          access: ['me:read'],
          middlewares: [cacheControl(60, { vary: ['Cookie'] })],
          routes: [route({ handler: 'profile', middlewares: [cacheControl(300, { public: true })] })],
        }),
      ],
    });
    expect(findings(publicWithoutVary, m)).to.deep.equal([
      ['CACHE004', 'warning', `Catalog.list ${SHARED}`, 7],
      ['CACHE004', 'warning', `Shared.item ${SHARED}`, 12],
    ]);
  });
});

const FIELDS: MiddlewareRef = { type: 'AuthzFieldsMiddleware', options: [] };
const responseCache = (options: Record<string, unknown>): MiddlewareRef => ({ type: 'ResponseCacheMiddleware', decoratorArgs: [options] });
const REDACTED = 'redacts its reply per caller (@Access(…, { fields })) and';
const KEEP = "Keep it per caller: private: true, or the default scope 'principal'.";
const PUBLIC = `CacheControl declares public: true, so a shared cache may keep it: one caller's fields would reach another. ${KEEP}`;
const refused = (scope: string): string => `@ResponseCache declares scope: '${scope}': the application refuses this route when it starts. ${KEEP}`;
const unreadScope = `@ResponseCache has options the build cannot read (they are not literals): the application refuses this route when it starts unless its scope is 'principal'. ${KEEP}`;
const unread = (what: string): string => `${what} the build cannot read (they are not literals), so it may keep the reply for other callers: one caller's fields would reach another. ${KEEP}`;

describe('CACHE002 redacted reply kept for other callers', () => {
  it('reports a reply redacted per caller that is public, tenant-wide or shared, or whose declaration the build cannot read', () => {
    const m = fixture({
      controllers: [
        controller({
          className: 'Invoices',
          access: ['invoice:read'],
          routes: [
            route({ handler: 'catalog', middlewares: [cacheControl(300, { public: true, vary: ['Cookie'] }), FIELDS], source: src('src/invoices.ts', 4) }),
            route({ handler: 'shared', middlewares: [responseCache({ ttl: '1m', scope: 'shared' }), FIELDS], source: src('src/invoices.ts', 8) }),
            route({ handler: 'team', middlewares: [responseCache({ ttl: '1m', scope: 'tenant' }), FIELDS], source: src('src/invoices.ts', 12) }),
            route({ handler: 'mine', middlewares: [responseCache({ ttl: '1m' }), FIELDS] }),
            route({ handler: 'personal', middlewares: [cacheControl(300, { private: true }), FIELDS] }),
            route({ handler: 'unread', middlewares: [{ type: 'ResponseCacheMiddleware' }, FIELDS], source: src('src/invoices.ts', 16) }),
            route({ handler: 'computed', middlewares: [{ type: 'CacheControl' }, FIELDS], source: src('src/invoices.ts', 20) }),
            route({ handler: 'both', middlewares: [cacheControl(300, { public: true, vary: ['Cookie'] }), responseCache({ ttl: '1m', scope: 'shared' }), FIELDS], source: src('src/invoices.ts', 24) }),
            route({ handler: 'unreadWhole', middlewares: [{ type: 'ResponseCacheMiddleware' }] }),
            route({ handler: 'whole', middlewares: [cacheControl(300, { public: true, vary: [] })] }),
            route({ handler: 'token', middlewares: [cacheControl(300, { public: true }), { type: 'NoStore', options: [] }, FIELDS] }),
          ],
        }),
        controller({ className: 'Reports', access: ['report:read'], middlewares: [FIELDS, cacheControl(60, { public: true })], routes: [route({ handler: 'summary', source: src('src/reports.ts', 6) })] }),
        controller({ className: 'Tokens', access: ['token:read'], middlewares: [{ type: 'NoStore', options: [] }, FIELDS], routes: [route({ handler: 'issue', middlewares: [cacheControl(300, { public: true })] })] }),
      ],
    });
    expect(findings(sharedRedactedReply, m)).to.deep.equal([
      ['CACHE002', 'warning', `Invoices.catalog ${REDACTED} ${PUBLIC}`, 4],
      ['CACHE002', 'warning', `Invoices.shared ${REDACTED} ${refused('shared')}`, 8],
      ['CACHE002', 'warning', `Invoices.team ${REDACTED} ${refused('tenant')}`, 12],
      ['CACHE002', 'warning', `Invoices.unread ${REDACTED} ${unreadScope}`, 16],
      ['CACHE002', 'warning', `Invoices.computed ${REDACTED} ${unread('CacheControl has arguments')}`, 20],
      ['CACHE002', 'warning', `Invoices.both ${REDACTED} ${PUBLIC}`, 24],
      ['CACHE002', 'warning', `Reports.summary ${REDACTED} ${PUBLIC}`, 6],
    ]);
  });
});
