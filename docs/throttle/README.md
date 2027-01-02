# `@spinajs/throttle`

Counts attempts and requests in one place. Logins and mailed codes get a growing wait per account and address, routes get a fixed window per client, and both keep their counts in the same store: the memory of the process, or a database table that every process shares.

## Install

```sh
npm install @spinajs/throttle
```

`@spinajs/http` and `@spinajs/authn` install it. Add it yourself when you write a store, or throttle something of your own. The table of `@spinajs/throttle/db` also needs `@spinajs/orm` and one of its drivers.

## Features

| Feature | What it does |
| --- | --- |
| [Throttle](01-throttle.md) | Slow down logins and similar flows by account and IP together, and forgive on success |
| [Keyed backoff](02-keyed-backoff.md) | One table of keys that each wait longer, in the memory of one process |
| [Throttle stores](03-throttle-stores.md) | Choose where the counts live: the memory store, `DbThrottleStore` in your SQL database, or a store of your own |
| [Recipes](recipes/README.md) | Slow down password guessing in an endpoint of your own |

## Quick start

A service that slows down sign-ups per address:

```ts sample
import { AutoinjectNamedService } from '@spinajs/configuration';
import { AsyncService, Injectable, Singleton } from '@spinajs/di';
import { THROTTLE_STORE, Throttle, ThrottleStore } from '@spinajs/throttle';
import { DEFAULT_IPV6_PREFIX, throttleIp } from '@spinajs/util';

@Singleton()
@Injectable()
export class SignupGuard extends AsyncService {
  @AutoinjectNamedService('throttle.service', ThrottleStore, THROTTLE_STORE)
  protected Store: ThrottleStore;

  private throttle: Throttle;

  public override async resolve(): Promise<void> {
    this.throttle = new Throttle({
      name: 'SignupGuard',
      flows: { signup: { gates: { ip: { free: 3, baseDelayMs: 5_000, maxDelayMs: 600_000 } } } },
      store: this.Store,
    });
    await super.resolve();
  }

  /** Seconds to wait, or 0 when the sign-up may go on. */
  public async waitFor(address: string): Promise<number> {
    const ip = throttleIp(address, DEFAULT_IPV6_PREFIX);
    const verdict = await this.throttle.attempt([{ kind: 'ip', value: ip }], 'signup', Date.now());
    return verdict.allowed ? 0 : verdict.retryAfterSeconds;
  }
}
```

For a plain number of requests per minute on a route you need no code of this package: use [`@RateLimit`](../http/18-throttling.md#per-route-limits-ratelimit) of `@spinajs/http`.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `throttle.service` | `string` | none | the class name of a registered `ThrottleStore` | The store everything counts in. Unset: see [Which store is used](03-throttle-stores.md#which-store-is-used) |
| `throttle.maxRows` | `integer` | `1000000` | 4 to 16,000,000 | Rows `MemoryThrottleStore` keeps per flow, and windows it keeps in all |
| `throttle.resetAfterSeconds` | `integer` | `86400` | at least 1 | A key with no counted attempt for this long, and no running wait, starts from zero |
| `throttle.secret` | `string \| null` | none | at least 32 characters, from a secret reference | HMAC key of the ids a shared store keeps. `DbThrottleStore` requires it outside development and test |

The boot refuses any other key of the section `throttle`.

## Related packages

- [`@spinajs/http`](../http/18-throttling.md): `@RateLimit` and `http.throttle`, which count in windows.
- [`@spinajs/authn`](../authn/05-throttling.md): the login, MFA, reset and registration flows, which use growing waits.
- [`@spinajs/util`](../util/17-http-and-network-helpers.md): `throttleIp`, which gives one IPv6 client one key, and `backoffDelayMs`, the formula of the wait.
