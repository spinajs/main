# Add a login method of your own

Write an `AuthenticationStrategy` for a login the shipped strategies do not cover, list it in `authn.strategies`, and `AuthnService` runs it with the throttle, the MFA policy, sessions and audit already in place. The example lets warehouse staff sign in at a kiosk with a badge number and a PIN.

## When to use

- A new credential kind: a badge and PIN, a one-time code from another system, a corporate directory bind.
- A login that must reuse the session, MFA and audit rules of the password login instead of a parallel code path.

## What you need

- Packages: `@spinajs/authn`, `@spinajs/di`, plus what the core needs at boot: an `IdentityStore` and a `PrincipalFactory` (`@spinajs/users`) and a `SessionIssuer` (`@spinajs/authn-session`).
- A store that checks the secret, here an abstract `BadgeDirectory` you implement over your badge table.

## Steps

1. Pick a credential kind (`badge`) and a strategy name (`badge`). `Credentials` accepts any `{ kind, ...fields }` object, so a new kind needs no type declaration.
2. Extend `AuthenticationStrategy` and register it with `@Injectable(AuthenticationStrategy)`. Set `interactive: true`: a PIN is short and guessable, so every attempt must be counted before it is verified, and only an interactive strategy may start a session.
3. Return throttle keys from the badge number, never from the PIN.
4. In `verify`, answer `unsupported_credentials` for a shape you do not read, `invalid_credentials` for a wrong PIN or unknown badge, and `{ ok: true, identity, method }` for a match. Do the same work for an unknown badge as for a known one.
5. List the strategy in the app config, and call `authenticate` with the new kind.

```ts sample
import { Autoinject, DI, Injectable } from '@spinajs/di';
import { AuthenticationStrategy, AuthnService } from '@spinajs/authn';
import type { AuthnContext, Credentials, IdentityRef, Principal, StrategyOutcome, ThrottleKey } from '@spinajs/authn';

export abstract class BadgeDirectory {
  /** The badge holder when the PIN matches. Hashes the PIN for an unknown badge too, so both answers take the same time. */
  abstract check(badgeId: string, pin: string): Promise<IdentityRef | null>;
}

function badgeOf(c: Credentials): { badgeId: string; pin: string } | null {
  return c.kind === 'badge' && typeof c.badgeId === 'string' && typeof c.pin === 'string' ? { badgeId: c.badgeId, pin: c.pin } : null;
}

@Injectable(AuthenticationStrategy)
export class BadgeStrategy extends AuthenticationStrategy {
  readonly name = 'badge';
  readonly kinds = ['badge'];
  readonly interactive = true;

  @Autoinject(BadgeDirectory)
  protected Badges: BadgeDirectory;

  throttleKeys(c: Credentials, _ctx: AuthnContext): readonly ThrottleKey[] {
    const badge = badgeOf(c);
    return badge ? [{ kind: 'account', value: `badge:${badge.badgeId}` }] : [];
  }

  async verify(c: Credentials, _ctx: AuthnContext): Promise<StrategyOutcome> {
    const badge = badgeOf(c);
    if (!badge) return { ok: false, reason: 'unsupported_credentials' };
    const holder = await this.Badges.check(badge.badgeId, badge.pin);
    return holder ? { ok: true, identity: holder, method: 'badge' } : { ok: false, reason: 'invalid_credentials' };
  }
}

export async function kioskSignIn(badgeId: string, pin: string, kioskIp: string): Promise<Principal | null> {
  const authn = await DI.resolve(AuthnService);
  const result = await authn.authenticate({ kind: 'badge', badgeId, pin }, { ip: kioskIp, now: new Date(), purpose: 'login' });
  return result.status === 'success' ? authn.principalOf(result) : null;
}
```

```ts
export default {
  authn: {
    strategies: [
      { name: 'local', service: 'LocalPasswordStrategy' },
      { name: 'badge', service: 'BadgeStrategy' },
    ],
  },
};
```

## How it works

- At boot `StrategyRegistry` finds each `service` of `authn.strategies` by class name among the registered strategies, and fails the boot on an unknown name, a `name` that differs from the strategy's own, or a class that is not a strategy. A registered but unlisted strategy never runs.
- On `authenticate`, the candidates are the listed strategies whose `kinds` include `credentials.kind`, in list order. Only an `unsupported_credentials` answer passes the credentials to the next one.
- The service turns the `account` key into `login:badge:<id>`, adds `account-ip` and `ip` keys, and counts the attempt before `verify` runs. A success resets the badge's keys.
- `method: 'badge'` becomes `principal.authn.method`. `DefaultMfaPolicy` asks for a second factor only for methods in `authn.mfa.policy.methods` (default `['password']`), so badge logins get an `aal1` session.

See [Strategies](../03-strategies.md) for the full contract and the boot checks.

## Variations

- **Ask for a second factor after a badge login too.** Set `authn.mfa.policy.methods` to `['password', 'badge']`. The list replaces the default, so keep `password` in it.
- **Share a kind with another strategy.** Implement `accepts(credentials)` (`CredentialSelector`) so the strategy is asked only for values it owns, as `token` and `jwt` do for `bearer`. [Strategies](../03-strategies.md#optional-members) has a corporate-directory example that takes only logins of one email domain.
- **A login that ends in an external account.** Answer `{ ok: true, external: { provider, subject, email, emailVerified }, method }` instead of `identity`. The core maps the subject to an identity through the `IdentityLinkStore` (`@spinajs/authn-orm`), by verified email or JIT provisioning when you turn them on. See [Account linking](../10-account-linking.md#linking-at-login).
- **A per-request credential**, such as a signed partner header. Set `interactive: false`, derive the keys from a stable credential id, and accept only credentials nobody can guess (128 bits or more, or a signature): failures of a parallel burst are verified in full before the backoff applies. Over HTTP the credential also needs a `CredentialExtractor` and a principal resolver in `@spinajs/authn-http`; see [Credential extractors](../../authn-http/02-credential-extractors.md) and [Principal resolvers](../../authn-http/03-principal-resolvers.md).
- **Over HTTP.** `POST /auth/login` of `@spinajs/authn-http` takes only `{ login, password }`. Serve a new interactive kind from your own route that calls `authenticate`, and give the client `result.session` as the login route does.

## Pitfalls

- **Answering `invalid_credentials` for a foreign shape.** It stops the loop and hides every strategy listed after yours. Answer `unsupported_credentials`, or implement `accepts`.
- **A fast answer for an unknown badge.** The response time then tells which badges exist. Hash or look up as much for an unknown account as for a known one.
- **Issuing a session or publishing events in the strategy.** `verify` only verifies. A strategy that issues its own session bypasses the throttle reset and the MFA policy.
- **A `service` or `agent` identity from an interactive strategy.** Only users get sessions; the login is refused.
- **Forgetting the contract tests.** `runStrategyConformance` of `@spinajs/authn-testing` checks the shape, the outcomes, stable keys without secrets and the timing of unknown accounts. See [Conformance suites](../../authn-testing/03-conformance-suites.md#strategy-conformance).

## See also

- [Strategies](../03-strategies.md)
- [Throttling](../05-throttling.md#keys-the-service-builds)
- [Sign a user in from code](01-sign-in-from-code.md)
- [Add login rules with action hooks](05-add-login-rules.md)
