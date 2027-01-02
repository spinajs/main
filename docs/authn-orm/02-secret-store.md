# Single-use secrets

`DbSecretStore` is the `SecretStore` of `@spinajs/authn`. It issues random secrets for password resets, invites, email confirmation and key challenges, and redeems each one once. It also stores short secrets the caller chooses, such as the 6 digits of an emailed code. Only a SHA-256 hash is stored, never the secret.

## Where it runs in the authn flow

Callers resolve the `SecretStore` port of `@spinajs/authn`; this package registers `DbSecretStore` under it.

| Caller | Purpose | When it calls |
| --- | --- | --- |
| `LocalPasswordResetService` ([`@spinajs/authn-local`](../authn-local/README.md)) | `reset`, `invite` | `issue` right before the reset or invite mail goes out, or when `inviteLink()` makes an invitation link; `redeemReset` always runs two `redeem` calls, `reset` then `invite`, on a throwaway identity where none is due, so the timing does not tell a pending invite from a missing login. |
| `EmailCodes` ([`@spinajs/authn-local`](../authn-local/15-email-codes.md)) | `email-code`, `email-code-try-1` to `-5` | `issue` with a chosen `value` when the code mail is delivered; six `redeem` calls for every code a user enters. |
| `KeyRegistry` ([`@spinajs/authn-keys`](../authn-keys/README.md)) | `key-challenge:<rid>` | `issue` when a client requests a register or login challenge; `redeem` when the signed challenge comes back. |
| Key challenge strategy ([`@spinajs/authn-keys`](../authn-keys/README.md)) | `key-challenge:<rid>` | Login step 3 of [How a login runs](../authn/01-authentication-flow.md): `redeem` after the signature over the challenge verifies. |

## How it works

### Issue, `issue(identity, purpose, ttlSeconds, value?)`

1. `identityKey(identity)` builds the `identity` column value, `<type>:<id>`. A type that is empty or contains `:`, or a key longer than 100 characters, throws `InvalidArgument`.
2. The store checks `purpose` (a non-empty string of at most 32 characters) and `ttlSeconds` (a finite number above 0). A bad value throws `InvalidArgument`. So does a `value` that is not a non-empty string of at most 1024 characters.
3. It takes "now" from the Node clock and, on every 64th `issue` or `redeem` call of the instance, runs `purge()` first. The store injects the `Orm`, so the models are bound by the time it runs.
4. It makes the raw secret: 32 random bytes as base64url, 43 characters. With `value` the raw secret is that string instead: the [email code](../authn-local/15-email-codes.md) issues its 6 digits this way. It is single use like any other secret, but it can be guessed, so the caller must limit the attempts itself.
5. `AuthnSecret.destroy()` deletes the identity's rows of that purpose, so a new secret replaces the older ones.
6. `AuthnSecret.insert()` writes a row with a random UUID `id`, the `secret_hash` [described below](#what-is-hashed), `expires_at` = now + `ttlSeconds`, and `used_at` `NULL`.
7. It resolves with the raw secret. Nothing stores it.

### What is hashed

| Secret | `secret_hash` |
| --- | --- |
| Random (no `value`) | Hex SHA-256 of the raw secret. |
| Chosen (`value`) | Hex SHA-256 of a fixed label, the `identity` column value, the purpose and the value. |

`secret_hash` has a unique index. Random secrets never repeat, but chosen values do: two users can hold the same 6-digit code at the same time. With the identity and the purpose in the hash, each of them has a row of its own.

The hash protects a random secret, which nobody can guess. It protects a 6-digit code very little: someone who can read `authn_secret` finds the code by hashing the million possible ones, and the identity and purpose they need are in the same row. What protects a short value is its short lifetime, its single use and the limit on attempts.

### Redeem, `redeem(identity, purpose, raw)`

1. The identity and purpose are checked as in issue; a bad one throws `InvalidArgument`. A `raw` that is not a non-empty string of at most 1024 characters resolves `false` with no query.
2. The store cannot tell whether `raw` was random or chosen, so one query selects unused rows whose `secret_hash` is either of the two hashes of `raw`, with that `identity` and `purpose`.
3. It keeps only a row whose `identity` and `purpose` equal the input exactly in Node. No row, or an `expires_at` already past, resolves `false`.
4. `AuthnSecret.update({ used_at: now })` runs where `id` matches, `used_at IS NULL` and `expires_at > now`. It resolves `true` only when that statement changed one row.

### Purge, `purge(now?)`

1. `purge(now = new Date())` selects up to 500 ids of rows that are used or expired, ordered by `id`.
2. It deletes those ids under the same condition and resolves with the number deleted.

## Configuration

`DbSecretStore` reads no key. Callers pass the lifetime; these keys of `@spinajs/authn-local` set it for its secrets:

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `authn.local.reset.ttlSeconds` | `number` | `3600` | integer ≥ 1 | `ttlSeconds` of a password-reset secret. |
| `authn.local.invite.ttlSeconds` | `number` | `900` | integer ≥ 1 | `ttlSeconds` of an invite secret. |
| `authn.local.emailCode.ttlSeconds` | `number` | `600` | integer ≥ 1 | `ttlSeconds` of an emailed code and of its attempt tickets. |

See [`@spinajs/authn` Config](../authn/13-configuration-and-boot-checks.md) for the rest of `authn.local.*`.

## Schema

### `authn_secret`

| Column | Type | Meaning |
| --- | --- | --- |
| `id` | `varchar(36)`, primary key | Random UUID. |
| `identity` | `varchar(100)` | `<type>:<id>` of the owner. |
| `purpose` | `varchar(32)` | `reset`, `invite` or another caller-chosen name. |
| `secret_hash` | `varchar(64)`, unique index `authn_secret_hash` | See [What is hashed](#what-is-hashed). |
| `expires_at` | `datetime` | The secret redeems only before this time. |
| `used_at` | `datetime`, nullable | Set by the one successful `redeem`. |
| `created_at` | `datetime` | Time of `issue`. |

Index `authn_secret_owner` covers `(identity, purpose)`.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Secret store | `SecretStore`, per child container; also registered as `DbSecretStore` | `DbSecretStore` | `MemorySecretStore` (`@spinajs/authn-testing`) | Register your class under `SecretStore` after this package is imported: a single resolve takes the last registration. Subclass `DbSecretStore` to keep the storage. |

`DbSecretStore` has the public `issue`, `redeem` and `purge`. Its protected `liveInNode(expiresAt, nowMs)` is marked `@internal`: an early exit before the claim, which decides in SQL.

### Secret store: custom implementation

Subclass `DbSecretStore`, override `issue` or `redeem`, call `super`, and register the subclass under `SecretStore` with `@Injectable(SecretStore)`.

```ts sample
import { DbSecretStore } from '@spinajs/authn-orm';
import { SecretStore } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { Injectable, PerChildInstance } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';

const KNOWN_PURPOSES = new Set(['reset', 'invite', 'email-confirm']);

/** Refuses a purpose the app does not know, so a typo cannot issue a secret nobody redeems. */
@PerChildInstance()
@Injectable(SecretStore)
export class KnownPurposeSecretStore extends DbSecretStore {
  public override async issue(identity: IdentityRef, purpose: string, ttlSeconds: number, value?: string): Promise<string> {
    if (!KNOWN_PURPOSES.has(purpose)) {
      throw new InvalidArgument(`unknown secret purpose "${purpose}"`);
    }
    return super.issue(identity, purpose, ttlSeconds, value);
  }
}
```

## Important behaviour

- A random secret has 256 bits and is returned once. The table holds only a hash, and the lookup is by hash, so no stored value is compared with the input in Node.
- A chosen `value` is only as strong as the caller makes it. Its hash does not keep a short one from someone who can read the table.
- `redeem` is single use: of parallel calls with one secret, exactly one resolves `true`.
- `redeem` resolves `false` for a wrong, expired, redeemed or other-purpose secret, and for another identity's secret.
- `issue` deletes and then inserts without a transaction. Two parallel `issue` calls for one identity and purpose can both leave a live row. With the same `value` they leave one row, and both calls resolve; the database log may show the refused insert.
- Time comes from the Node clock at call time; SQL `now()` is never used.
- Expired and used rows stay until a purge. The purge runs on every 64th `issue` or `redeem` of the instance and deletes at most 500 rows.
- On MySQL and MSSQL the default collations ignore case. `redeem` therefore checks identity and purpose for exact equality in Node, but the delete in `issue` still matches by the collation.
- Values are never truncated: a purpose of more than 32 characters (code points) or an identity key of more than 100 throws.

## Best practices

- Read the purpose names from one constant shared by the issuing and the redeeming code: `redeem` with another purpose resolves `false`.
- Call `purge()` in a loop from a maintenance job when secrets are issued rarely; each call deletes at most 500 rows.
- Pass `raw` to `redeem` exactly as `issue` returned it: the store hashes it as given, so trimmed or re-encoded input resolves `false`.

## Patterns and antipatterns

```ts
// Don't: the store keeps only the hash; this log line is the only copy of a usable secret
const raw = await secrets.issue(user, 'reset', 3600);
log.info(`issued reset secret ${raw}`);

// Do: hand the raw secret to the mail and nowhere else (the one exception is authn-local's inviteLink(), which answers it once)
const raw = await secrets.issue(user, 'reset', 3600);
await mailer.sendResetLink(user, raw);
```

## Examples

### Confirm a new email address

```ts sample
import { SecretStore } from '@spinajs/authn/contracts';
import { DI } from '@spinajs/di';

const PURPOSE = 'email-confirm';

/** The link in the confirmation mail carries the returned value. */
export async function startEmailConfirmation(userUuid: string): Promise<string> {
  const secrets = await DI.resolve(SecretStore);
  return await secrets.issue({ type: 'user', id: userUuid }, PURPOSE, 24 * 3600);
}

export async function confirmEmail(userUuid: string, rawFromLink: string): Promise<boolean> {
  const secrets = await DI.resolve(SecretStore);
  return await secrets.redeem({ type: 'user', id: userUuid }, PURPOSE, rawFromLink);
}
```

### Purge spent secrets from a nightly job

```ts sample
import { DbSecretStore } from '@spinajs/authn-orm';
import { DI } from '@spinajs/di';

export async function purgeSpentSecrets(): Promise<number> {
  const secrets = await DI.resolve(DbSecretStore);
  let removed = 0;
  for (let batch = await secrets.purge(); batch > 0; batch = await secrets.purge()) {
    removed += batch;
  }
  return removed;
}
```

## Related

- [`@spinajs/authn` Local password](../authn-local/README.md): reset and invite, the main callers of this store.
- [`@spinajs/authn-local`](../authn-local/README.md): `LocalPasswordResetService`, which issues and redeems reset and invite secrets.
- [`@spinajs/authn-keys`](../authn-keys/README.md): key challenges, issued and redeemed through `SecretStore`.
- [Authentication internals: store ports](../authn/02-contracts-and-packages.md): `SecretStore` among the other ports.
- [Models and schema](07-models-and-schema.md#authn_secret): the `AuthnSecret` model and the `default` connection.
