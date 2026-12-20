# Map IdP claims and sync groups on every sign-in

Tell the package where your identity provider puts the groups, the name and the email, pin sign-ins to your organisation with required claims, and copy the groups into your app on every successful OIDC sign-in with a login hook. The example reads Keycloak realm roles and keeps the app's roles in step with them.

## When to use

- Group or role membership is managed at the identity provider, and the app should follow it.
- The provider puts a value in a nested or namespaced claim: Keycloak `realm_access.roles`, an Auth0 `https://example.com/groups` claim.
- A sign-in must be refused for a claim value, such as a "suspended" group or another tenant.

## What you need

- Packages: `@spinajs/authn-oidc`, `@spinajs/authn`, `@spinajs/hooks`, `@spinajs/di`.
- A service that writes the roles, here an abstract `RoleSync` you implement over your authorization data. `@spinajs/authn` never imports `@spinajs/authz`: the sync is your hook's job.
- The hook module imported before the app boots: `Hooks` reads the registered hooks once.

## Steps

1. Map the claims. A string path is one top-level claim name (dots included); an array walks nested objects. Your `claims` are merged member by member over the preset's mapping, so name only what differs.
2. Pin the sign-in with `requiredClaims`. Each entry must be a top-level claim with exactly this value, or the sign-in fails before the core looks at any account.
3. Register an `ActionHook` on `authn.login.identified`. Refuse in `before`; sync in `after`, which sees the result, so a sign-in refused by a later hook or by the status check changes nothing.
4. Leave memberships alone when `claims.groups` is absent. Absent means the provider said nothing (unmapped, missing, or over 256 items), not "no groups".

```ts sample
import type { IdentityRef } from '@spinajs/authn';
import type { OidcConfig, OidcExternalSubject } from '@spinajs/authn-oidc';
import { Autoinject, Injectable } from '@spinajs/di';
import { ActionHook } from '@spinajs/hooks';
import type { ActionPattern, AfterContext, BeforeContext } from '@spinajs/hooks';

export abstract class RoleSync {
  /** Replaces the identity's IdP-managed roles with `roles`, so running it twice gives the same result. */
  abstract replaceIdpRoles(identity: IdentityRef, roles: readonly string[]): Promise<void>;
}

const APP_ROLE_PREFIX = 'reports-';

function oidcSubject(ctx: { input: { external?: { provider: string } } }): OidcExternalSubject | undefined {
  const external = ctx.input.external;
  return external?.provider.startsWith('oidc:') ? (external as OidcExternalSubject) : undefined;
}

@Injectable(ActionHook)
export class IdpRoleSync extends ActionHook<'authn.login.identified'> {
  public readonly actions: readonly ActionPattern[] = ['authn.login.identified'];

  @Autoinject(RoleSync)
  protected Roles: RoleSync;

  public before(ctx: BeforeContext<'authn.login.identified'>): void {
    if (oidcSubject(ctx)?.claims.groups?.includes('suspended')) ctx.refuse('suspended_at_idp');
  }

  public async after(ctx: AfterContext<'authn.login.identified'>): Promise<void> {
    const groups = oidcSubject(ctx)?.claims.groups;
    if (ctx.output.status === 'failure' || groups === undefined) return;
    await this.Roles.replaceIdpRoles(ctx.input.identity, groups.filter((g) => g.startsWith(APP_ROLE_PREFIX)));
  }
}

const oidc: OidcConfig = {
  providers: {
    corp: {
      preset: 'keycloak',
      baseUrl: 'https://sso.example.com',
      realm: 'corp',
      clientId: 'reports-app',
      clientSecret: { secret: 'env://OIDC_CORP_SECRET' },
      claims: { name: 'preferred_username', groups: ['realm_access', 'roles'] },
      requiredClaims: { email_verified: true },
    },
  },
};

// config/authn.ts
export default { authn: { strategies: [{ name: 'oidc:corp', service: 'oidc:corp' }], oidc } };
```

5. Check the mapping without a provider. `mapClaims()` is the function the callback uses; feed it a claim set copied from a real token.

```ts sample
import { DEFAULT_CLAIMS, hasRequiredClaims, mapClaims } from '@spinajs/authn-oidc';

const raw = {
  sub: '5f1c2a9e-0000-4000-8000-000000000000',
  email: 'ada@example.com',
  email_verified: true,
  preferred_username: 'ada',
  realm_access: { roles: ['reports-viewer', 'offline_access'] },
};

const external = mapClaims('oidc:corp', { ...DEFAULT_CLAIMS, name: 'preferred_username', groups: ['realm_access', 'roles'] }, raw);
console.log(external.claims.name, external.claims.groups); // ada [ 'reports-viewer', 'offline_access' ]
console.log(hasRequiredClaims(raw, { email_verified: true })); // true
```

## How it works

- After the ID token checks, the callback merges the ID token claims with the userinfo claims the token lacks (the token wins a conflict), checks `requiredClaims` against the merged set, and builds the `OidcExternalSubject` with `mapClaims()`.
- `claims.groups` keeps the string items of at most 255 characters; a single string becomes one group. `claims.raw` holds every merged claim, never a token, for anything the mapping does not cover.
- The core resolves the identity, checks its status and runs `authn.login.identified`. `before` hooks run in ascending `order`; a refusal fails the sign-in with the same answer as any other failure and audits `hook:<code>`. The `after` hooks then see the result.

See [Claims mapping](../04-claims-mapping.md) for each member's rules and [Login hooks](../07-login-hooks.md) for what an OIDC login hands the hook.

## Variations

- **Auth0 groups.** Auth0 sends them only in a namespaced claim: `claims: { groups: 'https://example.com/groups' }`.
- **Entra or Google.** Pin the Google domain with `requiredClaims: { hd: 'example.com' }`. The `entra` preset already admits only its directories, so it needs no `tid` entry: a single-tenant provider its one tenant, an `organizations` provider the tenants `OidcIssuerTenants` admits. The `google` preset maps no `groups`.
- **A claim the mapping does not cover.** Read it from `claims.raw`, for example `external.claims.raw.department`, and check its type: `raw` is `unknown` per claim.
- **Profile fields.** Keep the display name in step from `claims.name` in the same `after` hook; [Login hooks](../07-login-hooks.md#keep-the-display-name-in-step-with-the-idp) has the example.
- **Only some providers.** Compare `external.provider` with `'oidc:corp'` instead of the `oidc:` prefix.
- **Sync in `before` instead.** Then the sync runs before the core decides, and a later refusal keeps its effect. The [`authn.login.identified` example](../../authn/14-action-hooks.md#authnloginidentified) does it that way.

## Pitfalls

- **`groups: 'realm_access.roles'`.** A dotted string is one claim name, so this reads nothing. Use `['realm_access', 'roles']`.
- **`claims.groups ?? []`.** It turns "the provider said nothing" into "remove every role". Return early on `undefined`.
- **Granting every provider group as an app role.** Filter to the groups the app owns, as the prefix check does, so a group added at the provider for another system grants nothing here.
- **Not checking the provider.** Password sign-ins and other external strategies run the same action, with no `external` or another shape.
- **A slow hook.** The user waits on the callback while hooks run, and `hooks.timeoutMs` bounds each one; a timed-out `before` hook fails the sign-in.
- **`requiredClaims: { email_verified: 'true' }`.** A string never equals the boolean the provider sends.

## See also

- [Claims mapping](../04-claims-mapping.md)
- [Login hooks](../07-login-hooks.md)
- [Add login rules with action hooks](../../authn/recipes/05-add-login-rules.md)
- [`@spinajs/hooks` recipes](../../hooks/recipes/README.md)
- [Match a first sign-in to an existing account by verified email](03-match-a-first-sign-in-to-an-account.md)
