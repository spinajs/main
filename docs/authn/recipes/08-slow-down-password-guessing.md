# Slow down password guessing on several instances

`AuthnThrottle` delays guessing per account, per client address and per account from one address. It never locks an account. The default `MemoryAuthnThrottle` counts in one process; behind a load balancer, switch to `DbAuthnThrottle` so every instance shares one count, then tune the backoff.

## When to use

- The app runs on more than one instance or restarts often.
- The defaults (5 free attempts per account, then a wait that doubles up to 60 s) do not fit your users.
- Many users share one address (an office NAT) or clients come over IPv6.

## What you need

- Packages: `@spinajs/authn`, and [`@spinajs/authn-orm`](../../authn-orm/01-throttle.md) for `DbAuthnThrottle` and its table.
- `authn.audit.hashKey.secret`: at least 32 characters, from a secret reference. `DbAuthnThrottle` keys its rows with it and refuses a random key outside development and test.
- The client address from a trusted proxy: `http.trustProxy` or `authn.http.trustProxy`, not both. See [Client IP and trust proxy](../../http/17-client-ip-and-trust-proxy.md).

## Steps

1. Import `@spinajs/authn-orm`. With `authn.throttle.service` unset, the core takes the only throttle registered besides `MemoryAuthnThrottle`, so the import alone selects `DbAuthnThrottle`. Name it anyway, so a second throttle package cannot make the choice ambiguous.
2. Set the hash key and, when needed, the backoff of each flow.

```ts
export default {
  authn: {
    throttle: {
      service: 'DbAuthnThrottle',
      login: {
        account: { free: 5, baseDelayMs: 1000, maxDelayMs: 60000 },
        // An office NAT puts many users on one address: more free attempts per IP.
        ip: { free: 50, baseDelayMs: 1000, maxDelayMs: 300000 },
      },
    },
    audit: { hashKey: { secret: '<32+ characters, from a secret reference>' } },
  },
};
```

3. Check what a setting means before you deploy it. After counted attempt `n` a key waits `0` while `n < free`, then `min(baseDelayMs × 2^(n − free), maxDelayMs)`; `backoffDelayMs` computes it.

```ts sample
import { backoffDelayMs } from '@spinajs/authn';
import type { BackoffParams } from '@spinajs/authn';

export function backoffSchedule(params: BackoffParams, attempts: number): string[] {
  const lines: string[] = [];
  for (let n = 1; n <= attempts; n++) lines.push(`after attempt ${n}: wait ${backoffDelayMs(params, n) / 1000} s`);
  return lines;
}

console.log(backoffSchedule({ free: 5, baseDelayMs: 1000, maxDelayMs: 60000 }, 12).join('\n'));
// after attempt 1 to 4: wait 0 s, then 1, 2, 4, 8, 16, 32, 60, 60 s
```

4. Answer a `throttled` failure with `Retry-After: retryAfterSeconds` and the same body as any other failure. `@spinajs/authn-http` does this for its routes; see [Sign a user in from code](01-sign-in-from-code.md) for your own.

## How it works

- For a login the service builds the keys from the candidate strategies: `login:<name>` per account, `<account>|<ip>` per account and address, and `ip`. It counts the attempt **before** the password is checked, with one atomic claim per key, so of N parallel guesses on a fresh key exactly `free` are verified.
- A refused attempt is counted nowhere and answers the same for known and unknown logins.
- A success deletes the account rows and lowers the `ip` row by the attempts this account spent from that address, never more. The owner of an attacked account waits at most `maxDelayMs`.
- `mfa` and `reauth` count per identity, `reset` and `register` per address and account; only time clears those last two.

See [Throttling](../05-throttling.md) for every key, flow and default.

## Variations

- **Group IPv6 clients.** Set the prefix once in `http.throttle.ipv6Prefix`; authn falls back to it (default 64), so `@RateLimit` and the login throttle count the same networks. `authn.throttle.ipv6Prefix` overrides it for authn alone, and the boot warns when the two differ.
- **A throttle over another store,** such as Redis: extend `StoreAuthnThrottle`, supply `params`, `store()` and `keyId()`, register it with `@Injectable(AuthnThrottle)` and name it in `authn.throttle.service`. See [StoreAuthnThrottle: custom implementation](../05-throttling.md#storeauthnthrottle-custom-implementation).
- **One key for all logins.** `authn.throttle.global` caps the total login rate. It is off by default: one attacker could then slow every login.
- **Check the setup.** `authn:check-config` of `@spinajs/authn-http` reports a throttle that cannot be selected or refuses its configuration, and a missing trusted-proxy setting. See [Configuration and boot checks](../13-configuration-and-boot-checks.md#checkauthnconfig-findings).

## Pitfalls

- **`MemoryAuthnThrottle` behind a load balancer.** Each instance counts apart, so an attacker gets `free` attempts per instance, and a restart forgets every row. The boot never falls back to memory when a named throttle is missing; it fails.
- **No trusted proxy.** Every client then has the proxy's address and shares one `ip` key: one attacker slows everyone behind it.
- **A typo under `authn.throttle`.** Unknown keys fail the boot instead of being dropped.
- **Registering a throttle as a factory.** A factory is called again for each service that injects the throttle, and each would count apart. Register a class.

## See also

- [Throttling](../05-throttling.md)
- [Database throttle](../../authn-orm/01-throttle.md)
- [`@spinajs/util` throttle](../../util/10-throttle.md)
