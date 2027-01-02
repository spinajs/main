# Decide who must pass a second factor

Turn on a second factor with config, choose which logins and which users must pass it, and add a rule of your own when config is not enough. The example forces flagged accounts (say, after a password leak) to pass or enrol in TOTP at their next login.

## When to use

- Users who enrolled in TOTP must enter a code after the password.
- Admins must have a second factor, enrolled or not.
- An app rule decides who needs a factor: flagged accounts, a tenant setting, a risk score.

## What you need

- Packages: `@spinajs/authn`, a step such as `TotpMfaStep` from [`@spinajs/authn-totp`](../../authn-totp/README.md), and `@spinajs/authn-orm` for the stored enrolments.
- `authn.mfa.encryptionKey.secret` for a step that stores secrets (TOTP does): 32 bytes, set from a secret reference.
- For `forceForRoles`: a `RoleSource` and a `PrincipalFactory`, which `@spinajs/users` registers.

## Steps

1. List the step and set the encryption key. From now on every password login of a user enrolled in TOTP ends in `mfa_required`.

```ts
export default {
  authn: {
    mfa: {
      steps: [{ name: 'totp', service: 'TotpMfaStep' }],
      encryptionKey: { secret: '<32 random bytes as 64 hex characters, from a secret reference>' },
    },
  },
};
```

2. Choose which login methods need a step. The default is `['password']`: key and OIDC logins are exempt. List `oidc` too when the identity provider's own MFA is not enough.

```ts
authn: { mfa: { policy: { methods: ['password', 'oidc'] } } }
```

3. Force the first listed step for users who hold a role, or for everyone. A forced user with no enrolment gets a pending session that can only enrol.

```ts
authn: { mfa: { policy: { forceForRoles: ['admin'] } } }
```

4. For a rule config cannot express, extend `DefaultMfaPolicy`, keep its answer, and add yours. Register it under `MfaPolicy` and name it in `authn.mfa.policy.service`.

```ts sample
import { Autoinject, Injectable, PerChildInstance } from '@spinajs/di';
import { DefaultMfaPolicy, MfaPolicy } from '@spinajs/authn';
import type { AuthnFacts, IdentityRef } from '@spinajs/authn';

export abstract class FlaggedAccounts {
  abstract isFlagged(id: IdentityRef): Promise<boolean>;
}

/** Flagged accounts must pass, or enrol in, the first listed step, as `force` does for everyone. */
@PerChildInstance()
@Injectable(MfaPolicy)
export class FlaggedAccountsMfaPolicy extends DefaultMfaPolicy {
  @Autoinject(FlaggedAccounts)
  protected Flagged: FlaggedAccounts;

  public async required(id: IdentityRef, facts: Pick<AuthnFacts, 'method' | 'strategy'>): Promise<readonly string[]> {
    const steps = await super.required(id, facts);
    if (steps.length > 0 || !this.methods.includes(facts.method)) return steps;
    const first = [...(await this.steps()).keys()][0];
    return first !== undefined && (await this.Flagged.isFlagged(id)) ? [first] : [];
  }
}
```

```ts
authn: { mfa: { policy: { service: 'FlaggedAccountsMfaPolicy' } } }
```

5. Protect routes that need a second factor with `@Policy(MfaSatisfied)` of `@spinajs/authn-http`. An `aal1` session gets 403 `mfa_required` and raises itself with `POST /auth/mfa/step-up`; see [Policies](../../authn-http/05-policies.md).

## How it works

`DefaultAuthnService` calls `MfaPolicy.required(identity, { method, strategy })` after a verified interactive login. `DefaultMfaPolicy` answers:

1. `[]` when the method is not in `authn.mfa.policy.methods`.
2. The listed steps the identity is enrolled in. They are alternatives: passing one is enough.
3. Enrolled in none: a step the stored enrolments (`MfaEnrolments`) still report refuses the login, so a user with a factor never logs in with the password alone.
4. `[first step]` under `force` or a role of `forceForRoles`. When the roles cannot be read, the step is required and a warning on the `authn-mfa` log names the error class.

The same policy, named by `authn.mfa.policy.service`, serves `completeMfa`, `MfaSatisfied` and the enrolment routes, so they all see one rule. See [What `DefaultMfaPolicy.required` returns](../04-mfa-policy-and-steps.md#what-defaultmfapolicyrequired-returns).

## Variations

- **A policy from scratch.** Extend `ConfiguredMfaPolicy` instead: it gives you `steps()` from `authn.mfa.steps`, and you write `required`.
- **Raise an `aal1` session later** instead of at login: `AuthnService.stepUp(session, step, code, ctx)` verifies any enrolled step and reissues the session at `aal2`. See [Protect a sensitive action](07-protect-a-sensitive-action.md).
- **Decide in authorization.** Conditions can read `principal.authn.assurance` (`aal1` or `aal2`) instead of guarding each route.

## Pitfalls

- **A `methods` list without `password`.** The list replaces the default, so `['oidc']` turns MFA off for password logins.
- **A singleton policy.** Keep `@PerChildInstance()` on the subclass, as `DefaultMfaPolicy` has: the policy lists the steps once per instance, and a child container must read its own list.
- **Removing a step users are enrolled in.** Their password logins are refused (`mfa_step_not_listed`) until it is listed again.
- **`forceForRoles` without a `RoleSource`.** The boot fails. Import `@spinajs/users`, or register your own `RoleSource`.
- **Every user is asked for a second factor.** With `forceForRoles` set, this also happens when the roles cannot be read, for example because `authz.http.access.domain` names no domain. Look for the warning on the `authn-mfa` log.
- **A throwing policy.** It refuses the login as a wrong password, and the throttle keeps the count.

## See also

- [MFA policy and steps](../04-mfa-policy-and-steps.md)
- [Add a second factor of your own](04-add-a-second-factor.md)
- [`@spinajs/authn-totp`](../../authn-totp/README.md)
- [MFA enrolment routes](../../authn-http/13-mfa-enrolment-routes.md)
