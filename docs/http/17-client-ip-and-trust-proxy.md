# Client IP and trusted proxies

`RealIp` writes the client address into `req.storage.realIp` on every request. Behind a load balancer or reverse proxy it reads `X-Forwarded-For`, but only through the proxies you trust in `http.trustProxy`; with no trust configured it uses the socket address. It is the one source of the client address: `@Ip()`, the access log, `http.throttle`, `@RateLimit` and `@spinajs/authn-http` (its `ClientIp`, `@IpThrottle`, the authn services and the audit log) all read this value. With `@spinajs/authn-http` installed, `authn.http.trustProxy` feeds it too (see [One client address with authn](#one-client-address-with-authn)). The same trust rules are exported as functions for other packages.

## How it works

When it resolves, `RealIp` (Order 1, as `AuthnRealIp`, which `@spinajs/authn-http` registers over it) calls its protected `proxyTrust()` once, which parses `http.trustProxy` with `parseTrustProxy(value, 'http.trustProxy')`. A bad value throws `InvalidOption` and stops the boot.

Per request (`onBefore`), RealIp stores that trust (`effectiveTrust()`) in `req.storage.proxyTrust`, so later middlewares and controllers read it with `requestProxyTrust(req)` instead of parsing a setting again. Then it writes `clientAddress(req)` to `req.storage.realIp`, which computes `trustedClientAddress(socketAddress, xForwardedFor, trust)`:

1. Starts from the socket address (IPv4-mapped IPv6 such as `::ffff:10.0.0.5` becomes `10.0.0.5`). Node appends a zone id to a link-local peer (`fe80::1%eth0`); it is dropped, so the peer is `fe80::1` and matches `linklocal`. A Unix socket or named pipe (`http.port` set to a path) has no address: a hop count counts it as the first proxy; with an address list or no trust the client address is `undefined`.
2. Walks the `X-Forwarded-For` entries from right to left. It steps to the next entry only while the current address is trusted:
   - hop count `n`: for the first `n` steps;
   - address list: while the current address is in the list.
3. Stops at the first entry that is not an IP address. An IPv6 address with a zone id (`fe80::1%eth0`) counts as none, though `isIP` accepts it.
4. The result is always an IP address without a zone id.

`requestOrigin(req, trust)` returns the app's origin as the client sees it: `X-Forwarded-Proto` and `X-Forwarded-Host` (first value) count only when the socket peer is trusted. The peer of a Unix socket or named pipe is trusted by a hop count only.

Express's own `trust proxy` setting and `req.ip` are not used.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `http.trustProxy` | `number \| string \| string[] \| boolean \| null` | `null` | hop count ≥ 0; addresses and CIDRs (`10.0.0.0/8`, `::1`, no zone id) and the names `loopback`, `linklocal`, `uniquelocal`, as an array or a comma-separated string; `true` = one hop; `false`, `0`, `null` = none | Which proxies' `X-Forwarded-For` counts. |

| Name | Ranges |
| --- | --- |
| `loopback` | `127.0.0.0/8`, `::1/128` |
| `linklocal` | `169.254.0.0/16`, `fe80::/10` |
| `uniquelocal` | `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `fc00::/7` |

```ts
export default {
  http: {
    // Two layers: the cloud load balancer and the ingress controller, both in private ranges.
    trustProxy: ['uniquelocal'],
  },
};
```

`true` means one hop, never "trust everything". The schema refuses a string that is only a number (`"1"`): write the number.

### One client address with authn

`@spinajs/authn-http` registers `AuthnRealIp` over `RealIp` (`DI.register(AuthnRealIp).as(RealIp)`), so the server mounts it in `RealIp`'s place, not next to it. `@spinajs/http` itself reads no authn key. Effects:

1. The trust is `authn.http.trustProxy` when it is set (not `null`), else `http.trustProxy`. `realIp`, `req.storage.proxyTrust` and every limiter follow it.
2. authn's `ClientIp` (Order 2, after any `RealIp`) copies `realIp` into `req.storage.ClientIp`; it parses no trust of its own.
3. One IPv6 prefix: authn's ip keys use `authn.throttle.ipv6Prefix` when it is set, else `http.throttle.ipv6Prefix` (both default 64), the prefix `http.throttle` and `@RateLimit` count.
4. The authn boot logs a warning (once per process, on the `authn-boot` logger, and in `authn:check-config`) when:
   - `authn.http.trustProxy` and `http.trustProxy` are both set and differ; `authn.http.trustProxy` wins;
   - `authn.throttle.ipv6Prefix` is set and differs from `http.throttle.ipv6Prefix` (or its default 64).
5. A `RealIp` registered over `AuthnRealIp` that does not extend it ignores `authn.http.trustProxy`. `ClientIp` then fails the boot with `InvalidOption` when `authn.http.trustProxy` is set, and otherwise logs a warning on the `authn-http` logger; `authn:check-config` reports the same.

Set only `http.trustProxy` and `http.throttle.ipv6Prefix`; authn falls back to both.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `RealIp` | `ServerMiddleware` list, Order 1, singleton | `RealIp` | `AuthnRealIp` in `@spinajs/authn-http` (reads `authn.http.trustProxy`, falls back to `http.trustProxy`) | Subclass and `DI.register(Mine).as(RealIp)` before `HttpServer` resolves; with `@spinajs/authn-http` installed, subclass `AuthnRealIp`, or `authn.http.trustProxy` stops counting. Override `proxyTrust()` to take the trust from another setting; it then applies to `realIp` and `req.storage.proxyTrust` alike. Override `clientAddress(req)` to read the address from somewhere else. |
| `RealIp.clientAddress(req)` | public method | `trustedClientAddress()` over `X-Forwarded-For` | | The client address by this RealIp's rule; `onBefore` writes it to `req.storage.realIp`, and `@spinajs/http-socket` calls it for each handshake, so a socket gets the address a request from the same client gets. Takes a `ClientAddressSource` (`headers`, optional `socket.remoteAddress`): a request, or anything shaped like one. Override it to read another header. |
| `RealIp.effectiveTrust()` | public method | | | The trust `proxyTrust()` resolved, parsed once: what `onBefore` stores in `req.storage.proxyTrust`. |
| `parseTrustProxy(value, key)` | exported function | | | Parses a `TrustProxySetting`, the values `http.trustProxy` takes. Returns a `ProxyTrust`: `{ hops }` or `{ list: BlockList }`. Throws `InvalidOption` naming `key`. |
| `parseTrustProxyOverride(override, overrideKey, shared)` | exported function | | | `override` when it is not `null` or `undefined`, else `shared` (`http.trustProxy`). Throws `InvalidOption` naming the key whose value is bad. |
| `requestProxyTrust(req)` | exported function | | | The trust RealIp stored for this request; no proxy (`{ hops: 0 }`) when RealIp did not run. |
| `trustedClientAddress(socket, xff, trust)` | exported function | | | The walk described above. |
| `isTrustedPeer(trust, peer)` | exported function | | | Whether the immediate peer is a trusted proxy. |
| `requestOrigin(req, trust)` | exported function | | | `http(s)://host` as the client sees it. |

### `RealIp`: custom implementation

Some CDNs put the client address in their own header, set only by the CDN edge. Override `clientAddress()` to prefer that header when the request comes through a trusted proxy, and fall back to the standard walk otherwise. `onBefore` still stores the trust, and every reader of `realIp`, socket handshakes of `@spinajs/http-socket` included, gets the CDN address:

```ts sample
import { DI } from '@spinajs/di';
import { RealIp, isTrustedPeer } from '@spinajs/http';
import type { ClientAddressSource } from '@spinajs/http';
import { isIP } from 'node:net';

export class CdnRealIp extends RealIp {
  public override clientAddress(req: ClientAddressSource): string | undefined {
    const cdnHeader = req.headers['cf-connecting-ip'];
    if (isTrustedPeer(this.effectiveTrust(), req.socket?.remoteAddress) && typeof cdnHeader === 'string' && isIP(cdnHeader) !== 0) {
      return cdnHeader;
    }
    return super.clientAddress(req);
  }
}

DI.register(CdnRealIp).as(RealIp);
```

With `@spinajs/authn-http`, extend `AuthnRealIp` instead of `RealIp`.

### `RealIp`: trust from another setting

A package with its own trust key on top of `http.trustProxy` overrides `proxyTrust()`; the client address and `req.storage.proxyTrust` then both follow it. `proxyTrust()` decides which proxies are trusted, `clientAddress()` (above) where the address is read from; a subclass may override both:

```ts sample
import { DI } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { RealIp, parseTrustProxyOverride } from '@spinajs/http';

export class AppRealIp extends RealIp {
  @Config('app.trustProxy')
  protected AppTrustProxy: unknown;

  protected proxyTrust() {
    return parseTrustProxyOverride(this.AppTrustProxy, 'app.trustProxy', this.TrustProxy);
  }
}

DI.register(AppRealIp).as(RealIp);
```

With `@spinajs/authn-http`, extend `AuthnRealIp` instead of `RealIp`.

## Important behaviour

- Without `http.trustProxy` (or `authn.http.trustProxy` with `@spinajs/authn-http`), behind a proxy every request shows the proxy's address: rate limits and logs then treat all clients as one, and one client can use up a route's whole budget.
- Trusting too much lets clients forge their address: with `trustProxy: 2` and only one real proxy, a client-sent `X-Forwarded-For` entry is believed.
- A hop count trusts any peer for that many steps; an address list trusts only listed peers. Prefer a list when proxy addresses are known.
- When the proxy reaches the app over a Unix socket or named pipe, set a hop count (`trustProxy: 1` for one proxy). A list of addresses cannot match a socket path.
- A non-IP entry in `X-Forwarded-For` (eg. `unknown`, or `fe80::1%eth0` with a zone id) stops the walk at the last good address, so a zone id never reaches `realIp` or a throttle key. The zone id of a link-local socket address comes from the kernel, not the client, so it is dropped instead: the peer is a client address and a trusted peer like any other.
- `requestOrigin()` takes only the first `X-Forwarded-Proto` and `X-Forwarded-Host` value, as express does; the trusted proxy must overwrite both headers, not append to them. This is kept on purpose: reading the hop-aligned entry would change what `http.trustProxy` means.

## Best practices

- Set `http.trustProxy` to the address ranges of your proxies, eg. `['uniquelocal']` inside a private network.
- Read the client address with `@Ip()` or `req.storage.realIp`, never `req.ip` or `X-Forwarded-For` directly.
- Reuse `parseTrustProxy` and `trustedClientAddress` in other packages so every component agrees on the client address.

## Patterns and antipatterns

```ts
// Don't: the first X-Forwarded-For entry is whatever the client sent.
const ip = String(req.headers['x-forwarded-for']).split(',')[0];

// Do
const ip = (req as Request).storage.realIp;
```

## Examples

### Resolve the client address in a script or a test

```ts sample
import { parseTrustProxy, requestOrigin, trustedClientAddress } from '@spinajs/http';

const trust = parseTrustProxy(['10.0.0.0/8'], 'http.trustProxy');

// Client 203.0.113.7 → proxy 10.0.0.2 → app; the client also sent a forged entry.
console.log(trustedClientAddress('10.0.0.2', '198.51.100.1, 203.0.113.7', trust)); // 203.0.113.7

console.log(
  requestOrigin({ headers: { host: 'internal:8080', 'x-forwarded-proto': 'https', 'x-forwarded-host': 'shop.example.com' }, socket: { remoteAddress: '10.0.0.2' } }, trust),
); // https://shop.example.com
```

## Related

- [Route arguments](04-route-arguments.md): `@Ip()`.
- [Throttling](18-throttling.md): counts per client address.
- [Request storage and tracing](19-request-storage-and-tracing.md): `req.storage` and the access log.
- [Same-origin guard](22-same-origin-guard.md): compares `Origin` with `requestOrigin()` under the stored trust.
- `@spinajs/authn-http`: `AuthnRealIp`, `ClientIp` and the CSRF origin check built on these functions; see [Request authentication](../authn-http/01-request-authentication.md).
