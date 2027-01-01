# Password service

`LocalPasswordService` is this package's `PasswordService`: the one object behind change, set, check, policy, reset, invite and expiry. This page covers how it finds its collaborators, how to test it without a container, and how to replace or extend it. Each flow has its own page.

## How it works

1. Importing `@spinajs/authn-local` registers `LocalPasswordService` with `@Injectable(PasswordService)`.
2. Callers resolve `PasswordService`: authn-http's password routes, `@spinajs/users`' actions, the CLI and your code.
3. The collaborators are `@Autoinject` properties: the container that resolves the service fills them when it builds it. `SessionIssuer`, `SecretStore`, `PasswordMailer` and `TokenService` are optional and stay `undefined` when that container has no registration.

| Collaborator | Injected as | Used by | When missing |
| --- | --- | --- | --- |
| `IdentityStore` | `Identities` | reset, invite, expiry mail | The bare abstract class is injected; the first call that uses it fails |
| `PasswordCredentialStore` | `Passwords` | change, set, reset, expiry | The same |
| `PasswordHasher` | `Hasher` | change, set, reset | Registered by this package |
| `LocalPasswordPolicy` | `Policy` | change, set, reset, check, policy | Registered by this package |
| `SessionIssuer` | `Sessions`, optional | change, set, reset, expiry | They throw `InvalidOperation` before a password is stored |
| `AuthnThrottle` | `Throttle` | change, reset | The bare abstract class is injected; the first call that uses it fails |
| `SecretStore` | `Secrets`, optional | reset, invite, expiry mail | `redeemReset()` throws `InvalidOperation`; so does `inviteLink()`, and so do `invite()` and the reset mails once a `PasswordMailer` is registered (the deferred part of `requestReset()` logs it) |
| `PasswordMailer` | `Mailer`, optional | reset, invite, expiry mail | No mail, no secret, a warning; `inviteLink()` still answers its link |
| `IdentityAddressVerifier` | `Verifier`, optional | address verification | `redeemVerification()` throws `InvalidOperation`, unless an `IdentityAddressChange` is registered |
| `IdentityAddressChange` | `AddressChange`, optional | email change | `requestAddressChange()` throws `InvalidOperation` |
| `TokenService` | `Tokens`, optional | set, reset, admin expiry | No tokens to revoke; with `@spinajs/authn-token` installed they [throw](#sessions-and-tokens-that-cannot-be-ended) |
| `AuthnAudit` | `Audit` | every audited step | Never missing: a concrete class of `@spinajs/authn`, one per container; with no `AuthnEventListener` it logs a warning and publishes to nobody |
| `Hooks` (`@spinajs/hooks`) | `Hooks` | every [action hook](16-action-hooks.md) of change, set, reset, invite, expiry and address verification | Never missing: `@spinajs/hooks` registers `DefaultHooks`; with no matching `ActionHook` a flow runs alone |

| Method | Page |
| --- | --- |
| `change()`, `set()` | [Change and set](05-change-and-set.md) |
| `check()`, `policy()` | [Password policy](03-password-policy.md) |
| `requestReset()`, `redeemReset()`, `invite()`, `inviteLink()` | [Reset and invite](06-reset-and-invite.md) |
| `expire()` | [Password expiry](08-password-expiry.md) |
| `requestVerification()`, `requestAddressChange()`, `redeemVerification()` | [Address verification](14-address-verification.md) |
| `drain()` | Waits for every deferred reset job scheduled so far, including jobs scheduled while it waits, and for the dispatched mails. For tests, and at the end of a command. |
| `dispose()` | Called by the container at a shutdown. Waits for `drain()`, at most 10 seconds, then logs a warning that mails may be lost. |

### Sessions and tokens that cannot be ended

`set()`, `redeemReset()` and an admin `expire()` end the sessions and, under `authn.local.reset.revokeTokens`, the tokens of the identity. They check that the process can do so before they store a password, and otherwise throw `InvalidOperation` naming the missing import:

- no `SessionIssuer` is registered: import `@spinajs/authn-session`;
- `revokeTokens` is on, `@spinajs/authn-token` is installed (its configuration is loaded) and no `TokenService` is registered: import `@spinajs/authn-token`. An application that does not install it has no tokens and needs nothing.

An aged `expire()` checks only the sessions, as it keeps tokens. A CLI process imports what the modules in [`system.cli.imports`](../cli/01-running-the-cli.md#configuration) import; the entry of the web application is not loaded there. A `set()` with `newIdentity: true` checks nothing, because an account just created has no sessions or tokens.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `authn.local.reset.revokeTokens` | `true \| false` | `true` | `true`, `false` | `set()`, reset and admin expiry revoke every token. |
| `authn.local.reset.ttlSeconds` | `integer` | `3600` | `>= 1` | Reset secret lifetime. |
| `authn.local.reset.url` | `string` | `''` | a URL | The page in reset and invite links. `inviteLink()` throws `InvalidOperation` without it. |
| `authn.local.invite.ttlSeconds` | `integer` | `900` | `>= 1` | Invite secret lifetime. |

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Password service | `PasswordService` (`@spinajs/authn`), singleton, `@Injectable(PasswordService)` on import | `LocalPasswordService` | your `PasswordService` | `DI.register(MyService).as(PasswordService)` after importing `@spinajs/authn-local` and `@spinajs/users`; the last registration wins. Subclass `LocalPasswordService` to keep the flows. The contract is a `Service`: extend it, and release what your service holds in `dispose()`. |

Protected methods meant for a subclass:

| Method | Default |
| --- | --- |
| `mail(id, purpose, ttlSeconds)` | Issues the secret and calls the `PasswordMailer`; answers whether it sent. |
| `mailResetAfterExpiry(id)` | Mails a reset to an eligible identity after an expiry; logs failures. |
| `sendReset(login, ctx)` | The deferred part of `requestReset()`. |
| `verifyAndChange`, `setNow`, `redeemNow`, `inviteNow`, `inviteLinkNow`, `expireNow`, `requestVerificationNow`, `redeemVerificationNow` | The part of each flow that runs inside its [action hooks](16-action-hooks.md), after the flow's own checks. |
| `runHooked(action, input, impl, opts)` | [`runHookedAction`](../authn/14-action-hooks.md#runhookedaction) on the injected `Hooks` (`deps.hooks` for a service built with `deps`): hooks get copies, `impl` the merged input. With no runner (`deps` without `hooks`) it calls `impl` alone. |
| `verifiedHash(id, password)` | The stored hash the password matches, or `null`; one argon2 verify. |
| `storePassword(id, password, expected?)` | Hashes and writes, as a compare-and-set when `expected` is given. |
| `assertRevocable()` | Runs before a password is stored; throws when the sessions or tokens [cannot be ended](#sessions-and-tokens-that-cannot-be-ended). |
| `revokeTokensOf(id, ctx, actor?)` | Revokes tokens unless `revokeTokens` is `false`. |
| `audit(ctx, body)` | Publishes through `auditor().publishIn(ctx, body)`, which stamps `at`, `ip` and `userAgent`. |
| `identities()`, `passwords()`, `hasher()`, `secrets()`, `mailer()`, `tokens()`, `auditor()`, `sessions()`, `throttle()`, `policyComponent()` | Collaborator lookups: the `deps` field, else the injected property. |

### Password service: reacting to a flow

Tell the user by a separate channel whenever their password changes. An `after` hook on `authn.password.change` sees every change and its result, and needs no subclass:

```ts sample
import { DI } from '@spinajs/di';
import { ActionHook } from '@spinajs/hooks';
import type { ActionPattern, AfterContext } from '@spinajs/hooks';
import type { IdentityRef } from '@spinajs/authn';
import '@spinajs/authn-local';

interface SecurityNotices {
  passwordChanged(identity: IdentityRef, ip?: string): Promise<void>;
}

export class PasswordChangedNotice extends ActionHook<'authn.password.change'> {
  public static notices: SecurityNotices = { passwordChanged: async () => undefined };

  readonly actions: readonly ActionPattern[] = ['authn.password.change'];

  public async after(ctx: AfterContext<'authn.password.change'>): Promise<void> {
    if (ctx.output.status === 'changed') {
      await PasswordChangedNotice.notices.passwordChanged(ctx.input.id, ctx.input.ctx.ip);
    }
  }
}

DI.register(PasswordChangedNotice).as(ActionHook);
```

A `before` hook can refuse the change instead. [Action hooks](16-action-hooks.md) lists every action of this service, its input and its refused answer.

### Password service: custom implementation

Subclass `LocalPasswordService` only to replace a flow itself, for example a change that also writes to a legacy store. Call `super` for the parts you keep, so the checks, the hooks and the audit still run:

```ts sample
import { DI } from '@spinajs/di';
import { PasswordService } from '@spinajs/authn';
import type { AuthnContext, IdentityRef, PasswordChangeResult, SessionHandle } from '@spinajs/authn';
import { LocalPasswordService } from '@spinajs/authn-local';

interface LegacyPasswords {
  changed(identity: IdentityRef): Promise<void>;
}

export class LegacySyncPasswordService extends LocalPasswordService {
  public static legacy: LegacyPasswords = { changed: async () => undefined };

  public async change(id: IdentityRef, oldPassword: string, newPassword: string, session: SessionHandle, ctx: AuthnContext): Promise<PasswordChangeResult> {
    const result = await super.change(id, oldPassword, newPassword, session, ctx);
    if (result.status === 'changed') {
      await LegacySyncPasswordService.legacy.changed(id);
    }
    return result;
  }
}

DI.register(LegacySyncPasswordService).as(PasswordService);
```

For a reaction to every password event, including reset and expiry, an [`AuthnEventListener`](12-audit-events.md) or a hook on `authn.password.*` is simpler than a subclass.

### In a test

Take the service from a container of its own and register a fake for each contract. `@spinajs/authn-testing` ships fakes for all of them, and a setting left out gets its schema default:

```ts sample
import { AUTHN_CONFIGURATION_SCHEMA } from '@spinajs/authn/schemas';
import { AuthnThrottle, IdentityStore, PasswordCredentialStore, SecretStore, SessionIssuer } from '@spinajs/authn/contracts';
import { AUTHN_LOCAL_CONFIGURATION_SCHEMA, LocalPasswordService } from '@spinajs/authn-local';
import { DEFAULT_THROTTLE, FakeBackoffThrottle, FakeIdentityStore, MemoryPasswordCredentialStore, MemorySecretStore, MemorySessionIssuer } from '@spinajs/authn-testing';
import { createTestApp } from '@spinajs/testing';

export async function startPasswords(identities: FakeIdentityStore) {
  const app = await createTestApp({
    scope: 'child',
    schemas: [AUTHN_CONFIGURATION_SCHEMA, AUTHN_LOCAL_CONFIGURATION_SCHEMA],
    config: { authn: { local: { reset: { url: 'https://app.test/reset' } } } },
    register: (c) => {
      c.register(() => identities).as(IdentityStore);
      c.register(MemoryPasswordCredentialStore).as(PasswordCredentialStore);
      c.register(MemorySecretStore).as(SecretStore);
      c.register(MemorySessionIssuer).as(SessionIssuer);
      c.register(() => new FakeBackoffThrottle(DEFAULT_THROTTLE)).as(AuthnThrottle);
    },
  });
  return { app, service: await app.resolve(LocalPasswordService) };
}
```

Leave a registration out to test the service without it, for example without a `PasswordMailer`. End every app with `disposeTestApps()`.

## Important behaviour

- **Collaborators are injected when the service is built,** from the container that resolves it. Register an optional one (`SecretStore`, `PasswordMailer`, `TokenService`) before `PasswordService` is first resolved; a later registration does not reach a service already built.
- **Secret store, mailer and token service are optional;** the other collaborators are required by the flows that use them. Without a `SecretStore` the reset and invite flows throw `InvalidOperation`.
- **Deferred work runs in process.** `requestReset()` work is scheduled with `setImmediate`; `DI.dispose()` waits for it, at most 10 seconds. A process that exits without `DI.dispose()`, as a command does, calls `drain()` first.
- **Audit fails a flow only through a blocking listener.** `AuthnAudit` runs every listener with a timeout and logs one that fails or times out by its class and error class; a [blocking](../authn/06-audit-events.md#blocking-listeners) listener that fails stops a success.

## Best practices

- Extend `LocalPasswordService` rather than writing a `PasswordService` from scratch: the timing, compare-and-set and enumeration guarantees live in its flows.
- In tests, call `drain()` before asserting on mails or events from `requestReset()`.

## Patterns and antipatterns

```ts
// Don't: DI.resolve reads the root container, not the one that built the service.
public async check(password: string): Promise<readonly PasswordViolation[]> {
  return DI.resolve(CompanyPolicy).check(password);
}

// Do: inject it, as the service does with everything it uses.
@Autoinject(CompanyPolicy)
protected Company: CompanyPolicy;

public async check(password: string): Promise<readonly PasswordViolation[]> {
  return this.Company.check(password);
}
```

## Related

- [Audit events](12-audit-events.md): what the service publishes.
- [`@spinajs/authn`](../authn/README.md): the `PasswordService` contract and the sessions, throttle and tokens it calls.
- [`@spinajs/users`](../users/03-user-actions.md): the actions that call the service.
