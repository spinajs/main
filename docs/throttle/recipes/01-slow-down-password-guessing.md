# Slow down password guessing per account and IP

An attacker tries many passwords for one account, or one password for many accounts from one address. Count failed attempts per account, per IP and per account-and-IP pair, and make each key wait longer after every failure past a free allowance. A real user who logs in successfully clears their own counters without clearing the attacker's.

## When to use

- Login, MFA code, password reset or sign-up endpoints that a script can call in a loop.
- You need the decision in your own code (a `Retry-After` value), not only a fixed request rate per route.

## What you need

- Packages: `@spinajs/throttle`, and `@spinajs/util` for `throttleIp`.

## Steps

1. Pick the key kinds: `account` and `ip` gate an attempt; `account-ip` is only counted, so a success can tell how many of the IP's failures belong to this account.
2. Name each flow so that no other service of the application uses the name, since they all share the store, and describe it: the backoff of every gate, the counted kinds, and what a success lowers and clears.
3. Inject the store of the application and build one `Throttle` in `resolve()`.
4. Call `attempt` **before** you check the password, `succeed` after the whole login succeeded. Use one clock read for both.

```ts sample
import { AutoinjectNamedService } from '@spinajs/configuration';
import { AsyncService, Injectable, Singleton } from '@spinajs/di';
import { THROTTLE_STORE, Throttle, ThrottleStore } from '@spinajs/throttle';
import type { ThrottleKey } from '@spinajs/throttle';
import { DEFAULT_IPV6_PREFIX, throttleIp } from '@spinajs/util';
import type { BackoffParams } from '@spinajs/util';

const ACCOUNT: BackoffParams = { free: 5, baseDelayMs: 1_000, maxDelayMs: 60_000 };
const IP: BackoffParams = { free: 20, baseDelayMs: 1_000, maxDelayMs: 300_000 };

type Reply = { status: number; headers?: Record<string, string> };

@Singleton()
@Injectable()
export class PasswordLogin extends AsyncService {
  @AutoinjectNamedService('throttle.service', ThrottleStore, THROTTLE_STORE)
  protected Store: ThrottleStore;

  private throttle: Throttle;

  public override async resolve(): Promise<void> {
    this.throttle = new Throttle({
      name: 'PasswordLogin',
      flows: {
        'customer-login': {
          gates: { account: ACCOUNT, ip: IP },
          counted: ['account-ip'],
          onSuccess: { lower: [{ kind: 'ip', by: 'account-ip' }], clear: ['account', 'account-ip'] },
        },
        'customer-reset': { gates: { account: { free: 1, baseDelayMs: 60_000, maxDelayMs: 3_600_000 }, ip: IP } },
      },
      store: this.Store,
    });
    await super.resolve();
  }

  /** Six wrong passwords in a row answer 401 five times, then 429 with `Retry-After: 1`, from any address of the /64. */
  public async login(user: string, password: string, remoteAddress: string): Promise<Reply> {
    const now = Date.now();
    const keys = this.keysFor(user, remoteAddress);

    const verdict = await this.throttle.attempt(keys, 'customer-login', now);
    if (!verdict.allowed) {
      return { status: 429, headers: { 'Retry-After': String(verdict.retryAfterSeconds) } };
    }

    if (password !== 'correct horse battery staple') {
      return { status: 401 };
    }

    await this.throttle.succeed(keys, 'customer-login', now);
    return { status: 200 };
  }

  private keysFor(login: string, remoteAddress: string): ThrottleKey[] {
    const account = login.trim().toLowerCase();
    const ip = throttleIp(remoteAddress, DEFAULT_IPV6_PREFIX);
    return [
      { kind: 'account', value: account },
      { kind: 'ip', value: ip },
      { kind: 'account-ip', value: `${ip} ${account}` },
    ];
  }
}
```

## How it works

```mermaid
sequenceDiagram
  participant Handler as Login handler
  participant Throttle
  participant Store as MemoryThrottleStore
  Handler->>Throttle: attempt(keys, 'customer-login', now)
  Throttle->>Store: gates account and ip, counted account-ip
  Store-->>Handler: allowed, or retryAfterSeconds
  Handler->>Handler: verify the password
  Handler->>Throttle: succeed(keys, 'customer-login', now)
  Throttle->>Store: lower ip by account-ip, clear account and account-ip
```

- Every counted attempt on a gate after the free allowance starts a delay: with `free: 5`, attempts 1 to 4 pass, attempt 5 starts a 1 s wait, attempt 6 a 2 s wait, up to `maxDelayMs`. An attempt during a running delay is refused and counts nothing; the verdict carries the longest remaining wait in whole seconds.
- Nothing is ever locked: a key only waits longer, so an attacker cannot lock a real user out for good.
- On success, the `ip` row is lowered by what this account's `account-ip` row counted, then the `account` and `account-ip` rows are deleted. Another account's failures from the same IP stay counted.
- `throttleIp` masks an IPv6 address to its /64 network, since one client usually owns the whole range. IPv4 addresses pass unchanged.
- The store keeps a hash of every key, never the login or the address itself.
- `MemoryThrottleStore` keeps one table per flow, at most `throttle.maxRows` rows each. A row expires after `throttle.resetAfterSeconds` without an attempt, once its delay ended. A full table evicts rows that delay nobody; when nothing can go, it refuses and logs a warning.

See [Throttle](../01-throttle.md) for the rules and options, and [Keyed backoff](../02-keyed-backoff.md#expiry-and-capacity) for expiry and capacity.

## Variations

- **Show the wait without counting.** `throttle.peek(keys, 'customer-login', now)` gives the same refusal and counts nothing, for a login page that shows "try again in 30 seconds".
- **One key kind, no flows.** Use `KeyedBackoff` directly for a single counter such as failed API-key lookups per client:

  ```ts sample
  import { KeyedBackoff } from '@spinajs/throttle';

  const lookups = new KeyedBackoff({ maxRows: 10_000, resetAfterMs: 3_600_000 });
  const backoff = { free: 3, baseDelayMs: 2_000, maxDelayMs: 120_000 };

  for (let i = 0; i < 4; i++) {
    console.log(lookups.attempt([{ key: 'client-42', backoff }], [], Date.now()));
  }
  // { allowed: true } three times, then { allowed: false, retryAfterSeconds: 2 }
  lookups.delete('client-42');
  ```

- **Several instances.** `MemoryThrottleStore` limits each process on its own. Register a store that they share; this service needs no change. See [Throttle stores](../03-throttle-stores.md#write-a-shared-store).
- **Ready-made login throttling.** `@spinajs/authn` builds its login, MFA and reset throttles on `Throttle`; see [authn throttling](../../authn/05-throttling.md).

## Pitfalls

- **Clearing the `ip` row on success** lets an attacker reset the IP counter with one account they own. Lower it by `account-ip`, as above.
- **Calling `attempt` after the password check** makes every refused attempt still cost a password hash, which is the work the throttle should spare you.
- **A client-set header as the IP.** `throttleIp` only masks. Pass the address your proxy setup trusts, not `X-Forwarded-For` as sent.
- **Two clock reads** for `attempt` and `succeed` can disagree. Read `Date.now()` once per request.

## See also

- [Throttle](../01-throttle.md)
- [Keyed backoff](../02-keyed-backoff.md)
- [Throttle stores](../03-throttle-stores.md)
