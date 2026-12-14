# Issue a token that can do only one job

An integration such as a warehouse system needs an API token, but it should not get everything its owner may do. Give the token a scope: the permissions it may use and the resources it may touch. Authorization enforces that scope on every check, whatever roles the owner holds or gains later.

## When to use

- A partner system, a sync job or a CI pipeline calls your API with a long-lived token.
- The owner is an administrator, and a leaked token must not carry the administrator's rights.
- Your own code creates the token: an onboarding wizard, an admin screen, a provisioning job.

For a token the user creates on the account page, use the `/user/tokens` routes of [`@spinajs/authn-http`](../../authn-http/README.md); they call the same service.

## What you need

- Packages: `@spinajs/authn-token` with its migration, `@spinajs/users` (the `IdentityStore` and `RoleSource`), and [`@spinajs/authz`](../../authz/README.md) to enforce the scope.
- The `token` strategy in `authn.strategies`, so requests with the token authenticate. Set up as in the [quick start](../README.md#quick-start).
- An owner: a user, often a dedicated service user per integration, so its tokens can be listed and revoked together.

## Steps

1. Create the token with `TokenService.create`. `kind: 'service'` marks it as a machine token. `scope.permissions` takes permission globs; `scope.resources` takes resource refs, each covering itself and its descendants. `expiresAt` is required and at most `authn.token.maxTtlDays` ahead.

```ts sample
import { TokenService } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { DI } from '@spinajs/di';

const DAY_MS = 86_400_000;

export interface IssuedToken {
  readonly id: string;
  readonly plaintext: string;
  readonly expiresAt: Date;
}

/** The warehouse system may read orders and manage shipments of one shop, for 60 days. */
export async function issueWarehouseToken(owner: IdentityRef, shopId: string): Promise<IssuedToken> {
  const tokens = await DI.resolve(TokenService);
  const now = new Date();
  const result = await tokens.create(
    owner,
    {
      name: `warehouse sync ${shopId}`,
      kind: 'service',
      expiresAt: new Date(now.getTime() + 60 * DAY_MS),
      scope: { permissions: ['order:read', 'shipment:*'], resources: [{ type: 'shop', id: shopId }] },
    },
    { now, purpose: 'request' },
  );
  if (!result.ok) {
    // invalid_scope: a malformed scope or role; invalid_expiry: past, or beyond the cap.
    throw new Error(`token refused: ${result.code}`);
  }
  return { id: result.record.id, plaintext: result.plaintext, expiresAt: result.record.expiresAt };
}
```

2. Hand the plaintext to the integration once, through a channel it trusts (a secret store, a one-time screen). Keep `id`: it is how you narrow, rotate and revoke the token later. The plaintext cannot be read back.

3. The integration sends `Authorization: Bearer spt_…` or `x-api-key: spt_…`. To see what such a caller gets, authenticate the token from code, as the HTTP middleware does:

```ts sample
import { AuthnService } from '@spinajs/authn/contracts';
import type { Ceiling } from '@spinajs/authn/contracts';
import { DI } from '@spinajs/di';

/** The ceiling a token's caller works under, or null when the token is refused. */
export async function ceilingOf(token: string): Promise<Ceiling | null> {
  const authn = await DI.resolve(AuthnService);
  const result = await authn.authenticate({ kind: 'bearer', token }, { now: new Date(), purpose: 'request' });
  if (result.status !== 'success') {
    return null;
  }
  // { permissions: ['order:read', 'shipment:*'], resources: [{ type: 'shop', id: shopId }] }
  return result.ceiling ?? null;
}
```

4. Narrow the token later without a new secret. `update` can rename it, shorten its life and drop roles. It never widens: a later expiry or a role the token lacks is refused.

```ts sample
import { TokenService } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { DI } from '@spinajs/di';

/** The contract with the warehouse ends on `endsAt`: the token ends with it. */
export async function endWarehouseTokenOn(owner: IdentityRef, tokenId: string, endsAt: Date): Promise<boolean> {
  const tokens = await DI.resolve(TokenService);
  const result = await tokens.update(owner, tokenId, { expiresAt: endsAt }, { now: new Date(), purpose: 'request' });
  // not_found: unknown, revoked or another owner's token; invalid_expiry: after the current expiry.
  return result.ok;
}
```

## How it works

- `DbTokenService.create` checks every field of the options, stores only the SHA-256 of the secret, and publishes `token.create` to the audit listeners. The plaintext is in the result and nowhere else. See [Issuing and revoking tokens](../01-token-service.md#create-createowner-opts-ctx).
- On each request `TokenStrategy` calls `validate`, which reads the stored scope back and turns it into the principal's `ceiling`. The principal is the owner, with `authn.method = 'token'`.
- Authorization denies any permission no glob matches, and any resource outside the listed refs, before a model runs. See [Token roles, scopes and agent tokens](../03-token-scopes.md) and the authz recipe [Limit a token or an agent](../../authz/recipes/04-limit-a-token-or-an-agent.md).

## Variations

- **A role ceiling instead of permissions.** `roles: ['support']` keeps only the owner's assignments of those roles. With the `RoleSource` of `@spinajs/users`, a role the owner does not hold is refused at create. See [`@spinajs/authz-rbac`](../../authz-rbac/README.md).
- **A pinned profile.** `profile: 'reports'` pins the token to one role the [token profile policy](../09-token-profile-policy.md) offers, and the policy is asked again on every use.
- **A house rule for every token.** Register an `ActionHook` on `authn.token.create`. It may refuse, or narrow the options; a widening is refused by the service anyway. On a refusal `create` throws `ActionRefused` with the hook's code, and `POST /user/tokens` answers 403. See [Action hooks](../10-action-hooks.md).
- **From a terminal.** `npx spinajs authn:token-create <ownerUuid> --name "warehouse" --kind service --roles support` creates a `pat` or `service` token with roles; it takes no scope. See [CLI commands](../06-cli-commands.md).

A house rule that refuses unscoped service tokens:

```ts sample
import { Injectable } from '@spinajs/di';
import { ActionHook } from '@spinajs/hooks';
import type { ActionPattern, BeforeContext } from '@spinajs/hooks';
import '@spinajs/authn-token';

/** A service token must name the permissions it needs; an unscoped one would carry all of its owner's rights. */
@Injectable(ActionHook)
export class ScopedServiceTokens extends ActionHook<'authn.token.create'> {
  readonly actions: readonly ActionPattern[] = ['authn.token.create'];

  public before(ctx: BeforeContext<'authn.token.create'>): void {
    const opts = ctx.input.opts;
    if (opts.kind === 'service' && (opts.scope?.permissions ?? []).length === 0) {
      ctx.refuse('scope_required');
    }
  }
}
```

## Pitfalls

- **Logging the result.** `result.plaintext` is the credential. Log `result.record.id`.
- **Expecting `update` to change the scope.** It reads only `name`, `roles` and `expiresAt`. For other permissions or resources, create a new token and revoke the old one.
- **`resources: []`.** An empty list covers nothing, so the token can do nothing. Leave `resources` out for "any resource".
- **No expiry.** There is no token that never expires. Plan a [rotation or a new token](03-rotate-and-revoke-tokens.md) before `maxTtlDays` runs out.

## See also

- [Issuing and revoking tokens](../01-token-service.md)
- [Token roles, scopes and agent tokens](../03-token-scopes.md)
- [Give an AI agent a token that acts for a user](02-give-an-agent-a-token.md)
- [Limit a token or an agent](../../authz/recipes/04-limit-a-token-or-an-agent.md) in authz
