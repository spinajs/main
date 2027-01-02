# Issuing and revoking tokens

`DbTokenService` is the `TokenService` of `@spinajs/authn` over the `rbac_access_tokens` table. It mints personal (`pat`), `service` and `agent` tokens, lists, rotates, narrows and revokes them, and sweeps old rows. Use it from your own code, or through the token routes of [`@spinajs/authn-http`](../authn-http/README.md) and the [CLI](06-cli-commands.md), which both call it.

Validation of a presented token (`validate`) is described in [API token authentication](02-token-authentication.md).

## How it works

`create`, `revoke`, `rotate`, `update` and `revokeByPlaintext` run as action hooks (`authn.token.*`): a hook can refuse the first four, and narrow what a create or an update asks for. See [Action hooks](10-action-hooks.md).

### Create, `create(owner, opts, ctx)`

1. `ctx.now` must be a valid `Date`, or `create` throws `InvalidOperation`. Every timestamp comes from `ctx.now`, never from the database clock.
2. Every field of `opts` is checked as `unknown`, so a caller that bypasses the types gets a refusal, not a corrupt row:
   - `kind` must be `pat`, `service` or `agent`.
   - `kind: 'agent'` needs `scope.agent === true` and no `roles` or `profile`; any other kind must not set `scope.agent: true`.
   - `roles` and `scope` are parsed; see [Token roles, scopes and agent tokens](03-token-scopes.md).
   - `profile` must be a non-empty string that `TokenProfilePolicy.allowedProfiles(owner)` lists. This is checked first, before any action hook runs.
   
   Any failure returns `{ ok: false, reason: 'invalid_scope' }`.
3. `expiresAt` must be a real `Date` strictly after `ctx.now` and at most `authn.token.maxTtlDays` ahead; for an agent token also at most `authn.token.agentMaxTtlMinutes` ahead. Otherwise the result is `{ ok: false, reason: 'invalid_expiry' }`. Both caps are read at call time.
4. `name` is trimmed and must be 1 to 128 characters, or `create` throws `InvalidArgument`.
5. `TokenOwnerResolver.rowIdOf(owner)` finds the owner's row id. An unknown owner throws `InvalidOperation`.
6. When a `RoleSource` was injected, every requested role must be one the owner holds, or the result is `invalid_scope`. Without a `RoleSource`, the roles are stored as given.
7. The `AccessTokenGenerationProvider` named by `authn.token.generation.service` mints `{ Plaintext, Hash }`. The plaintext must start with the prefix, carry at least the configured length of base64url and fit in 1024 characters, or `create` throws `UnexpectedServerError` and stores nothing.
8. A new `AccessToken` row is inserted with the hash, never the plaintext, and with `Tenant` set to the tenant scope of the call (the tenant id, `'*'` in an all-tenants scope; none outside a scope). The binding never changes afterwards; `TokenRecord.tenant` answers it.
9. A `token.create` event goes through `AuthnAudit.publishIn` to every `AuthnEventListener`. When a blocking listener stops it, the new token is revoked, `token.create` is published again as a failure with `reason: 'listener_failed'`, and `create` rejects with `AuthnListenerFailed`.
10. The result is `{ ok: true, plaintext, token }`. The plaintext is never stored, logged or returned again.

With a hook on `authn.token.create`, steps 2 to 10 run on the `opts` the hooks left, and after step 3 the result must only narrow what the caller asked for, or it is `invalid_scope`. `ctx.now` and the caller's request are read before the hooks run.

```mermaid
sequenceDiagram
  participant C as Caller (route, CLI, code)
  participant S as DbTokenService
  participant P as TokenProfilePolicy
  participant O as TokenOwnerResolver
  participant R as RoleSource
  participant G as AccessTokenGenerationProvider
  participant DB as rbac_access_tokens
  participant E as AuthnAudit
  C->>S: create(owner, opts, ctx)
  S->>P: allowedProfiles(owner) (only with a profile)
  S->>S: check kind, scope, roles, expiry, name
  S->>O: rowIdOf(owner)
  S->>R: rolesOf(owner) (only with roles and a RoleSource)
  S->>G: generate()
  G-->>S: { Plaintext, Hash }
  S->>DB: INSERT (Hash, never Plaintext)
  S->>E: publish token.create
  S-->>C: { ok: true, plaintext, token }
```

### List, `list(owner)`

1. `rowIdOf(owner)`; an unknown owner gets `[]`.
2. It answers every row of the owner with `RevokedAt` unset: live and expired tokens, never revoked ones.
3. Each row becomes a `TokenRecord`: the `Uuid` as `id`, never the row id, the hash or the plaintext.

Inside a tenant scope `list`, `revoke`, `rotate` and `update` act only on the tokens bound to that tenant (inside an all-tenants scope, on those bound to `'*'`); another tenant's token, or one bound to none, answers like an unknown one (`[]` entries, `false`, `not_found`). Outside any scope they act on all the owner's tokens. `revokeAllFor`, `revokeById` and `revokeByPlaintext` are never scoped.

### Revoke, `revoke(owner, id, ctx, { actor }?)`

1. It answers `false` for an empty or non-string `id` and for an unknown owner.
2. It finds the unrevoked row with that `Uuid` **and** that owner, so one owner cannot revoke another's token.
3. It sets `RevokedAt` to `ctx.now` with `WHERE RevokedAt IS NULL`. Of two concurrent revokes only one answers `true`.
4. It evicts the token from the [validation cache](#validation-cache) and [publishes its tag](../authn/16-credential-changes.md) on the message bus.
5. It publishes `token.revoke` with `{ token, kind }` and the optional `actor`, and answers `true`. The row stays until the [sweep](#sweep-deleteexpirednow).

### Rotate, `rotate(owner, id, ctx, { graceSeconds }?)`

Replaces the secret of a live token and keeps everything else: the `Uuid`, name, kind, roles, profile, scope and expiry.

1. `graceSeconds` defaults to `0`. It must be a whole number from `0` to `604800` (seven days), or the call throws `InvalidArgument` before it reads anything.
2. It finds the unrevoked, unexpired row with that `Uuid` **and** that owner. Anything else, including an unknown owner or a blank id, answers `{ ok: false, reason: 'not_found' }`, so a foreign token looks like an unknown one.
3. It mints a new secret and updates the row `WHERE Id = ? AND Token = <the hash it read> AND RevokedAt IS NULL`: `Token` becomes the new hash. With `graceSeconds > 0`, `PreviousToken` takes the old hash and `PreviousValidUntil` becomes `ctx.now + graceSeconds`; without, both are cleared. Of two racing rotations one wins and the other answers `not_found`, so no caller is left holding a secret that is already dead.
4. It evicts the token from the [validation cache](#validation-cache), publishes its tag on the message bus and publishes `token.rotate` with `{ token, kind, graceSeconds }`.
5. It answers `{ ok: true, plaintext, token }`. The plaintext is returned once.

While the grace lasts, `validate` accepts the old secret and answers the same token. The grace ends at `PreviousValidUntil` (the instant itself is already over), and the token's own expiry and a revoke end it earlier. A second rotation drops the previous secret the first one kept, so at most one old secret is ever in grace.

### Update, `update(owner, id, change, ctx)`

Narrows a live token. `change` has three optional fields; any other key is ignored.

| Field | Rule | Refusal |
| --- | --- | --- |
| `name` | 1 to 128 characters after trimming. | Throws `InvalidArgument`, like `create`. |
| `roles` | A non-empty list. For a token with roles, a subset of them. For a token without roles (which holds all its owner's), roles the owner holds, checked with the `RoleSource` when one is registered. An agent token takes no roles. | `invalid_scope` |
| `expiresAt` | A `Date` after `ctx.now` and not after the current expiry. | `invalid_expiry` |

1. It answers `not_found` for an unknown, foreign or revoked token, like `rotate`; an expired token can still be renamed.
2. It checks every field before it writes any: a refused field changes nothing, and an empty `change` answers the token without a write or an event.
3. It writes the changed columns `WHERE RevokedAt IS NULL`, evicts and publishes the token like `rotate`, and publishes `token.update` with `{ token, kind, fields }`, `fields` naming what changed.
4. It answers `{ ok: true, token }`.

The kind, profile, scope and secret never change here. To widen a token, create a new one.

### Revoke by plaintext, `revokeByPlaintext(raw, ctx)`

The holder of a leaked secret ends its token without a session. Behind `POST /auth/tokens/revoke`.

1. It answers `false` for an empty, non-string or over-long (more than the token size cap) secret.
2. It hashes the secret and reads the token and its owner through `TokenOwnerResolver.tokenByHash`. No match: `false`.
3. A match on the **previous** secret of a rotation (`rotate`, above) counts only until `PreviousValidUntil`, the same rule as `validate`. Inside the grace the old secret still proves possession, so the call revokes the token (the new secret stops too). After it, the old secret is not a credential: `false`, nothing changes.
4. It sets `RevokedAt` to `ctx.now` with `WHERE RevokedAt IS NULL`, so an already revoked token answers `false`. The owner's status does not matter: a banned owner's token is revoked too.
5. It evicts the token from the [validation cache](#validation-cache), publishes its tag on the message bus, and publishes `token.revoke` with `reason: 'self'`, `{ token, kind }` and the owner as `identity` (none when the owner is gone), then answers `true`.

It never throws for a bad secret and publishes nothing for a `false`.

### Revoke by id, `revokeById(id, ctx, { actor }?)`

The operator variant behind `authn:token-delete`.

1. It revokes the unrevoked row with that `Uuid`, whoever owns it, under the same conditional update, then evicts and publishes the token like `revoke`.
2. It looks the owner up with `TokenOwnerResolver.refOf`. A failing lookup is logged; the revocation stands and the event goes out without an `identity`.

### Revoke all, `revokeAllFor(owner, ctx, { actor }?)`

1. It sets `RevokedAt` on every unrevoked row of the owner, agent tokens acting for the owner included.
2. When it revoked any, it evicts every cached token of the owner and publishes the tag of the owner, `identityTag(owner)`, on the message bus.
3. It publishes one `token.revoke` with `{ count }` and answers the count. An unknown owner answers `0` and publishes nothing.

Password resets call it when `authn.local.reset.revokeTokens` is on (the default).

### Revoke a tenant's tokens, `revokeTenant(tenant, ctx, { actor }?)`

1. `tenant` must be a tenant id; `'*'` or anything else throws `InvalidArgument`.
2. It sets `RevokedAt` on every unrevoked row whose `Tenant` is `tenant`, whoever owns it.
3. When it revoked any, it evicts every cached token and publishes `authn:all` on the message bus: the cache tags tokens by owner and id, and a tenant's tokens span owners.
4. It publishes one `token.revoke` with `{ tenant, count }` and no `identity`, and answers the count.

The deletion of a tenant calls it through `@spinajs/tenancy/tokens` (part `tokens`), so no live token names a deleted
tenant.

### Validation cache

`validate` keeps each successful result in the cache `authn-token` of [`@spinajs/cache`](../cache/README.md), keyed by the token's SHA-256 digest, for `authn.token.cache.ttlSeconds` (10 s):

1. A hit runs no query and no `IdentityStore.status` read. The token's own `expiresAt` is still checked against `ctx.now`.
2. A miss reads the token row and its owner through `TokenOwnerResolver.tokenByHash` (one statement under the default resolver, which joins `users` and matches the current or the previous hash), then reads the status. A secret in grace is cached no longer than its grace.
3. `revoke`, `revokeById`, `revokeByPlaintext`, `revokeAllFor`, `rotate` and `update` evict in this process at once. Every [tag](../authn/16-credential-changes.md#tags) the message bus delivers evicts too: `authn:token:<id>` that token, `authn:identity:<type>:<id>` every token of that owner, agent tokens acting for it included, `authn:all` every entry. So does a gap of the bus.
4. A validation stores nothing when anything was invalidated while it was reading, so none that a revoke overtook is kept.
5. `touch` evicts the token, so the next request reads the new `lastUsedAt` and `TokenStrategy` does not stamp a cached token on every request.

Without a transport package the message bus reaches this process only: another process sees a revocation, a ban or a profile change within `ttlSeconds`. With [a transport](../authn/16-credential-changes.md#how-it-works) in both processes, a published change (a revocation, a ban through `@spinajs/users`) usually arrives within the delay of the transport; `ttlSeconds` stays the bound for one that does not arrive and for a change nothing publishes. `ttlSeconds: 0` turns the cache off.

A revocation made inside your own transaction (on the connection of the token tables) is published, and evicted from this process's cache again, after that transaction commits, the outermost one when transactions nest; a rolled-back one publishes nothing. When the publish fails after the commit, the revocation stays committed and `revoke` answers as usual: the error is logged by the logger `cache`, this process refuses the token at once, and another process keeps its cached result for at most `ttlSeconds`.

### Sweep, `deleteExpired(now)`

Housekeeping behind `authn:token-delete-expired`.

1. `now` must be a valid `Date`, or it throws `InvalidOperation`.
2. One `DELETE` removes the rows with `ExpiresAt <= now`, the rows without `ExpiresAt` and the revoked rows.
3. It answers the number of deleted rows.

Run the sweep in a quiet hour, for example every night, so that one run stays small. On MySQL in its default isolation level the statement locks every row it reads, live tokens too: until it ends, a request that is due to write the last use of its token waits.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `authn.token.maxTtlDays` | `integer` | `90` | `>= 1` | Longest expiry of any token, from `ctx.now`. Read at each `create`. |
| `authn.token.agentMaxTtlMinutes` | `integer` | `1440` | `>= 1` | Longest expiry of an agent token. The `maxTtlDays` cap still applies. |
| `authn.token.prefix` | `string` | `'spt_'` | non-empty | Prefix every minted token must carry; checked after generation. See [Token generation](07-token-generation.md). |
| `authn.token.length` | `integer` | `32` | `>= 32` | Random bytes per token; checked against the minted plaintext. |
| `authn.token.defaultTtlDays` | `integer` | `30` | `>= 1` | Not read by `DbTokenService`, which never fills in an expiry. The CLI uses it; see [CLI commands](06-cli-commands.md). |
| `authn.token.cache.ttlSeconds` | `integer` | `10` | `0` to `300` | Seconds a successful validation is served from memory. `0` turns the [validation cache](#validation-cache) off. |
| `cache.caches.authn-token.maxEntries` | `integer` | `10000` | `>= 0` | Cached validations held at most; the least recently used goes first. The other keys of a [named cache](../cache/README.md#configuration) work too, except `store`: with anything but `MemoryCacheStore` the service does not start, because accepted tokens stay in the memory of the process. |

The schemas of `@spinajs/authn` (`prefix`, `headerName`) and of this package (the other keys) fill in the defaults of `authn.token`; the package config file repeats only `authn.token.generation.service`, and lists the cache `authn-token`. An application or a test that does not load the config files of the packages lists that cache itself.

```ts
authn: {
  token: { maxTtlDays: 90, agentMaxTtlMinutes: 1440, prefix: 'spt_', length: 32 },
}
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Token service | `TokenService` (`@spinajs/authn/contracts`); singleton; `@Injectable(TokenService)` when the package loads | `DbTokenService` | none shipped | Subclass `DbTokenService` and register it with `@Injectable(TokenService)` after the import; a single resolve takes the last registration. |
| Owner mapping | `TokenOwnerResolver`; `@Autoinject` property `Owners` of `DbTokenService` and `TokenValidator`, checked | `UsersTableTokenOwnerResolver` | none | See [Token owner resolver](08-token-owner-resolver.md). |
| Profile policy | `TokenProfilePolicy`; `@Autoinject` property `Profiles` of `DbTokenService` and `TokenValidator`, checked; asked by `create` and by `validate` | `NoTokenProfilesPolicy` | none | See [Token profile policy](09-token-profile-policy.md). |
| Owner status | `IdentityStore` (`@spinajs/authn/contracts`); asked through `IdentityStatusCheck.ownerRefusal` of `@spinajs/authn` (property `Status` of `TokenValidator`) | none in this package | `@spinajs/users`' `UserIdentityStore` | Register one before `TokenService` is resolved; without it resolving `DbTokenService` fails. |
| Role check at create | `RoleSource` (`@spinajs/authn/contracts`); optional `@Autoinject` property `Roles` of `TokenLimits`, set only when one is registered when `DbTokenService` is resolved | none in this package | `@spinajs/users`' `RbacRoleSource` | `DI.register(Mine).as(RoleSource)` before `TokenService` is first resolved. |
| Token algorithm | `AccessTokenGenerationProvider`, by the class name in `authn.token.generation.service`; `@AutoinjectService` property `Generator` of `DbTokenService` and `TokenValidator` | `SecureRandomTokenProvider` | none | See [Token generation](07-token-generation.md). |
| Action hooks | `Hooks` (`@spinajs/hooks`); `@Autoinject` property `Hooks` | `DefaultHooks` | none | Register an `ActionHook` for the `authn.token.*` actions; see [Action hooks](10-action-hooks.md). |
| Audit | `AuthnAudit` (`@spinajs/authn/audit`); `@Autoinject` property `Audit`, delivering to every `AuthnEventListener` | none in this package | `AuthnAuditRecorder` of `@spinajs/audit-authn` | Register a listener with `@Injectable(AuthnEventListener)`. |
| ORM | `Orm`; `@Autoinject` property `Orm` | `@spinajs/orm` | none | Resolving the service resolves the `Orm`, so a CLI run that builds only this service can query `rbac_access_tokens`. A migration's `data()` can use the service: it runs once the `Orm` has resolved. `up()` cannot. |

A `TokenService` that does not extend `DbTokenService` implements every method of the contract, also the four that no route calls: `touch` (used by `TokenStrategy`), `revokeById` (used by `authn:token-delete`), `deleteExpired` (used by `authn:token-delete-expired`) and `revokeTenant` (used by the deletion of a tenant). When it binds no token to a tenant, `revokeTenant` rejects, so the deletion of a tenant stops instead of leaving live tokens behind.

### Token service: custom implementation

Extend `DbTokenService` when you need a side effect around a contract method, such as notifying the owner. Override the method, call `super`, and keep its result. `publish` is protected and can be overridden too.

`validate` lives in `TokenValidator`, which `DbTokenService` injects (property `Validator`).

The rules on name, kind, roles, scope and expiry live in `TokenLimits`, which `DbTokenService` injects (property `Limits`). To change one, extend `TokenLimits`, override the method (`granted`, `changeRefusal` or `ownerHolds`) and register the class with `@Injectable(TokenLimits)`.

```ts sample
import { DbTokenService } from '@spinajs/authn-token';
import { TokenService } from '@spinajs/authn/contracts';
import type { AuthnContext, IdentityRef, TokenCreateOptions, TokenCreateResult } from '@spinajs/authn/contracts';
import { Injectable } from '@spinajs/di';

/** Tells the owner by mail whenever a token is minted for their account. */
@Injectable(TokenService)
export class NotifyingTokenService extends DbTokenService {
  public async create(owner: IdentityRef, opts: TokenCreateOptions, ctx: AuthnContext): Promise<TokenCreateResult> {
    const result = await super.create(owner, opts, ctx);
    if (result.ok) {
      await this.notifyOwner(owner, result.token.name, result.token.expiresAt);
    }
    return result;
  }

  protected async notifyOwner(owner: IdentityRef, name: string, expiresAt: Date): Promise<void> {
    // Send the mail through your mailer here; never include the plaintext.
    console.info(`token "${name}" created for ${owner.id}, expires ${expiresAt.toISOString()}`);
  }
}
```

The collaborators are `@Autoinject` properties of `DbTokenService`, so the subclass inherits them and needs no constructor. A test registers its doubles in an isolated child container and resolves the service there; see [Replace dependencies in tests](../di/recipes/07-replace-dependencies-in-tests.md).

## Important behaviour

- **Plaintext once.** Only the SHA-256 hex digest is stored, in a column hidden from `dehydrate()`. `TokenRecord`, events and logs never carry the plaintext or the hash.
- **Expiry is mandatory.** There is no "never expires" token; `expiresAt` is required by the type and checked at run time.
- **Refusals vs throws.** A bad kind, scope, role, profile or expiry is a result (`invalid_scope`, `invalid_expiry`). A bad name (`InvalidArgument`), an unknown owner or an invalid `ctx.now` (`InvalidOperation`), a generator that breaks the token format (`UnexpectedServerError`) or a database error throws. A refusal by an action hook throws `ActionRefused`, a failed hook `ActionHookFailed`.
- **Events undo only a creation.** `token.create`, `token.revoke`, `token.rotate` and `token.update` are published after the row is written. `AuthnAudit` runs the listeners concurrently, each bounded by `authn.audit.listenerTimeoutMs`; a listener that fails or times out is logged, and the caller still gets the plaintext or `true`. Only a [blocking](../authn/06-audit-events.md#blocking-listeners) listener that fails a success event makes the call reject with `AuthnListenerFailed`, after the row is written; a stopped `token.create` also revokes the token it created, since nobody received its plaintext, and a revocation that fails is logged without replacing the 503. A create, rotate or update refused by its own checks and a failed revoke (`revokeByPlaintext` included) publish nothing. A refusal by an action hook publishes the method's event with outcome `failure` and the reason `hook:<code>` or `hook_error`.
- **Status within the ttl.** A cached validation does not re-read the owner's status. A ban through `@spinajs/users` revokes the owner's tokens, which evicts them; any other status change counts once the entry is older than `authn.token.cache.ttlSeconds`, or at once when your code [publishes the tag of the identity](../authn/16-credential-changes.md#make-every-process-read-an-identity-again).
- **Revocation keeps the row.** `revoke`, `revokeAllFor` and `revokeTenant` only set `RevokedAt`; `deleteExpired` removes the row later.
- **`service` tokens.** In this package a `service` token behaves like a `pat`; the kind is stored and reported. Both belong to a user owner under the default resolver.
- **Rotation.** `rotate` swaps the secret in place. For a deployment that cannot change the secret everywhere at once, rotate with a `graceSeconds` long enough to roll it out; both secrets work until then. Rotating keeps the token's id, so audit and the token list stay continuous.
- **Narrowing only.** `update` can shorten a token's life and its roles, never lengthen or widen them; a leaked token's damage can be cut without minting a new one.

## Best practices

- Pass `ctx.now` from one clock read per request; `create` stores `CreatedAt` and checks the expiry against it, not against the database.
- Prefer a short `graceSeconds` (minutes), and `0` when the old secret may have leaked: the old secret works for the whole grace.
- Pass an `actor` to `revoke` and `revokeAllFor` when someone other than the owner acts (an admin, a job), so the audit tells them apart. The CLI uses `{ type: 'system', id: 'cli' }`.
- Schedule `authn:token-delete-expired`; expired and revoked rows are refused on use but stay in the table until swept.
- Keep `maxTtlDays` short for `pat` tokens and issue `agent` tokens per task; see [Token roles, scopes and agent tokens](03-token-scopes.md).

## Patterns and antipatterns

```ts
// Don't: the plaintext ends up in log files or a remote log store.
const result = await tokens.create(owner, opts, ctx);
if (result.ok) log.info(`created ${result.plaintext}`);

// Do: hand the plaintext to the caller once, log only the token id.
if (result.ok) {
  log.info({ tokenId: result.token.id }, 'token created');
  return result.plaintext;
}
```

```ts
// Don't: revoke() is owner-bound; an admin passing their own identity revokes nothing.
await tokens.revoke(adminIdentity, tokenId, ctx);

// Do: pass the token's owner, and the admin as the actor.
await tokens.revoke(ownerIdentity, tokenId, ctx, { actor: { type: 'user', id: adminIdentity.id } });
```

## Examples

### Revoke every token of a user who left the company

```ts sample
import { TokenService } from '@spinajs/authn/contracts';
import { DI } from '@spinajs/di';

/** Ends all API and agent tokens of the user; the HR job is recorded as the actor. */
export async function offboard(userUuid: string): Promise<number> {
  const tokens = await DI.resolve(TokenService);
  return await tokens.revokeAllFor(
    { type: 'user', id: userUuid },
    { now: new Date(), purpose: 'request' },
    { actor: { type: 'system', id: 'hr-offboarding' } },
  );
}
```

### List a user's tokens that expire within a week

```ts sample
import { TokenService } from '@spinajs/authn/contracts';
import type { TokenRecord } from '@spinajs/authn/contracts';
import { DI } from '@spinajs/di';

const WEEK_MS = 7 * 86_400_000;

/** The live tokens a reminder mail should mention; expired ones are listed too, so they are filtered out. */
export async function expiringSoon(userUuid: string, now = new Date()): Promise<TokenRecord[]> {
  const tokens = await DI.resolve(TokenService);
  const all = await tokens.list({ type: 'user', id: userUuid });
  return all.filter((t) => t.expiresAt > now && t.expiresAt.getTime() - now.getTime() <= WEEK_MS);
}
```

## Related

- [API token authentication](02-token-authentication.md): how `validate` and `TokenStrategy` use the stored rows.
- [Token roles, scopes and agent tokens](03-token-scopes.md): what `roles`, `scope`, `profile` and `kind` do.
- [Token storage and migrations](05-token-storage.md): the table the service writes.
- [`@spinajs/authn` audit events](../authn/06-audit-events.md): the listeners that receive `token.create`, `token.revoke`, `token.rotate` and `token.update`.
- [`@spinajs/authn-http`](../authn-http/README.md): `POST /user/tokens` and `POST /user/tokens/:uuid/rotate` (fresh auth required), `PATCH /user/tokens/:uuid` and `DELETE /user/tokens/:uuid` over this service, and `POST /auth/tokens/revoke`, which needs no session.
