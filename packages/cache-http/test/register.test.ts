import 'mocha';
import { expect } from 'chai';
import { CacheConfigError, CacheScope } from '@spinajs/cache';
import type { IContainer } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { BaseController, BasePath, CacheControl, Get, IdempotencyScopePart, Middleware, Ok, ParameterType, RouteMiddleware, RouteType } from '@spinajs/http';
import type { IController, IMiddlewareDescriptor, IRoute, IRouteParameter } from '@spinajs/http';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { ResponseCache, ResponseCacheMiddleware, ResponseValidatorMiddleware } from '../src/index.js';
import type { ResponseCacheOptions } from '../src/index.js';
import { resolveResponseCacheOptions } from '../src/options.js';
import { ResponseCacheRules } from '../src/rules.js';
import { SILENT_LOGGER } from './support/server.js';

/** Declares what authz-http's AuthzFieldsMiddleware declares: its reply is shaped for the caller. */
class PerCallerFilter extends RouteMiddleware {
  public static readonly PerPrincipalReply = true;
}

/** What tenancy-http's TenantIdempotencyScope is: a tenant in the key. */
class TenantPart extends IdempotencyScopePart {
  public partOf(): string | undefined {
    return undefined;
  }
}

/** What tenancy-cache's scope is: a tenant that only the keys of the cache itself hold. */
class TenantSegments extends CacheScope {
  public segments(): readonly string[] {
    return [];
  }
}

@BasePath('items')
class Plain extends BaseController {}

@BasePath('items')
@Middleware(PerCallerFilter)
class Filtered extends BaseController {}

const SHARED = { ttl: '1m', scope: 'shared', sharedBecause: 'the test reply is public' } as const;

const route = (type: RouteType, middlewares: IMiddlewareDescriptor[], parameters: IRouteParameter[] = []): IRoute => ({
  Type: type,
  Method: 'list',
  Path: 'list',
  Parameters: new Map(parameters.map((p) => [p.Index, p])),
  Middlewares: middlewares,
  Policies: [],
  Options: null,
  Schema: null,
});

const rejection = (promise: Promise<unknown>): Promise<unknown> => promise.then(() => undefined, (err: unknown) => err);

/** A route argument as http's parameter decorators record it; `@Header('x-secret')` gives the options `{ key: 'x-secret' }`. */
const arg = (Type: string, Name: string, Options: object = {}): IRouteParameter => ({ Index: 0, Type, Name, Options, RuntimeType: String });

describe('ResponseCacheMiddleware registration', () => {
  let app: TestApp;

  before(async () => {
    app = await createTestApp({ config: { logger: SILENT_LOGGER } });
  });

  after(async () => {
    await app?.dispose();
  });

  const mount = async (options: ResponseCacheOptions, type: RouteType, before: IMiddlewareDescriptor[] = [], after: IMiddlewareDescriptor[] = [], controller: IController = new Plain(), parameters: IRouteParameter[] = []): Promise<void> => {
    const resolved = resolveResponseCacheOptions(options);
    const middleware = await app.container.resolve(ResponseCacheMiddleware, [resolved]);
    await middleware.onRegister(route(type, [...before, { Type: ResponseCacheMiddleware, Options: [resolved] }, ...after], parameters), '/items/list', controller);
  };
  const reading = (options: ResponseCacheOptions, ...parameters: IRouteParameter[]): Promise<void> => mount(options, RouteType.GET, [], [], new Plain(), parameters);

  it('mounts on a GET route with CacheControl entered before it, and on a HEAD route', async () => {
    await mount({ ttl: '1m' }, RouteType.GET, [{ Type: CacheControl, Options: [60] }]);
    await mount({ ttl: '1m' }, RouteType.HEAD);
  });

  it('refuses a route of another method', async () => {
    const err = await rejection(mount({ ttl: '1m' }, RouteType.POST));
    expect(err).to.be.instanceOf(InvalidArgument);
    expect((err as Error).message).to.eq('POST /items/list: @ResponseCache caches GET and HEAD routes, not a POST route');
  });

  it('checks options from @Middleware() as @ResponseCache does: refuses wrong ones, naming the route, and mounts valid ones', async () => {
    const register = async (options: unknown): Promise<void> => {
      const middleware = await app.container.resolve(ResponseCacheMiddleware, [options]);
      await middleware.onRegister(route(RouteType.GET, []), '/items/list', new Plain());
    };
    // each would share one caller's reply
    for (const [options, reason] of [
      [{ ttl: '1m', scope: 'Principal' }, "scope must be 'principal', 'tenant' or 'shared'"],
      [{ ttl: '1m', scope: 'shared' }, "scope 'shared' gives one stored reply to many callers"],
    ] as const) {
      const err = await rejection(register(options));
      expect(err).to.be.instanceOf(InvalidArgument);
      expect((err as Error).message).to.contain(`GET /items/list: @ResponseCache ${reason}`);
    }
    await register({ ttl: '1m' });
  });

  it("refuses a store the mounted class does not keep: @Middleware(ResponseCacheMiddleware) with 'validator' would store the body", async () => {
    for (const [type, store, kept] of [
      [ResponseCacheMiddleware, 'validator', 'body'],
      [ResponseValidatorMiddleware, 'body', 'validator'],
    ] as const) {
      const middleware = await app.container.resolve<ResponseCacheMiddleware | ResponseValidatorMiddleware>(type, [{ ttl: '1m', store }]);
      const err = await rejection(middleware.onRegister(route(RouteType.GET, []), '/items/list', new Plain()));
      expect(err).to.be.instanceOf(InvalidArgument);
      expect((err as Error).message).to.contain(`GET /items/list: ${type.name} keeps store '${kept}', not '${store}'`);
    }
  });

  it('refuses a CacheControl mounted after it, which a stored reply would never pass', async () => {
    const err = await rejection(mount({ ttl: '1m' }, RouteType.GET, [], [{ Type: CacheControl, Options: [60] }]));
    expect(err).to.be.instanceOf(InvalidArgument);
    expect((err as Error).message).to.contain('is mounted after @ResponseCache');
  });

  it('refuses a cache the configuration does not have', async () => {
    expect(await rejection(mount({ ttl: '1m', cache: 'replies' }, RouteType.GET))).to.be.instanceOf(CacheConfigError);
  });

  it('refuses a tenant or shared scope where the route or its controller shapes the reply per principal', async () => {
    const filter: IMiddlewareDescriptor = { Type: PerCallerFilter, Options: [] };
    for (const scope of ['tenant', 'shared'] as const) {
      for (const err of [await rejection(mount({ ...SHARED, scope }, RouteType.GET, [filter])), await rejection(mount({ ...SHARED, scope }, RouteType.GET, [], [filter]))]) {
        expect(err).to.be.instanceOf(InvalidArgument);
        expect((err as Error).message).to.contain(`scope '${scope}' would give one caller's reply to others, but PerCallerFilter shapes the reply per principal`);
      }
    }
    expect(await rejection(mount(SHARED, RouteType.GET, [], [], new Filtered()))).to.be.instanceOf(InvalidArgument);
  });

  it('caches such a route per principal, and shares a route without it', async () => {
    await mount({ ttl: '1m' }, RouteType.GET, [{ Type: PerCallerFilter, Options: [] }]);
    await mount({ ttl: '1m' }, RouteType.GET, [], [], new Filtered());
    await mount(SHARED, RouteType.GET);
  });

  it('refuses a tenant or shared scope on a route that reads a request input the key does not hold', async () => {
    // at onRegister http has not named the arguments yet: Name is '' as in a real boot
    const header = 'or name the header in vary';
    const url = 'or read the value from the URL';
    const declare = 'or take what it reads as @Query, @Param or @Header arguments';
    const refused: [IRouteParameter, string, string][] = [
      [arg(ParameterType.FromHeader, '', { key: 'X-Secret' }), 'the header x-secret, which is not in the key', header],
      [arg(ParameterType.FromHeader, '', { key: undefined }), 'the header of the argument #1, which @Header() does not name', "or write @Header('<name>') and name the header in vary"],
      [arg(ParameterType.FromCookie, ''), 'the header cookie, which is not in the key', header],
      [arg(ParameterType.UserAgent, ''), 'the header user-agent, which is not in the key', header],
      [arg(ParameterType.Referer, ''), 'the header referer, which is not in the key', header],
      [arg(ParameterType.Req, ''), 'the request object of the argument #1, whose reads the key cannot see', declare],
      [arg(ParameterType.Res, ''), 'the response object of the argument #1, whose reads the key cannot see', declare],
      ...[ParameterType.FromSession, ParameterType.Headers, ParameterType.Ip, ParameterType.RequestId, 'CurrentPrincipalArg', 'CurrentUserArg', 'AuthnSessionDataArg', ParameterType.FromBody, ParameterType.RawBody, 'RequestStreamArg'].map((type): [IRouteParameter, string, string] => [arg(type, ''), `the argument #1 of type '${type}', which is not in the key`, url]),
    ];
    for (const [param, what, hint] of refused) {
      const err = await rejection(reading(SHARED, param));
      expect(err, what).to.be.instanceOf(InvalidArgument);
      expect((err as Error).message).to.eq(`GET /items/list: @ResponseCache scope 'shared' would give one caller's reply to others, but the route reads ${what}: cache it with scope 'principal', ${hint}`);
    }
    // http reads the referer from either spelling
    const half = await rejection(reading({ ...SHARED, vary: ['Referer'] }, arg(ParameterType.Referer, '')));
    expect(half).to.be.instanceOf(InvalidArgument);
    expect((half as Error).message).to.contain('the route reads the header referrer, which is not in the key');
    // per principal the key holds the caller: the same arguments mount
    for (const [param] of refused) await reading({ ttl: '1m' }, param);
  });

  it('shares a route whose arguments come from the URL, the container, Accept or a header in vary', async () => {
    await reading({ ...SHARED, vary: ['X-Region', 'user-agent', 'Cookie', 'referer', 'referrer'] }, ...[ParameterType.FromQuery, ParameterType.QueryField, ParameterType.FromParams, ParameterType.ParamField, ParameterType.FromDi, ParameterType.RequestType, ParameterType.UserAgent, ParameterType.FromCookie].map((type, Index) => ({ ...arg(type, `a${Index}`), Index })), { ...arg(ParameterType.FromHeader, 'xRegion', { key: 'x-region' }), Index: 8 }, { ...arg(ParameterType.FromHeader, '', { key: 'Accept' }), Index: 9 }, { ...arg(ParameterType.FromHeader, 'transform', { key: 'X-Data-Transform' }), Index: 10 }, { ...arg(ParameterType.Referer, ''), Index: 11 });
  });

  /** Throws what the registration of a `'tenant'` route in `container` would throw. */
  const checkTenantRoute = async (container: IContainer): Promise<void> => {
    const rules = await container.resolve(ResponseCacheRules);
    rules.checkRoute(new PerCallerFilter(), route(RouteType.GET, []), 'GET /items/list', new Plain(), resolveResponseCacheOptions({ ...SHARED, scope: 'tenant' }));
  };

  it("takes a tenant part only the child container of the route has, also after the root's rules exist", async () => {
    await app.container.resolve(ResponseCacheRules);
    const child = app.container.child();
    child.register(TenantPart).as(IdempotencyScopePart);
    await checkTenantRoute(child);
  });

  it('takes a CacheScope alone as the tenant of a tenant route', async () => {
    const child = app.container.child();
    child.register(TenantSegments).as(CacheScope);
    await checkTenantRoute(child);
  });

  it('refuses a tenant scope while nothing puts a tenant into the key', async () => {
    const err = await rejection(mount({ ...SHARED, scope: 'tenant' }, RouteType.GET));
    expect(err).to.be.instanceOf(InvalidArgument);
    expect((err as Error).message).to.eq("GET /items/list: @ResponseCache scope 'tenant' needs a tenant in the key: install @spinajs/tenancy-http, or register an IdempotencyScopePart or a CacheScope");

    app.container.register(TenantPart).as(IdempotencyScopePart);
    await mount({ ...SHARED, scope: 'tenant' }, RouteType.GET);
    expect(((await rejection(reading({ ...SHARED, scope: 'tenant' }, arg(ParameterType.FromCookie, 'sid')))) as Error).message).to.contain("scope 'tenant' would give one caller's reply to others, but the route reads the header cookie");
  });

  it('mounts a second @ResponseCache in place of the first, on an inherited route only for the subclass', () => {
    class Prices extends BaseController {
      @Get('prices')
      @ResponseCache({ ttl: '1m', tags: ['any:price'] })
      public prices() {
        return new Ok({});
      }
    }
    class LivePrices extends Prices {
      @ResponseCache({ ttl: '1s', store: 'validator' })
      public override prices() {
        return super.prices();
      }
    }
    const mounted = (controller: BaseController): unknown[] => (controller.Descriptor.Routes.get('prices')?.Middlewares ?? []).map(({ Type, Options }) => [Type, Options]);

    expect(mounted(new LivePrices())).to.deep.eq([[ResponseValidatorMiddleware, [resolveResponseCacheOptions({ ttl: '1s', store: 'validator' })]]]);
    expect(mounted(new Prices())).to.deep.eq([[ResponseCacheMiddleware, [resolveResponseCacheOptions({ ttl: '1m', tags: ['any:price'] })]]]);
  });

  it('describes its ETag and its 304 for an API document, whichever store the route uses', async () => {
    for (const type of [ResponseCacheMiddleware, ResponseValidatorMiddleware]) {
      const middleware = await app.container.resolve<ResponseCacheMiddleware | ResponseValidatorMiddleware>(type, [{ ttl: '1m' }]);
      const { headers, responses } = middleware.documentation();
      expect([Object.keys(headers ?? {}), Object.keys(responses ?? {})], type.name).to.deep.eq([['ETag'], ['304']]);
    }
  });

  it('keeps an ETag under another key than a stored reply of the same request', async () => {
    const keyOf = async (type: typeof ResponseCacheMiddleware | typeof ResponseValidatorMiddleware): Promise<string> => {
      const middleware = await app.container.resolve<ResponseCacheMiddleware | ResponseValidatorMiddleware>(type, [{ ttl: '1m', store: type === ResponseValidatorMiddleware ? 'validator' : 'body' }]);
      await middleware.onRegister(route(RouteType.GET, []), '/items/list', new Plain());
      const Principal = { type: 'user', id: 'ann', authenticated: true, source: 'test', attributes: {} };
      return String(await Reflect.apply(Reflect.get(middleware, 'keyOf'), middleware, [{ originalUrl: '/items/list', headers: {} }, { Principal }]));
    };
    const reply = await keyOf(ResponseCacheMiddleware);

    expect(reply).to.eq(await keyOf(ResponseCacheMiddleware)).and.to.match(/^[\w-]{43}$/);
    expect(await keyOf(ResponseValidatorMiddleware)).to.match(/^[\w-]{43}$/).and.not.eq(reply);
  });

  it('names the route in an option it refuses at import', () => {
    const declare = (): unknown => {
      class Prices extends BaseController {
        @Get('prices')
        @ResponseCache({ ttl: '1m', scope: 'shared' })
        public prices() {
          return new Ok({});
        }
      }
      return Prices;
    };
    expect(declare).to.throw(InvalidArgument, "Prices.prices: @ResponseCache scope 'shared' gives one stored reply to many callers");
  });
});
