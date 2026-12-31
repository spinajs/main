import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { InvalidOption } from '@spinajs/exceptions';

import { RealIp, parseTrustProxy, parseTrustProxyOverride, requestProxyTrust, trustedClientAddress, isTrustedPeer, requestOrigin } from '../src/middlewares/RealIp.js';
import type { ClientAddressSource, ProxyTrust } from '../src/middlewares/RealIp.js';
import { MemoryThrottleStore, ThrottleMiddleware } from '../src/middlewares/Throttle.js';
import { HTTP_CONFIGURATION_SCHEMA } from '../src/schemas/http.configuration.js';
import { createTestApp, disposeTestApps } from '@spinajs/testing';
import { bindConfigurationContainer } from '@spinajs/configuration';

const SOCKET = '203.0.113.9';
const SPOOF = '198.51.100.66';

/** A RealIp reading `http.trustProxy` (absent when undefined) from a Configuration the http schema checked. */
async function realIp(trustProxy: unknown) {
  const { container: child } = await createTestApp({ scope: 'child', bootstrap: false, schemas: [HTTP_CONFIGURATION_SCHEMA], config: trustProxy === undefined ? {} : { http: { trustProxy } } });
  return bindConfigurationContainer(new RealIp(), child);
}

interface IFakeReq extends ClientAddressSource {
  storage: { realIp?: string; proxyTrust?: ProxyTrust };
}

function fakeReq(xff?: string | string[], socket: string | undefined = SOCKET, extra: Record<string, unknown> = {}): IFakeReq {
  return { headers: xff === undefined ? {} : { 'x-forwarded-for': xff }, socket: { remoteAddress: socket }, storage: {}, ...extra };
}

/** Runs the onBefore hook the server would run for `req`. */
const run = (mw: RealIp, req: { storage: unknown }) => mw.onBefore({ req: req as never, res: {} as never, storage: req.storage as never });

describe('trusted client address (RealIp)', () => {
  afterEach(disposeTestApps);

  describe('parseTrustProxy', () => {
    const at = (v: unknown) => trustedClientAddress(SOCKET, '192.0.2.1, 192.0.2.2', parseTrustProxy(v, 'http.trustProxy'));

    it('null, undefined, false and 0 trust no proxy', () => {
      for (const v of [null, undefined, false, 0]) expect(at(v), String(v)).to.eq(SOCKET);
    });

    it('true is one hop, never trust-all', () => {
      expect(at(true)).to.eq('192.0.2.2');
    });

    it('a number is a hop count', () => {
      expect(at(1)).to.eq('192.0.2.2');
      expect(at(2)).to.eq('192.0.2.1');
    });

    it('a string is a comma-separated list; arrays take addresses, CIDRs and the express names', () => {
      expect(at(`${SOCKET}, 192.0.2.2`)).to.eq('192.0.2.1');
      expect(at(['203.0.113.0/24'])).to.eq('192.0.2.2');
      expect(trustedClientAddress('127.0.0.1', '10.1.2.3, 192.168.0.4', parseTrustProxy(['loopback', 'uniquelocal'], 'k'))).to.eq('10.1.2.3');
      expect(trustedClientAddress('169.254.1.1', SPOOF, parseTrustProxy('linklocal', 'k'))).to.eq(SPOOF);
    });

    it('throws InvalidOption naming the key for a bad value or entry', () => {
      for (const v of [-1, 1.5, Number.NaN, 'not-an-ip', ['10.0.0.0/33'], ['::1/129'], ['10.0.0.0/x'], ['1.2.3.4', 'x'], {}, () => 1]) {
        expect(() => parseTrustProxy(v, 'authn.http.trustProxy'), JSON.stringify(v) ?? String(v))
          .to.throw(InvalidOption)
          .with.property('message')
          .that.contains('authn.http.trustProxy');
      }
    });
  });

  describe('trustedClientAddress', () => {
    const hops = (n: number) => parseTrustProxy(n, 'k');

    it('without trust is the socket address, whatever X-Forwarded-For says', () => {
      expect(trustedClientAddress(SOCKET, SPOOF, hops(0))).to.eq(SOCKET);
    });

    it('a hop count takes the entry that many steps from the socket: spoofed entries left of it are ignored', () => {
      expect(trustedClientAddress(SOCKET, `${SPOOF}, 192.0.2.1`, hops(1))).to.eq('192.0.2.1');
      expect(trustedClientAddress(SOCKET, `198.51.100.1, ${SPOOF}`, hops(1))).to.eq(SPOOF);
    });

    it('a hop count larger than the chain gives the farthest address', () => {
      expect(trustedClientAddress(SOCKET, '192.0.2.1, 192.0.2.2', hops(5))).to.eq('192.0.2.1');
      expect(trustedClientAddress(SOCKET, undefined, hops(3))).to.eq(SOCKET);
    });

    it('a CIDR list walks from the socket while the address is trusted', () => {
      const trust = parseTrustProxy(['203.0.113.0/24', '10.0.0.0/8'], 'k');
      expect(trustedClientAddress(SOCKET, `${SPOOF}, 192.0.2.1, 10.0.0.5`, trust)).to.eq('192.0.2.1');
      expect(trustedClientAddress('192.0.2.200', `${SPOOF}`, trust), 'an untrusted socket is the client').to.eq('192.0.2.200');
      expect(trustedClientAddress(SOCKET, '10.0.0.1, 10.0.0.2', trust), 'all trusted: the farthest').to.eq('10.0.0.1');
    });

    it('an entry that is not an IP stops the walk; a non-IP is never returned', () => {
      expect(trustedClientAddress(SOCKET, `${SPOOF}, evil.example`, hops(2))).to.eq(SOCKET);
      expect(trustedClientAddress(SOCKET, `${SPOOF}, 192.0.2.1:8080, 192.0.2.2`, hops(3))).to.eq('192.0.2.2');
      expect(trustedClientAddress(SOCKET, `${SPOOF}, , 192.0.2.2`, hops(3))).to.eq('192.0.2.2');
      expect(trustedClientAddress(SOCKET, '<script>', parseTrustProxy([SOCKET], 'k'))).to.eq(SOCKET);
      expect(trustedClientAddress('not-an-ip', SPOOF, hops(1))).to.eq(undefined);
    });

    it('a hop count counts a socket without an address (a Unix socket or pipe) as the first proxy', () => {
      expect(trustedClientAddress(undefined, `${SPOOF}, 192.0.2.1`, hops(1))).to.eq('192.0.2.1');
      expect(trustedClientAddress(undefined, `${SPOOF}, 192.0.2.1`, hops(2))).to.eq(SPOOF);
      for (const xff of [undefined, '', 'not-an-ip']) expect(trustedClientAddress(undefined, xff, hops(1)), String(xff)).to.eq(undefined);
    });

    it('without a hop count a socket without an address has no client address', () => {
      expect(trustedClientAddress(undefined, SPOOF, hops(0))).to.eq(undefined);
      expect(trustedClientAddress(undefined, SPOOF, parseTrustProxy(['loopback', 'uniquelocal'], 'k'))).to.eq(undefined);
    });

    it('an empty header leaves the socket address', () => {
      expect(trustedClientAddress(SOCKET, '', hops(1))).to.eq(SOCKET);
      expect(trustedClientAddress(SOCKET, '  ', parseTrustProxy([SOCKET], 'k'))).to.eq(SOCKET);
    });

    it('handles IPv6', () => {
      const trust = parseTrustProxy(['2001:db8::/32'], 'k');
      expect(trustedClientAddress('2001:db8::1', '2001:db8:ffff::1, 2001:db8::2', trust)).to.eq('2001:db8:ffff::1');
      expect(trustedClientAddress('2001:db8::1', '2001:4860::8888, 2001:db8::2', trust)).to.eq('2001:4860::8888');
      expect(trustedClientAddress('::1', '2001:4860::8888', hops(1))).to.eq('2001:4860::8888');
    });

    it('refuses an IPv6 zone id in X-Forwarded-For and in the trust setting, which isIP accepts', () => {
      expect(trustedClientAddress(SOCKET, 'fe80::1%eth0', hops(1))).to.eq(SOCKET);
      expect(trustedClientAddress(SOCKET, `${SPOOF}, fe80::1%25eth0`, hops(2)), 'the walk stops at it').to.eq(SOCKET);
      expect(trustedClientAddress(SOCKET, '::ffff:192.0.2.1%1', hops(1))).to.eq(SOCKET);
      expect(trustedClientAddress('fe80::2%eth0', 'fe80::1%eth0', hops(1)), 'from a link-local proxy too').to.eq('fe80::2');
      expect(() => parseTrustProxy(['fe80::1%eth0'], 'http.trustProxy')).to.throw(InvalidOption, 'http.trustProxy');
      expect(() => parseTrustProxy('fe80::%eth0/64', 'http.trustProxy')).to.throw(InvalidOption, 'http.trustProxy');
    });

    it('drops the zone id Node appends to a link-local socket address: the peer is a client and matches linklocal', () => {
      expect(trustedClientAddress('fe80::1%eth0', SPOOF, hops(0))).to.eq('fe80::1');
      expect(trustedClientAddress('fe80::1%12', undefined, hops(0)), 'a Windows interface index').to.eq('fe80::1');
      expect(trustedClientAddress('fe80::1%eth0', SPOOF, parseTrustProxy('linklocal', 'k'))).to.eq(SPOOF);
      expect(isTrustedPeer(parseTrustProxy('linklocal', 'k'), 'fe80::1%eth0')).to.eq(true);
      expect(isTrustedPeer(parseTrustProxy(['fe80::1'], 'k'), 'fe80::1%eth0')).to.eq(true);
      expect(isTrustedPeer(hops(1), 'fe80::1%eth0')).to.eq(true);
      expect(trustedClientAddress('%eth0', SPOOF, hops(1)), 'nothing before the zone id').to.eq(undefined);
      expect(trustedClientAddress('not-an-ip%eth0', SPOOF, hops(1))).to.eq(undefined);
    });

    it('normalises IPv4-mapped IPv6 for matching and output', () => {
      expect(trustedClientAddress(`::ffff:${SOCKET}`, SPOOF, hops(0))).to.eq(SOCKET);
      expect(trustedClientAddress(`::ffff:${SOCKET}`, `::ffff:${SPOOF}`, parseTrustProxy(['203.0.113.0/24'], 'k'))).to.eq(SPOOF);
      expect(trustedClientAddress(SOCKET, SPOOF, parseTrustProxy([`::ffff:${SOCKET}`], 'k'))).to.eq(SPOOF);
    });

    it('joins several X-Forwarded-For headers with a comma', () => {
      expect(trustedClientAddress(SOCKET, [`${SPOOF}, 192.0.2.1`, '192.0.2.2'], hops(2))).to.eq('192.0.2.1');
    });
  });

  describe('isTrustedPeer and requestOrigin', () => {
    const origin = (trust: unknown, headers: Record<string, string>, socket = SOCKET, encrypted = false) =>
      requestOrigin({ headers: { host: 'app.example.test', ...headers }, socket: { remoteAddress: socket, encrypted } } as any, parseTrustProxy(trust, 'k'));

    it('a hop count trusts the peer, a list trusts a listed peer, none trusts nobody', () => {
      expect(isTrustedPeer(parseTrustProxy(0, 'k'), SOCKET)).to.eq(false);
      expect(isTrustedPeer(parseTrustProxy(1, 'k'), SOCKET)).to.eq(true);
      expect(isTrustedPeer(parseTrustProxy(['203.0.113.0/24'], 'k'), `::ffff:${SOCKET}`)).to.eq(true);
      expect(isTrustedPeer(parseTrustProxy(['10.0.0.0/8'], 'k'), SOCKET)).to.eq(false);
    });

    it('a peer without an address (a Unix socket or pipe) is trusted by a hop count only', () => {
      expect(isTrustedPeer(parseTrustProxy(1, 'k'), undefined)).to.eq(true);
      expect(isTrustedPeer(parseTrustProxy(1, 'k'), 'not-an-ip')).to.eq(false);
      expect(isTrustedPeer(parseTrustProxy(0, 'k'), undefined)).to.eq(false);
      expect(isTrustedPeer(parseTrustProxy(['loopback'], 'k'), undefined)).to.eq(false);
    });

    it('takes X-Forwarded-Proto and -Host (first value) only from a trusted peer', () => {
      const fwd = { 'x-forwarded-proto': 'HTTPS, http', 'x-forwarded-host': 'Public.Example.Test, inner' };
      expect(origin(1, fwd)).to.eq('https://public.example.test');
      expect(origin(null, fwd)).to.eq('http://app.example.test');
      expect(origin(['10.0.0.0/8'], fwd)).to.eq('http://app.example.test');
      expect(origin(null, {}, SOCKET, true)).to.eq('https://app.example.test');
      expect(origin(1, { 'x-forwarded-proto': 'gopher' })).to.eq('http://app.example.test');
    });
  });

  describe('RealIp middleware', () => {
    it('SR-03 RealIp ignores a client-set X-Forwarded-For', async () => {
      const req = fakeReq(SPOOF);
      run(await realIp(undefined), req);
      expect(req.storage.realIp).to.eq(SOCKET);
    });

    it('honours http.trustProxy', async () => {
      const req = fakeReq(`${SPOOF}, 192.0.2.1`);
      run(await realIp(1), req);
      expect(req.storage.realIp).to.eq('192.0.2.1');
    });

    it('honours every form of http.trustProxy the schema accepts, true as one hop', async () => {
      const cases: [unknown, string][] = [
        [null, SOCKET],
        [0, SOCKET],
        [false, SOCKET],
        [true, '192.0.2.1'],
        [2, SPOOF],
        [`${SOCKET}, 192.0.2.1`, SPOOF],
        [['203.0.113.0/24'], '192.0.2.1'],
      ];
      for (const [trustProxy, client] of cases) {
        const req = fakeReq(`${SPOOF}, 192.0.2.1`);
        run(await realIp(trustProxy), req);
        expect(req.storage.realIp, JSON.stringify(trustProxy)).to.eq(client);
      }
    });

    it('a link-local socket peer is the client address, without its zone id', async () => {
      const req = fakeReq(SPOOF, 'fe80::1%eth0');
      run(await realIp(undefined), req);
      expect(req.storage.realIp).to.eq('fe80::1');
    });

    it('a bad http.trustProxy fails when the middleware is resolved', async () => {
      const mw = await realIp('nope');
      const failure = await mw.resolve().then(
        () => undefined,
        (err: unknown) => err,
      );
      expect(failure).to.be.instanceOf(InvalidOption);
      expect((failure as Error).message).to.contain('http.trustProxy');
    });

    it('stores the trust it used for requestProxyTrust; without RealIp no proxy is trusted', async () => {
      const req = fakeReq(`${SPOOF}, 192.0.2.1`);
      run(await realIp(['203.0.113.0/24']), req);
      expect(isTrustedPeer(requestProxyTrust(req), SOCKET)).to.eq(true);
      expect(requestProxyTrust({ storage: {} })).to.deep.eq({ hops: 0 });
      expect(requestProxyTrust({})).to.deep.eq({ hops: 0 });
    });

    it('a subclass overrides the trust it resolves, for both realIp and proxyTrust', async () => {
      class OverridingRealIp extends RealIp {
        protected proxyTrust() {
          return parseTrustProxyOverride(2, 'app.trustProxy', this.TrustProxy);
        }
      }
      const { container: child } = await createTestApp({ scope: 'child', bootstrap: false, schemas: [HTTP_CONFIGURATION_SCHEMA], config: { http: { trustProxy: null } } });
      const req = fakeReq(`${SPOOF}, 192.0.2.1`);
      run(bindConfigurationContainer(new OverridingRealIp(), child), req);
      expect(req.storage.realIp).to.eq(SPOOF);
      expect(req.storage.proxyTrust).to.deep.eq({ hops: 2 });
    });

    it('clientAddress(req) is the address onBefore writes to realIp', async () => {
      const mw = await realIp(['203.0.113.0/24']);
      const req = fakeReq(`${SPOOF}, 192.0.2.1`);
      run(mw, req);
      expect(req.storage.realIp).to.eq('192.0.2.1');
      expect(mw.clientAddress(req)).to.eq(req.storage.realIp);
    });

    it('a subclass overriding clientAddress() decides realIp', async () => {
      class CdnRealIp extends RealIp {
        override clientAddress(r: ClientAddressSource) {
          return r.headers['cf-connecting-ip'] as string | undefined;
        }
      }
      const { container: child } = await createTestApp({ scope: 'child', bootstrap: false, schemas: [HTTP_CONFIGURATION_SCHEMA], config: { http: { trustProxy: null } } });
      const req = fakeReq(SPOOF, SOCKET, { headers: { 'x-forwarded-for': SPOOF, 'cf-connecting-ip': '192.0.2.77' } });
      run(bindConfigurationContainer(new CdnRealIp(), child), req);
      expect(req.storage.realIp).to.eq('192.0.2.77');
    });

    it('effectiveTrust() is the trust onBefore stores', async () => {
      const mw = await realIp(2);
      const req = fakeReq();
      run(mw, req);
      expect(mw.effectiveTrust()).to.deep.eq(req.storage.proxyTrust).and.deep.eq({ hops: 2 });
    });
  });

  describe('parseTrustProxyOverride', () => {
    it('takes the override when it is set, else http.trustProxy', () => {
      expect(parseTrustProxyOverride(0, 'app.trustProxy', 3)).to.deep.eq({ hops: 0 });
      expect(parseTrustProxyOverride(false, 'app.trustProxy', 3)).to.deep.eq({ hops: 0 });
      expect(parseTrustProxyOverride(null, 'app.trustProxy', 3)).to.deep.eq({ hops: 3 });
      expect(parseTrustProxyOverride(undefined, 'app.trustProxy', true)).to.deep.eq({ hops: 1 });
      expect(isTrustedPeer(parseTrustProxyOverride(['10.0.0.0/8'], 'app.trustProxy', 1), SOCKET)).to.eq(false);
    });

    it('names the key whose value is bad', () => {
      expect(() => parseTrustProxyOverride('nope', 'app.trustProxy', 1)).to.throw(InvalidOption, 'app.trustProxy');
      expect(() => parseTrustProxyOverride(undefined, 'app.trustProxy', 'nope')).to.throw(InvalidOption, 'http.trustProxy');
    });
  });

  describe('ThrottleMiddleware key', () => {
    async function throttle(limit: number, path = '/auth') {
      const { container: child } = await createTestApp({ scope: 'child', bootstrap: false, schemas: [HTTP_CONFIGURATION_SCHEMA], config: { http: { throttle: { enabled: true, rules: [{ path, methods: ['POST'], limit, windowSeconds: 60 }] } } } });
      const mw = bindConfigurationContainer(new ThrottleMiddleware(), child);
      Object.defineProperty(mw, 'Store', { value: new MemoryThrottleStore() });
      Object.defineProperty(mw, 'Log', { value: { warn: sinon.stub() } });
      return mw;
    }

    /** The status the throttle answers `req` with; 200 when it lets the request through. */
    async function hit(mw: ThrottleMiddleware, req: { storage: unknown }): Promise<number> {
      const answer = await mw.onBefore({ req: req as never, res: { set: () => undefined } as never, storage: req.storage as never });
      return answer ? answer.statusCode : 200;
    }

    it('SR-03 the throttle ignores a spoofed X-Forwarded-For', async () => {
      const ip = await realIp(null);
      const limited = await throttle(3);
      const statuses: number[] = [];
      for (let i = 0; i < 5; i++) {
        const req = fakeReq(`198.51.100.${i + 1}`, SOCKET, { path: '/auth/login', method: 'POST', ip: `198.51.100.${i + 1}` });
        run(ip, req);
        statuses.push(await hit(limited, req));
      }
      expect(statuses).to.deep.eq([200, 200, 200, 429, 429]);
    });

    it('without realIp keys on the socket address, never on req.ip', async () => {
      const limited = await throttle(1);
      const a = { path: '/auth', method: 'POST', ip: '198.51.100.1', socket: { remoteAddress: SOCKET }, storage: {} };
      const b = { path: '/auth', method: 'POST', ip: '198.51.100.2', socket: { remoteAddress: SOCKET }, storage: {} };
      expect(await hit(limited, a)).to.eq(200);
      expect(await hit(limited, b)).to.eq(429);
    });

    it('matches a rule path on a segment boundary', async () => {
      const limited = await throttle(1);
      const at = (path: string) => ({ path, method: 'POST', socket: { remoteAddress: SOCKET }, storage: { realIp: SOCKET } });
      expect(await hit(limited, at('/authority'))).to.eq(200);
      expect(await hit(limited, at('/authority'))).to.eq(200);
      expect(await hit(limited, at('/auth/login'))).to.eq(200);
      expect(await hit(limited, at('/auth'))).to.eq(429);
    });

    it('matches a rule path whatever the case of the request path, as express routes do', async () => {
      const limited = await throttle(1);
      const at = (path: string) => ({ path, method: 'POST', socket: { remoteAddress: SOCKET }, storage: { realIp: SOCKET } });
      expect(await hit(limited, at('/auth/login'))).to.eq(200);
      expect(await hit(limited, at('/AUTH/login'))).to.eq(429);
      expect(await hit(limited, at('/Auth'))).to.eq(429);
    });

    it('matches a rule path written with a trailing slash against the bare path', async () => {
      const limited = await throttle(1, '/auth/');
      const at = (path: string) => ({ path, method: 'POST', socket: { remoteAddress: SOCKET }, storage: { realIp: SOCKET } });
      expect(await hit(limited, at('/auth'))).to.eq(200);
      expect(await hit(limited, at('/auth/login'))).to.eq(429);
    });
  });
});
