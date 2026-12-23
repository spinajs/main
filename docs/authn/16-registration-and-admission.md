# Registration and admission

> This page describes the contract and the default admission. `DefaultAuthnService` does not ask the admission yet: until it does, `authn.linking.jit` alone decides JIT sign-up (see [Account linking](10-account-linking.md#linking-at-login)), so `mode: 'closed'` does not stop it yet.

`authn.registration` decides who may sign up through an external provider: nobody (`closed`, the default), users of a known company directory (`company`), anyone (`open`), or both of the last two. Before the core links an unlinked external subject or creates an account for it, it asks the `ExternalSubjectAdmission`. `DefaultExternalSubjectAdmission` answers from `authn.registration`; an app or a package replaces it to add its own rules.

## How it works

When an interactive strategy (an OIDC or OAuth2 provider) answers an external subject, `DefaultAuthnService` resolves it in this order:

1. **A link exists**: the login goes on as its identity. The admission is not asked.
2. **A non-interactive strategy** (a JWT bearer, `interactive: false`) keeps the rules of [Account linking](10-account-linking.md#linking-at-login): a link by verified email, then JIT provisioning under `authn.linking.jit`, else `not_linked`. It is never asked for admission.
3. **Nothing could happen**: no link by email is allowed (`authn.linking.byVerifiedEmail`, the provider's own `byVerifiedEmail` and a verified email) and no account may be created (a mode other than `closed`, the provider's own `linking.jit` and an `IdentityStore` with `provision`). The login fails with `not_linked` and the admission is not asked.
4. **The admission is asked**: `admit(external, ctx)`. `{ allow: false, reason }` fails the login with `not_linked`, audits the reason as `admission:<reason>` and writes nothing.
5. **A link by verified email**, when it is allowed, the stored email matches and the store reports that account's own address verified.
6. **A new account**, when one may be created and the verdict says `provision: true`: one `register` throttle attempt on the client's ip key, then `IdentityStore.provision(external, verdict.hints)`.

Every refusal of an external login answers the same `not_linked` failure; the reason goes to the audit only.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `authn.registration.mode` | `string \| string[]` | unset | `'closed'`, `'company'`, `'open'`, or a list of `'company'` and `'open'` | Who may sign up through an external provider. Unset: `'open'` when the deprecated `authn.linking.jit` is `true`, else `'closed'` |
| `authn.registration.landing` | `string` | `'none'` | `'none'`, `'personal-tenant'` | What a new open sign-up lands in, through the `authn.registration.landed` action |

```ts
authn: { registration: { mode: ['company', 'open'], landing: 'none' } }
```

A provider still opts in with its own `linking.jit`: adding a provider never opens sign-up. `'closed'` inside a list and an unknown mode are refused at boot.

### What `mode` governs

Provider sign-up by an interactive strategy, nothing else:

- `closed`, the default, does not close `POST /auth/register`. Password registration has its own switches: the route is there while an `IdentityRegistrar` is registered ([Registration route](../authn-http/22-registration-route.md), `authn.http.registration`), and `@spinajs/users` registers one under `users.registration` ([Self-service registration](../users/18-self-service-registration.md)).
- A bearer strategy's JIT keeps reading `authn.linking.jit` itself.
- The `authn.registration` action hook of `POST /auth/register` is a different thing that shares the name.

### The deprecated `authn.linking.jit`

`mode` replaces `authn.linking.jit` as the sign-up switch of interactive providers:

```ts
authn: { registration: { mode: 'open' } }                             // sign-up open for providers with linking.jit
authn: { linking: { jit: true } }                                     // still works: read as mode 'open'
authn: { registration: { mode: 'closed' }, linking: { jit: true } }   // closed: jit is ignored for provider sign-up
```

`registrationOf(registration, linking)` applies this rule and answers the effective modes, the landing and two flags: `fromLinkingJit` (no mode is set and `jit` stands for `'open'`) and `linkingJitIgnored` (a mode is set next to a `true` `jit`). It counts only the known mode names and a `jit` of exactly `true`, so a value set at runtime that never met the schema closes rather than opens.

## The admission contract (K5)

```ts
abstract class ExternalSubjectAdmission {
  abstract admit(external: ExternalSubject, ctx: AuthnContext): Promise<AdmissionVerdict>;
  checkConfiguration?(configuration: { get<T>(path: string | string[]): T }): void | Promise<void>;
}

type AdmissionVerdict =
  | { readonly allow: true; readonly provision: boolean; readonly vouchesForEmail?: boolean; readonly hints?: ProvisionHints }
  | { readonly allow: false; readonly reason: string };
```

- `provision: false` still allows a link by verified email to an existing account. A closed mode answers `{ allow: true, provision: false }`, so users with sign-up closed keep attaching a provider to their account by its verified email.
- `vouchesForEmail: true` says the admission's own directory proves the address, so no sign-up code is mailed for it.
- `hints` reach `IdentityStore.provision` and the landing.
- `checkConfiguration` runs at boot with the authn service's configuration: throw to refuse it, or log what cannot be honoured.

The last registration of `ExternalSubjectAdmission` wins. The `@spinajs/authn` root registers `DefaultExternalSubjectAdmission`, one instance per child container, like the authn service.

### `DefaultExternalSubjectAdmission`

| Mode | Verdict |
| --- | --- |
| `closed` | `{ allow: true, provision: false }` |
| `open` | `{ allow: true, provision: true, hints: { via: 'open' } }` |
| `company` | The verdict of the protected `company(external, ctx)`; when it answers `null`, as `closed` |
| `['company', 'open']` | The verdict of `company()`; when it answers `null`, as `open` |

The default `company()` answers `null`: no directory is known, so `company` alone behaves as `closed`, and `checkConfiguration` logs that once. A package that knows company directories extends the class, sets `knowsCompanies` and overrides `company()`; the mode logic stays in the base class. See the [example](#admit-users-of-one-email-domain).

### `ProvisionHints`

```ts
interface ProvisionHints {
  readonly via: 'open' | 'company';
  /** Overrides authn.registration.landing for this sign-up. */
  readonly landing?: 'none' | 'personal-tenant';
}
```

It is an interface so a package adds its own members by declaration merging:

```ts
declare module '@spinajs/authn/contracts' {
  interface ProvisionHints {
    readonly company?: { readonly id: string; readonly directory: string };
  }
}
```

The merged member is visible through `@spinajs/authn` too. Keep merged members plain data (the hook runner copies the input) and do not reuse `via` or `landing`.

### `IdentityStore.provision` and `ProvisionRefused`

`provision?(external, hints?)` creates the account. An interactive strategy calls it with the admission's `hints` and a vouched address; a bearer strategy calls it under `authn.linking.jit` alone, without hints and without a verified address, so the store checks what it requires itself. A store that will not create a subject throws `ProvisionRefused` (an `InvalidOperation`) with one of four reasons; the core answers the login as `not_linked` and audits the reason:

| Reason | Meaning |
| --- | --- |
| `email_missing` | The subject carries no email |
| `email_invalid` | The email is not an address the store accepts |
| `email_taken` | An account already holds the email |
| `email_unverified` | Nobody vouched for the email |

### `externalName`

`ExternalSubject` has no name member. `externalName(external)` answers the display name the provider reported: `claims.name` when it is a non-empty string, trimmed, else `undefined`.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `ExternalSubjectAdmission` | `ExternalSubjectAdmission`, per child container | `DefaultExternalSubjectAdmission` | Your own | Extend `DefaultExternalSubjectAdmission` and override `company()`, or implement `admit()`; register it with `@Injectable(ExternalSubjectAdmission)`. The last registration wins and the `@spinajs/authn` root import registers the default, so register yours in a module that imports `@spinajs/authn` first (a subclass of the default does) |

## Important behaviour

- The admission is asked only for an unlinked subject of an interactive strategy, and only when a link by email or a new account is possible at all.
- An admission that refuses gives the user the same answer as any other refused external login.

## Examples

### Admit users of one email domain

```ts sample
import { DefaultExternalSubjectAdmission } from '@spinajs/authn';
import type { AdmissionVerdict, ExternalSubject } from '@spinajs/authn';
import { ExternalSubjectAdmission } from '@spinajs/authn/contracts';
import { Injectable } from '@spinajs/di';

/**
 * Lets anyone with an example.com address verified by the company's own IdP sign up, without a personal tenant;
 * everyone else follows the configured mode. Another provider's `emailVerified` is not trusted for the domain.
 */
@Injectable(ExternalSubjectAdmission)
export class ExampleCompanyAdmission extends DefaultExternalSubjectAdmission {
  protected readonly knowsCompanies = true;

  protected company(external: ExternalSubject): Promise<AdmissionVerdict | null> {
    const known = external.provider === 'oidc:corp' && external.emailVerified === true && external.email?.endsWith('@example.com') === true;
    return Promise.resolve(known ? { allow: true, provision: true, hints: { via: 'company', landing: 'none' } } : null);
  }
}
```

With `authn.registration.mode: 'company'` only example.com users of the `corp` provider sign up; with `['company', 'open']` everyone does, and those users sign up `via: 'company'`.

## Related

- [Account linking](10-account-linking.md): links, `authn.linking.*` and the per-provider switches.
- [Configuration and boot checks](13-configuration-and-boot-checks.md): every `authn.*` key.
- [`@spinajs/authn-oidc`](../authn-oidc/README.md): the providers and their `linking.jit`.
