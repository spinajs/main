# Password services

Two services set passwords. `LocalPasswordService` is this package's `PasswordService`: change, set, check, policy and expiry. `LocalPasswordResetService` is its `PasswordResetService`: reset, invite and the account-exists mail, where a secret from a mail stands in for the old password. This page covers how they find their collaborators, how to test them, and how to replace or extend them. Each flow has its own page.

## How it works

1. Importing `@spinajs/authn-local` registers `LocalPasswordService` with `@Injectable(PasswordService)` and `LocalPasswordResetService` with `@Injectable(PasswordResetService)`.
2. Callers resolve the contract they need: authn-http's password routes and `@spinajs/users`' actions both, the CLI `PasswordService`.
3. The collaborators are `@Autoinject` properties: the container that resolves a service fills them when it builds it. `SecretStore` is optional and stays `undefined` when that container has no registration.
4. Both write through the same collaborators: the policy, the hasher, the `PasswordCredentialStore` and `CredentialRevocation`.

| Collaborator | Injected as | Used by | When missing |
| --- | --- | --- | --- |
| `IdentityStore` | `Identities` | change, set, reset, invite, expiry mail | The bare abstract class is injected; the first call that uses it fails |
| `PasswordCredentialStore` | `Passwords` | change, set, reset, expiry | The same |
| `PasswordHasher` | `Hasher` | change, set, reset | Registered by this package |
| `LocalPasswordPolicy` | `Policy` | change, set, reset, check, policy | Registered by this package |
| `CredentialRevocation` | `Revocation` | change, set, reset, expiry | Registered by this package, one per container; it takes the optional `SessionIssuer` and `TokenService`. What happens [without them](#sessions-and-tokens-that-cannot-be-ended) |
| `AuthnThrottle` | `Throttle` | change, reset | The bare abstract class is injected; the first call that uses it fails |
| `SecretStore` | `Secrets` of `LocalPasswordResetService`, optional | reset, invite | `redeemReset()` throws `InvalidOperation`; so does `inviteLink()`, and so do `invite()` and the reset mails once a `PasswordMailer` is registered (the deferred part of `requestReset()` logs it) |
| `AuthnMailDelivery` | `Delivery` of `LocalPasswordResetService` | `inviteLink()` | Registered by this package; it takes the optional `PasswordMailer`. Without one: no mail, no secret, a warning; `inviteLink()` still answers its link |
| `AuthnMailRequests` | `Mails` | every other mail | Registered by this package; it takes the [`AuthnMailDispatcher`](13-mail-delivery.md) of the configuration |
| `AuthnAudit` | `Audit` | every audited step | Never missing: a concrete class of `@spinajs/authn`, one per container; with no `AuthnEventListener` it logs a warning and publishes to nobody |
| `Hooks` (`@spinajs/hooks`) | `Hooks` | every [action hook](16-action-hooks.md) of change, set, reset, invite and expiry | Never missing: `@spinajs/hooks` registers `DefaultHooks`; with no matching `ActionHook` a flow runs alone |

| Method | Page |
| --- | --- |
| `change()`, `set()` | [Change and set](05-change-and-set.md) |
| `check()`, `policy()` | [Password policy](03-password-policy.md) |
| `expire()` | [Password expiry](08-password-expiry.md) |
| `requestReset()`, `redeemReset()`, `invite()`, `inviteLink()` of `PasswordResetService` | [Reset and invite](06-reset-and-invite.md) |
| `notifyAccountExists()` of `PasswordResetService` | Mails the owner of a taken address, without a secret; see the [registration route](../authn-http/22-registration-route.md) |

### Sessions and tokens that cannot be ended

`set()`, `redeemReset()` and an admin `expire()` end the sessions and, under `authn.local.reset.revokeTokens`, the tokens of the identity, through `CredentialRevocation.revoke()`. They check that the process can do so before they store a password, and otherwise throw `InvalidOperation` naming the missing import:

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
| Password service | `PasswordService` (`@spinajs/authn`), singleton, `@Injectable(PasswordService)` on import | `LocalPasswordService` | your `PasswordService` | `DI.register(MyService).as(PasswordService)` after importing `@spinajs/authn-local` and `@spinajs/users`; the last registration wins. Subclass `LocalPasswordService` to keep the flows. The contract is a `Service`: extend it, and release what your service holds in `dispose()`. It does not replace the resets: see [both services](#password-services-of-your-own). |
| Resets and invites | `PasswordResetService` (`@spinajs/authn`), singleton, `@Injectable(PasswordResetService)` on import | `LocalPasswordResetService` | your `PasswordResetService` | `DI.register(MyResets).as(PasswordResetService)`, in the same place. Subclass `LocalPasswordResetService` to keep the flows. |
| Ending sessions and tokens | `CredentialRevocation`, one per container | `CredentialRevocation` | | Subclass it and `DI.register(MyRevocation).as(CredentialRevocation)`. `assertRevocable()` runs before a password is stored, `revoke(id, ctx, actor?)` after it, `revokeSessions(id)` for an aged expiry. |

Protected methods meant for a subclass:

| Method | Default |
| --- | --- |
| `mailResetAfterExpiry(id)` | Mails a reset to an eligible identity after an expiry; logs failures. |
| `verifyAndChange`, `setNow`, `expireNow`; of `LocalPasswordResetService` `redeemNow`, `inviteNow`, `inviteLinkNow` | The part of each flow that runs inside its [action hooks](16-action-hooks.md), after the flow's own checks. |
| `verifiedHash(id, password)` | The stored hash the password matches, or `null`; one argon2 verify. |
| `storePassword(id, password, expected?)` | Hashes and writes, as a compare-and-set when `expected` is given. |
| `audit(ctx, body)` | Publishes through `Audit.publishIn(ctx, body)`, which stamps `at`, `ip` and `userAgent`. |
| `LocalPasswordResetService.sendReset(login, ctx)` | The deferred part of `requestReset()`. |
| `LocalPasswordResetService.secrets()` | The injected `SecretStore`; throws `InvalidOperation` without one. |

A subclass reads the other collaborators from the injected properties in the table above.

### Password services: reacting to a flow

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

A `before` hook can refuse the change instead. [Action hooks](16-action-hooks.md) lists every action of these services, its input and its refused answer.

### Password services: custom implementation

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

### Password services of your own

An application that keeps its passwords elsewhere implements both contracts and registers both classes. Registering only a `PasswordService` has one of two results:

- This package is loaded, directly or through `@spinajs/users`: resets, invitations and the account-exists mail run through `LocalPasswordResetService`, which writes to the `PasswordCredentialStore`.
- This package is not loaded: no `PasswordResetService` is registered, and the [password routes](../authn-http/12-password-routes.md) are off, all four.

```ts
DI.register(DirectoryPasswords).as(PasswordService);
DI.register(DirectoryPasswordResets).as(PasswordResetService);
```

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

- **Collaborators are injected when the service is built,** from the container that resolves it. Register an optional one (`SecretStore`, `SessionIssuer`, `TokenService`) before the service is first resolved; a later registration does not reach a service already built.
- **Secret store and token service are optional;** the other collaborators are required by the flows that use them. Without a `SecretStore` the reset and invite flows throw `InvalidOperation`.
- **Deferred work runs in process.** `requestReset()` work is scheduled with `setImmediate`; `DI.dispose()` waits for it and for its mail, at most 10 seconds together. A command that requests a reset and exits without `DI.dispose()` calls [`AuthnMailRequests.drain()`](13-mail-delivery.md) first.
- **Audit fails a flow only through a blocking listener.** `AuthnAudit` runs every listener with a timeout and logs one that fails or times out by its class and error class; a [blocking](../authn/06-audit-events.md#blocking-listeners) listener that fails stops a success.

## Best practices

- Extend `LocalPasswordService` or `LocalPasswordResetService` rather than writing one from scratch: the timing, compare-and-set and enumeration guarantees live in their flows.
- In tests, call `AuthnMailRequests.drain()` before asserting on mails or events from `requestReset()`.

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

- [Audit events](12-audit-events.md): what the services publish.
- [`@spinajs/authn`](../authn/README.md): the two contracts and the sessions, throttle and tokens they call.
- [`@spinajs/users`](../users/03-user-actions.md): the actions that call the services.
