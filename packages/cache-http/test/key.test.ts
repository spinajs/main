import 'mocha';
import { expect } from 'chai';
import fc from 'fast-check';
import { CacheKeys, CacheScope } from '@spinajs/cache';
import { Container } from '@spinajs/di';
import { DataTransformer, IdempotencyScopePart, RouteType, routeChainName } from '@spinajs/http';
import type { IActionLocalStoregeContext } from '@spinajs/http';
import { UNATTENDED } from '@spinajs/principal';
import type { AuthnFacts, Principal } from '@spinajs/principal';
import type { ResponseCacheScope } from '../src/index.js';
import { LanguageKeyPart, ResponseCacheKeyPart, ResponseCacheKeys } from '../src/key.js';
import type { ResponseCacheKeyAnswer, ResponseCacheRequest, ResponseCacheRoute } from '../src/key.js';

const user = (id: string, more: Partial<Principal> = {}): Principal => ({ type: 'user', id, authenticated: true, source: 'test', attributes: {}, ...more });
const store = (values: Record<string, unknown>): IActionLocalStoregeContext => ({ requestId: 'r1', responseStart: new Date(0), responseEnd: new Date(0), responseTime: 0, realIp: undefined, ...values });
const SIGNED_IN: AuthnFacts = { method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date(0) };
const ANONYMOUS: Principal = { type: 'anonymous', id: 'anonymous', authenticated: false, source: 'anonymous', attributes: {} };
const ALICE = user('alice');

class TenantPart extends IdempotencyScopePart {
  public partOf(storage: object): string | undefined {
    return 'tenant' in storage && typeof storage.tenant === 'string' ? `tenant:${storage.tenant}` : undefined;
  }
}

class RegionPart extends ResponseCacheKeyPart {
  public partOf(storage: IActionLocalStoregeContext): string | undefined {
    return 'region' in storage && typeof storage.region === 'string' ? `region:${storage.region}` : undefined;
  }
}

/** A container with both kinds of parts; a key service of its own reads them. */
function containerWithParts(): Container {
  const container = new Container();
  container.register(TenantPart).as(IdempotencyScopePart);
  container.register(RegionPart).as(ResponseCacheKeyPart);
  container.register(LanguageKeyPart).as(ResponseCacheKeyPart);
  return container;
}

const KEYS = containerWithParts().resolve(ResponseCacheKeys);
class PerCaller extends DataTransformer {
  public static readonly PerPrincipalReply = true;

  public get Type(): string {
    return 'per-caller';
  }

  public transform(data: unknown): unknown {
    return data;
  }
}

class Plain extends DataTransformer {
  public get Type(): string {
    return 'plain';
  }

  public transform(data: unknown): unknown {
    return data;
  }
}

const ITEMS: ResponseCacheRoute = { namespace: routeChainName({ Type: RouteType.GET }, '/items'), scope: 'principal', vary: ['x-region'] };

interface Ask {
  readonly route?: Partial<ResponseCacheRoute>;
  readonly url?: string;
  readonly headers?: ResponseCacheRequest['headers'];
  readonly storage?: Record<string, unknown>;
}

const answerTo = ({ route, url = '/items?page=1', headers = { accept: 'application/json' }, storage = { Principal: ALICE } }: Ask = {}, keys = KEYS): Promise<ResponseCacheKeyAnswer> =>
  keys.keyOf({ ...ITEMS, ...route }, { originalUrl: url, headers }, store(storage));

async function keyOf(ask: Ask = {}, keys = KEYS): Promise<string | undefined> {
  const answer = await answerTo(ask, keys);
  return 'key' in answer ? answer.key : undefined;
}

async function expectDistinct(asks: readonly Ask[]): Promise<void> {
  const keys = await Promise.all(asks.map((ask) => keyOf(ask)));
  expect(keys).to.not.include(undefined);
  keys.forEach((key, i) => expect(keys.indexOf(key), JSON.stringify(asks[i])).to.eq(i));
}

const json = (headers: ResponseCacheRequest['headers']): ResponseCacheRequest['headers'] => ({ accept: 'application/json', ...headers });

describe('response cache key', () => {
  it('keeps requests apart that differ in the route, the URL or a header the key reads', async () => {
    await expectDistinct([
      {},
      { route: { namespace: routeChainName({ Type: RouteType.HEAD }, '/items') } },
      { route: { namespace: routeChainName({ Type: RouteType.GET }, '/items/:id') } },
      ...['/Items?page=1', '/items/?page=1', '/items?page=1&page=2', '/items?page=2&page=1', '/items?page=1,2', '/items?%70age=1', '/items?page=%31', '/items', '/items?'].map((url) => ({ url })),
      ...['/items?q=a+b', '/items?q=a%20b', '/items?q=a/b', '/items?q=a%2Fb', '/items?q=a%2fb'].map((url) => ({ url })),
      { headers: {} },
      ...['', 'undefined', 'null', 'text/html'].map((accept) => ({ headers: { accept } })),
      { headers: json({ 'x-data-transform': 'pure' }) },
      ...['eu', 'us', '', 'undefined', ['eu', 'us'], 'eu, us'].map((region) => ({ headers: json({ 'x-region': region }) })),
      { route: { vary: [] } },
      { route: { vary: ['x-other'] } },
    ]);
  });

  it('reads no header the route does not name, and gives one request one key', async () => {
    const key = await keyOf();
    expect(await keyOf({ headers: json({ 'x-other': '1', cookie: 'sid=1', authorization: 'Bearer t' }) })).to.eq(key);
    expect(await keyOf({ route: { vary: ['X-Region'] }, headers: json({ 'x-region': 'eu' }) })).to.eq(await keyOf({ headers: json({ 'x-region': 'eu' }) }));
    expect(await keyOf({ headers: { Accept: 'application/json', 'X-Region': 'eu' } }), 'header names in another case').to.eq(await keyOf({ headers: json({ 'x-region': 'eu' }) }));
    // V8 holds this slice in two-byte form, so an encoding by node:v8 would give it another key
    const url = '/items?page=1&sort=name&filter=all';
    expect(await keyOf({ url: `ā${url}`.slice(1) })).to.eq(await keyOf({ url }));
  });

  it('keeps principals apart: type, id, restriction, delegation, impersonation, and the strength and the tenant of the sign-in', async () => {
    const principals: Principal[] = [
      ALICE,
      user('Alice'),
      user('alice '),
      user('user:alice'),
      user('alice', { type: 'user:user' }),
      user('alice', { type: 'service' }),
      user('1'),
      user('alice', { ceiling: { permissions: ['invoice:read'] } }),
      user('alice', { ceiling: { permissions: [] } }),
      user('alice', { ceiling: {} }),
      user('alice', { onBehalfOf: user('bob') }),
      user('alice', { onBehalfOf: user('bob'), delegation: 'inherit' }),
      user('alice', { authn: { ...SIGNED_IN, impersonator: { type: 'user', id: 'root' } } }),
      user('alice', { authn: SIGNED_IN }),
      user('alice', { authn: { ...SIGNED_IN, assurance: 'aal2', mfa: ['totp'] } }),
      user('alice', { authn: { ...SIGNED_IN, strategy: 'oidc:google' } }),
      user('alice', { authn: { ...SIGNED_IN, tenant: 'acme' } }),
      user('alice', { authn: { ...SIGNED_IN, tenant: '*' } }),
      user('alice', { companions: [{ type: 'user', id: 'bob' }] }),
      user('link-1', { type: 'link', companions: [{ type: 'user', id: 'alice' }] }),
    ];
    await expectDistinct(principals.map((principal) => ({ storage: { Principal: principal } })));
    const mfa = (...steps: string[]): Principal => user('alice', { authn: { ...SIGNED_IN, mfa: steps }, attributes: { at: steps.length } });
    expect(await keyOf({ storage: { Principal: mfa('totp', 'webauthn') } })).to.eq(await keyOf({ storage: { Principal: mfa('webauthn', 'totp') } }));
  });

  it('never keys a per-principal request whose caller is not one authenticated principal', async () => {
    const callers = [{}, { Principal: undefined }, { Principal: null }, { Principal: ANONYMOUS }, { Principal: UNATTENDED }, { Principal: 'user:alice' }, { Principal: { type: 'user', id: 1, authenticated: true } }, { Principal: { type: 'user', id: 'alice' } }, { Principal: { ...ALICE, authenticated: 'true' } }, { AuthnPrincipal: ALICE }];
    for (const storage of callers) {
      expect(await keyOf({ storage }), JSON.stringify(storage)).to.eq(undefined);
    }
  });

  it('never keys, and never throws on, a principal it cannot read whole', async () => {
    const cyclic: { -readonly [K in keyof Principal]: Principal[K] } = user('alice');
    cyclic.onBehalfOf = cyclic;
    const malformed: object[] = [{ authn: { ...SIGNED_IN, mfa: 1 } }, { authn: { ...SIGNED_IN, mfa: 'totp' } }, { authn: { ...SIGNED_IN, assurance: 2 } }, { authn: { ...SIGNED_IN, impersonator: { id: 'root' } } }, { onBehalfOf: { id: 'bob' } }, { onBehalfOf: { type: 'user', id: 'bob', authenticated: true, ceiling: { roles: 'admin' } } }, { ceiling: { expiresAt: '2027-01-01' } }, { ceiling: { roles: 'admin' } }, { ceiling: { resources: [{ id: 'f1' }] } }, { ceiling: 'none' }, { companions: [{ id: 'bob' }] }, { delegation: 1, onBehalfOf: user('bob') }];
    for (const more of malformed) expect(await keyOf({ storage: { Principal: { ...ALICE, ...more } } }), JSON.stringify(more)).to.eq(undefined);
    expect(await keyOf({ storage: { Principal: cyclic } }), 'cycle').to.eq(undefined);
  });

  it('keys a tenant or shared route without the principal, and never as a per-principal route', async () => {
    for (const scope of ['tenant', 'shared'] as const) {
      const keys = await Promise.all([{ Principal: ALICE }, { Principal: user('bob') }, { Principal: ANONYMOUS }, {}].map((storage) => keyOf({ route: { scope }, storage })));
      expect(new Set(keys).size).to.eq(1);
    }
    await expectDistinct([{}, { route: { scope: 'tenant' } }, { route: { scope: 'shared' } }]);
  });

  it('keeps tenants apart through the scope parts of the key and through a CacheScope of the store key', async () => {
    await expectDistinct([{ storage: { Principal: ALICE, tenant: 'acme' } }, { storage: { Principal: ALICE, tenant: 'globex' } }, { storage: { Principal: ALICE, tenant: '' } }, {}]);
    await expectDistinct(['acme', 'globex'].map((tenant) => ({ route: { scope: 'shared' }, storage: { tenant } })));
    let tenant: string | null = 'acme';
    class TestTenantScope extends CacheScope {
      public segments(): readonly string[] | null {
        return tenant === null ? null : [tenant];
      }
    }
    const container = new Container();
    container.register(TestTenantScope).as(CacheScope);
    const key = (await keyOf({ route: { scope: 'shared' } })) ?? '';
    const keys = container.resolve(CacheKeys);
    const acme = await keys.storeKey('replies', key);
    tenant = 'globex';
    expect(await keys.storeKey('replies', key)).to.not.eq(acme);
    tenant = null;
    expect(await keys.storeKey('replies', key)).to.eq(null);
  });

  it('adds the language and the parts an application registers, in whatever order', async () => {
    await expectDistinct([{}, { storage: { Principal: ALICE, language: 'pl' } }, { storage: { Principal: ALICE, language: 'en' } }, { storage: { Principal: ALICE, region: 'eu' } }]);
    const turned = new Container();
    for (const part of [LanguageKeyPart, RegionPart]) turned.register(part).as(ResponseCacheKeyPart);
    turned.register(TenantPart).as(IdempotencyScopePart);
    const ask = { storage: { Principal: ALICE, language: 'pl', region: 'eu', tenant: 'acme' } };
    expect(await keyOf(ask, turned.resolve(ResponseCacheKeys))).to.eq(await keyOf(ask));
  });

  it('reads a part registered after the first key too, and those of a child container only in the child', async () => {
    const container = new Container();
    container.register(LanguageKeyPart).as(ResponseCacheKeyPart);
    const keys = container.resolve(ResponseCacheKeys);
    const [acme, globex] = ['acme', 'globex'].map((tenant) => ({ route: { scope: 'tenant' as const }, storage: { tenant, region: tenant } }));
    expect(await keyOf(acme, keys)).to.eq(await keyOf(globex, keys));

    const child = container.child();
    child.register(RegionPart).as(ResponseCacheKeyPart);
    expect(await keyOf(acme, child.resolve(ResponseCacheKeys))).to.not.eq(await keyOf(globex, child.resolve(ResponseCacheKeys)));
    expect(await keyOf(acme, keys)).to.eq(await keyOf(globex, keys));

    container.register(TenantPart).as(IdempotencyScopePart);
    expect(await keyOf(acme, keys)).to.not.eq(await keyOf(globex, keys));
  });

  it('gives no key to a request with a body, whatever the case of its header names', async () => {
    for (const headers of [{ 'content-length': '2' }, { 'transfer-encoding': 'chunked' }, { 'Content-Length': '2' }]) {
      expect(await answerTo({ headers }), JSON.stringify(headers)).to.have.property('uncached').that.contains('a request with a body');
    }
    expect(await keyOf({ headers: json({ 'content-length': '0' }) })).to.eq(await keyOf());
  });

  it('gives no key when a transformer shapes the reply per principal, also one a child container hides behind its own', async () => {
    const container = containerWithParts();
    container.register(PerCaller).as(DataTransformer);
    const child = container.child();
    child.register(Plain).as(DataTransformer);
    const asked = (name: string): Ask => ({ route: { scope: 'shared' }, headers: { 'x-data-transform': name } });
    for (const keys of [container.resolve(ResponseCacheKeys), child.resolve(ResponseCacheKeys)]) {
      expect(await answerTo(asked('per-caller'), keys)).to.have.property('uncached').that.contains('x-data-transform');
      expect(await answerTo(asked('plain'), keys)).to.have.property('key');
    }
  });

  describe('as a property of generated requests', () => {
    const ATOMS = ['', '/', '//', '?', '&', '=', ',', ', ', '%', '%2F', '%25', '+', ' ', 'a', 'A', '1', 'undefined', 'null', '"', '\\', '[', ']', ':', 'é', '日本', '😀'];
    const text = fc.array(fc.constantFrom(...ATOMS), { maxLength: 3 }).map((parts) => parts.join(''));
    const optional = <T>(arbitrary: fc.Arbitrary<T>): fc.Arbitrary<T | undefined> => fc.option(arbitrary, { nil: undefined });
    const headerValue = optional(fc.oneof(text, fc.array(text, { minLength: 1, maxLength: 2 })));
    const caller = fc.record({ type: fc.constantFrom('user', 'User', 'service', 'anonymous'), id: text, authenticated: fc.boolean(), permissions: optional(fc.subarray(['a:read', 'b:read'])), impersonator: optional(text) });
    const generated = fc.record({
      type: fc.constantFrom(RouteType.GET, RouteType.HEAD),
      path: text,
      scope: fc.constantFrom<ResponseCacheScope>('principal', 'tenant', 'shared'),
      vary: fc.subarray<'x-a' | 'x-b'>(['x-a', 'x-b']),
      url: text,
      headers: fc.record({ accept: headerValue, 'x-data-transform': headerValue, 'x-a': headerValue, 'x-b': headerValue }),
      caller: optional(caller),
      tenant: optional(text),
      language: optional(text),
      region: optional(text),
      noise: fc.record({ header: headerValue, attributes: fc.dictionary(text, text, { maxKeys: 2 }), caller: optional(caller) }),
    });
    type Generated = typeof generated extends fc.Arbitrary<infer T> ? T : never;
    type Caller = NonNullable<Generated['caller']>;

    const principalOf = (c: Caller | undefined, attributes: Record<string, string> = {}): Principal | undefined =>
      c === undefined
        ? undefined
        : user(c.id, { type: c.type, authenticated: c.authenticated, attributes, ...(c.permissions ? { ceiling: { permissions: c.permissions } } : {}), ...(c.impersonator === undefined ? {} : { authn: { ...SIGNED_IN, impersonator: { type: 'user', id: c.impersonator } } }) });

    const keyFor = (g: Generated, noisy = false): Promise<string | undefined> => {
      const caller = noisy && g.scope !== 'principal' ? g.noise.caller : g.caller;
      const storage = { Principal: principalOf(caller, noisy ? g.noise.attributes : {}), tenant: g.tenant, language: g.language, region: g.region };
      const headers = noisy ? { ...g.headers, 'x-c': g.noise.header } : g.headers;
      return keyOf({ route: { namespace: routeChainName({ Type: g.type }, g.path), scope: g.scope, vary: g.vary }, url: g.url, headers, storage });
    };

    // What the reply may depend on, written out independently of the key: two requests share an entry exactly when it is equal.
    const tagged = (value: unknown): unknown => (value === undefined ? 'absent' : ['given', value]);
    const identity = (g: Generated): string | undefined => {
      const c = g.caller;
      if (g.scope === 'principal' && c?.authenticated !== true) return undefined;
      const principal = g.scope === 'principal' && c ? [c.type, c.id, c.permissions ?? null, c.impersonator ?? null] : null;
      return JSON.stringify([g.type, g.path, g.scope, principal, g.url, tagged(g.headers.accept), tagged(g.headers['x-data-transform']), g.vary.map((name) => [name, tagged(g.headers[name])]), tagged(g.tenant), tagged(g.language), tagged(g.region)]);
    };

    // Random pairs almost never differ in one part only, so the pair property alone misses a part the key drops.
    type Change = readonly [string, (g: Generated, from: Generated) => Generated];
    const part = <K extends keyof Generated>(name: K): Change => [name, (g, from) => ({ ...g, [name]: from[name] })];
    const headerPart = <K extends keyof Generated['headers']>(name: K): Change => [name, (g, from) => ({ ...g, headers: { ...g.headers, [name]: from.headers[name] } })];
    const callerPart = <K extends keyof Caller>(name: K): Change => [`caller.${name}`, (g, from) => (g.caller && from.caller ? { ...g, caller: { ...g.caller, [name]: from.caller[name] } } : g)];
    const CHANGES: readonly Change[] = [
      ...(['type', 'path', 'scope', 'vary', 'url', 'caller', 'tenant', 'language', 'region'] as const).map(part),
      ...(['accept', 'x-data-transform', 'x-a', 'x-b'] as const).map(headerPart),
      ...(['type', 'id', 'authenticated', 'permissions', 'impersonator'] as const).map(callerPart),
    ];

    it('gives two requests that differ in any one part of the key two keys', async () => {
      await fc.assert(
        fc.asyncProperty(generated, generated, fc.constantFrom(...CHANGES), async (g, from, [name, change]) => {
          const changed = change(g, from);
          for (const request of [g, changed]) expect((await keyFor(request)) === undefined, name).to.eq(identity(request) === undefined);
          if (identity(g) !== undefined && identity(changed) !== undefined) expect((await keyFor(g)) === (await keyFor(changed)), name).to.eq(identity(g) === identity(changed));
        }),
        { seed: 20_261_126, numRuns: 2000 },
      );
    });

    it('gives two different requests two keys, one request one key, and none to a request without a principal', async () => {
      await fc.assert(
        fc.asyncProperty(fc.array(generated, { minLength: 2, maxLength: 25 }), async (requests) => {
          const byKey = new Map<string, string>();
          const byIdentity = new Map<string, string>();
          for (const g of requests) {
            const key = await keyFor(g);
            const id = identity(g);
            expect(key === undefined, JSON.stringify(g)).to.eq(id === undefined);
            if (key === undefined || id === undefined) continue;
            expect(await keyFor(g, true), 'a header or principal the key must not read').to.eq(key);
            expect(byKey.get(key) ?? id).to.eq(id);
            expect(byIdentity.get(id) ?? key).to.eq(key);
            byKey.set(key, id);
            byIdentity.set(id, key);
          }
        }),
        { seed: 20_261_126, numRuns: 400 },
      );
    });
  });
});
