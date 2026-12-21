# Provider token store

`DbProviderTokenStore` keeps the OAuth tokens an external provider issued to an identity: one row per identity and provider in `authn_provider_token`, with the refresh token and the access token encrypted at rest. It fills the `ProviderTokenStore` port of `@spinajs/authn`, so code that calls a provider's API on behalf of a user (Microsoft Graph, Google APIs) can read a token, refresh it and store the new one.

## Where it runs

| Caller | What it calls |
| --- | --- |
| A login or consent flow that asked the provider for offline access | `save`: the tokens, the subject they were issued for and the granted scopes. |
| Code that calls the provider's API | `get`, then `saveIf` with the version it read after a refresh, `dropAccessToken` when the provider refused the access token, `markRevoked` when it refused the refresh token. |
| Unlink, ban, deactivation, deletion, disconnect | `remove`, through `removeProviderTokens` of `@spinajs/authn`, which also publishes the `provider-token.remove` audit event. |

## How it works

Importing `@spinajs/authn-orm` registers `DbProviderTokenStore` as `ProviderTokenStore`, per child container, together with the model `AuthnProviderToken` and the migration `AuthnProviderToken_2026_12_19_00_00_00`. `npx spinajs migrate-up` creates the table.

### Encryption

Each token is encrypted with AES-256-GCM through the package's `CipherKeyRing` (see [The cipher key ring](05-mfa-store.md#the-cipher-key-ring)) under the current key of `authn.providerTokens.encryptionKey`. The cipher text is `v1.<iv>.<tag>.<ct>` and the row stores the key's id in `key_id`. The additional data binds a text to its row and column: `<identity>|ptok:<provider>:access` for the access token, `<identity>|ptok:<provider>:refresh` for the refresh token. A cipher text copied into another row, another provider or the other column does not decrypt.

The subject, the scopes, the expiry and the revocation are stored in clear: they are not credentials, and a use needs them to decide whether the tokens are still usable.

### Versions and compare-and-set

Every write sets a new `version`, and the record carries it. `saveIf`, `markRevoked` and `dropAccessToken` write only while the row still has the version the caller read: one conditional `UPDATE`, no transaction. Of two processes that refresh the same token at once, exactly one `saveIf` succeeds; the other gets `null` and reads the row again.

A version never repeats for one identity and provider, also across `remove`. Removal deletes the row (there is no tombstone), so a new row cannot continue from the old version: `save` starts a new row at a random integer between 1 and 2^30 (`node:crypto` `randomInt`). A conditional write that still holds a version read before the `remove` then matches the new row only by a one-in-a-billion chance. Each later write adds 1; the `int` column holds about a billion more writes on one row.

`save` inserts the row, or replaces it with a conditional update on the version it just read, and clears a revocation. It retries when another writer inserted, changed or removed the row in between, and throws `UnexpectedServerError` after 8 tries.

### A token that does not decrypt

When a token cannot be decrypted, because its key is no longer configured or because the row was changed, `get` reads that token as `null` and returns the rest of the record (subject, scopes, revocation). It does not throw. It logs a warning on the `authn-orm` logger naming the provider, the token kind and the key id; neither the cipher's error message nor any part of the cipher text reaches the log, the caller or an audit event. A use then finds no usable grant and asks the user for consent again (`ConsentRequired`); the next login or consent replaces the row with `save`, and `remove` deletes it.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `authn.providerTokens.encryptionKey.secret` | `string \| null` | unset | 32 bytes as 64 hex characters, base64 or base64url | The key new rows are encrypted under. Give a reference the configuration resolves, never an inline value. |
| `authn.providerTokens.encryptionKey.previous` | `string[]` | unset | as `secret` | Earlier keys, so rows written under them still decrypt after a rotation. |

The key belongs to the `@spinajs/authn` schema. Use a key of its own, not the MFA key:

```ts
authn: {
  providerTokens: {
    encryptionKey: { secret: 'env://AUTHN_PROVIDER_TOKEN_KEY' },
  },
},
```

Without `secret` the store fails on first use (`save`, `saveIf` or `get`) with `InvalidOption` "authn.providerTokens.encryptionKey.secret is not set". `remove`, `markRevoked` and `dropAccessToken` need no key.

## Schema

### `authn_provider_token`

| Column | Type | Meaning |
| --- | --- | --- |
| `identity` | `varchar(100)`, primary key part | `<type>:<id>` of the owner. |
| `provider` | `varchar(64)`, primary key part | The `authn.oidc.providers` key. |
| `subject` | `varchar(255)` | The external subject the tokens were issued for. |
| `access_enc` | `text`, nullable | Cipher text of the access token. |
| `access_expires_at` | `datetime`, nullable | Expiry of the access token. |
| `refresh_enc` | `text`, nullable | Cipher text of the refresh token. |
| `key_id` | `varchar(32)` | Id of the key both tokens are encrypted under. |
| `scopes` | `text` | Granted scopes, separated by a space; empty for none. |
| `revoked_at` | `datetime`, nullable | Set by `markRevoked`; cleared by `save`. |
| `revoked_reason` | `varchar(64)`, nullable | The reason `markRevoked` got, for example `invalid_grant`. |
| `version` | `int` | Raised by every write; see [Versions and compare-and-set](#versions-and-compare-and-set). |
| `created_at` | `datetime` | Time the row was inserted. |
| `updated_at` | `datetime` | Time of the last write. |

`AuthnProviderToken_2026_12_19_00_00_00` creates the table; its `down()` drops it.

## Rotating the key

1. Put the new key in `secret` and move the old one to `previous`. Deploy the change to every process that reads the table.
2. Rows are re-encrypted under the new key whenever they are written (login, consent, refresh). Wait at least one refresh-token lifetime of the provider (Entra: 90 days), or until this query answers 0:

   ```sql
   SELECT COUNT(*) FROM authn_provider_token WHERE key_id = '<old id>'
   ```

3. Only then remove the old key from `previous`.

A row whose key is gone is not an error: its tokens read as absent, the store logs a warning naming the provider and the key id, the user is asked for consent again (`ConsentRequired`), and the next login or consent replaces the row.

## Retention

A revoked row, and a row nobody uses, stays in the table, with its subject and scope names, until unlink, ban, deactivation, deletion or disconnect removes it. There is no sweep of such rows yet.

## Important behaviour

- `get` returns a frozen record. It reads the row with one `SELECT` and decrypts in Node.
- `save` and `saveIf` return what they wrote without reading the row back, with the dates at millisecond precision. On MySQL (whole seconds) and MSSQL (about 3 ms) a later `get` can read a slightly different `updatedAt` and `accessTokenExpiresAt`; compare versions, not dates.
- The store holds the input rules of the `ProviderTokenStore` contract (see [`@spinajs/authn`](../authn/02-contracts-and-packages.md#stored-provider-tokens)) and refuses anything else with `InvalidArgument` before it touches the table: a provider of 1 to 64 characters without `|`, which separates identity and purpose in the cipher's additional data (every method); a subject of 1 to 255 characters; tokens that are `null` or non-empty; scopes that are non-empty and hold no white space, since the column joins them with a space; a `markRevoked` reason of 1 to 64 characters. The messages name the store, never the cipher.
- Two storage limits of every authn-orm store apply as well and are not part of the contract: an identity key (`<type>:<id>`) over 100 characters and an `accessTokenExpiresAt` outside the years 1000 to 9999 throw `InvalidArgument`. See [Models and schema](07-models-and-schema.md#identity-keys-and-time-helpers).
- On MySQL and MSSQL the default collations ignore case, and some also accents or trailing spaces. `get` checks identity and provider exactly in Node, but `saveIf`, `markRevoked`, `dropAccessToken` and `remove` match by the collation; give the key columns a binary collation there. `save` finds a row whose identity or provider the database collation treats as equal to its own (letter case, accents, trailing spaces) and throws `InvalidOperation` saying so, instead of retrying an insert the primary key refuses.
- `save` inside your own `transaction()` on PostgreSQL: when a parallel call inserts the same new row first, the insert fails, which aborts your transaction, and the retry fails with "current transaction is aborted". The error reaches you and your transaction rolls back. This race happens only on the first save of a row; outside a transaction the retry reads and updates the other call's row.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Provider token store | `ProviderTokenStore` (`@spinajs/authn/contracts`), per child container | `DbProviderTokenStore` | `MemoryProviderTokenStore` of `@spinajs/authn-testing`, for tests | Register another class with `@Injectable(ProviderTokenStore)` after this package is imported. Check it with `runProviderTokenStoreConformance` of `@spinajs/authn-testing`. |

## Examples

### Remove a user's stored provider tokens

Prefer `removeProviderTokens` of `@spinajs/authn` where an audit event is wanted; the store itself publishes none.

```ts sample
import '@spinajs/authn-orm';
import { ProviderTokenStore } from '@spinajs/authn/contracts';
import { DI } from '@spinajs/di';

/** Deletes the tokens of every provider of the user; returns how many rows went. */
export async function forgetProviderTokens(userUuid: string): Promise<number> {
  const store = await DI.resolve(ProviderTokenStore);
  return await store.remove({ type: 'user', id: userUuid });
}
```

## Related

- [MFA store](05-mfa-store.md#the-cipher-key-ring): the cipher and the key ring this store encrypts with.
- [Models and schema](07-models-and-schema.md): the other tables, identity keys and driver support.
- [`@spinajs/authn`](../authn/README.md): the `ProviderTokenStore` port and `removeProviderTokens`.
