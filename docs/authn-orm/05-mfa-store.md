# MFA store

`DbMfaStore` keeps the MFA enrolments of identities in `authn_mfa` and their recovery codes in `authn_recovery_code`. It stores cipher text it is given, decides replay and single use in SQL, and never encrypts or decrypts. `TotpMfaStep` of `@spinajs/authn-totp` uses it as its `MfaSecretStore`; this package's `DbMfaEnrolments` and `DbMfaEnrolmentMarks` build on it.

## Where it runs in the authn flow

`DbMfaStore`, two classes over it and `DbRecoveryCodeStore` fill ports of `@spinajs/authn`:

| Class | Port | Caller | When it calls |
| --- | --- | --- | --- |
| `DbMfaStore` | `MfaSecretStore` | `TotpMfaStep` of [`@spinajs/authn-totp`](../authn-totp/README.md), also on behalf of `TotpService` | `completeMfa`, on the pending session that login step 7 of [How a login runs](../authn/01-authentication-flow.md) issued: `get` and `acceptStep` verify a TOTP code. Enrolment: `get`, `put`, `acceptStep`, `confirm` with the cipher text the code was checked against. Disabling and admin reset: `remove`. |
| `DbMfaEnrolments` (this package) | `MfaEnrolments` | `DefaultMfaPolicy` and `authn:check-config` ([`@spinajs/authn`](../authn/04-mfa-policy-and-steps.md)) | Login step 6: when the identity is enrolled in no listed step, `stepsOf` reports confirmed steps that `authn.mfa.steps` does not list. |
| `DbMfaEnrolmentMarks` (this package) | `MfaEnrolmentMarks` | `EmailCodeMfaStep` ([`@spinajs/authn-local`](../authn-local/15-email-codes.md)) | `has` reads a confirmed row; `mark` calls `put` with a placeholder and confirms that placeholder, so exactly one caller marks; `unmark` calls `remove`. The row holds no secret: `secret_enc` is `mark` and `key_id` is `none`. |
| `DbRecoveryCodeStore` (this package) | `RecoveryCodeStore` | `TotpMfaStep` of [`@spinajs/authn-totp`](../authn-totp/04-recovery-codes.md) and `WebAuthnMfaStep` of [`@spinajs/authn-webauthn`](../authn-webauthn/04-second-factor.md) | `issue` at the confirmation and for new codes, `redeem` for a recovery code in `completeMfa`, `remove` when the step is turned off. |

## How it works

Every method first builds the identity key with `identityKey(id)` (`<type>:<id>`, at most 100 characters) and checks the step name (1 to 32 characters). A bad value throws `InvalidArgument`. The store injects the `Orm`, so resolving it binds the models before any method runs.

### Enrol, `put()`

1. `put(id, step, secretEnc, keyId)` checks `secretEnc` (non-empty) and `keyId` (1 to 32 characters) and takes "now" from the Node clock.
2. It inserts an unconfirmed row: `confirmed_at` and `last_step` `NULL`, `secret_hash` the hex SHA-256 of `secretEnc`, `created_at` now, and resolves `true`.
3. On a duplicate `(identity, step)` (`UniqueViolation`) it updates the row to the same unconfirmed values where `confirmed_at IS NULL`, and resolves `true` when a row changed.
4. When no row changed and the row is confirmed, it resolves `false` and changes nothing. A row deleted in between sends it back to step 2, up to 8 times; then it throws `UnexpectedServerError`.

### Confirm, `confirm(id, step, expectedSecretEnc)`

1. One `UPDATE` sets `confirmed_at` to now where `confirmed_at IS NULL` and `secret_hash` equals the hex SHA-256 of `expectedSecretEnc`. An empty `expectedSecretEnc` throws `InvalidArgument`.
2. It resolves `true` when it changed the row: for exactly one of parallel confirmations, and never for a row that is confirmed or holds another cipher text.
3. Comparing the hex hash keeps the match exact on every driver without casting the `text` column: SQL Server cannot compare `text` with `=`, and MySQL compares it case-blind by default.

### Accept a code, `acceptStep(id, step, timeStep)`

1. `timeStep` must be an integer from 0 to `Number.MAX_SAFE_INTEGER`; anything else throws `InvalidArgument`.
2. One `UPDATE` sets `last_step = timeStep` where `last_step` is `NULL` or lower.
3. It resolves `true` once per time step. A step at or below the last accepted one, or a missing enrolment, resolves `false`.

### Read and remove

1. `get(id, step)` resolves with a frozen `MfaRecord` (`secretEnc`, `keyId`, `confirmedAt`, `lastStep`, `createdAt`), or `null`. It keeps only a row whose identity and step equal the input exactly.
2. `confirmedSteps(id)` resolves with the names of the identity's confirmed steps.
3. `confirmedStepNames()` resolves with each step name that has a confirmed row of any identity, once. Duplicates are removed in Node, so `totp` and `TOTP` stay apart on a case-blind collation.
4. `remove(id, step)` deletes the enrolment.

### Recovery code methods of `DbMfaStore`

No step of the framework calls them: the steps use the [recovery code store](#recovery-code-store).

1. `replaceRecoveryCodes(id, rawCodes)` hashes each code with SHA-256. An empty code or a repeated one throws `InvalidArgument`. In one transaction it deletes every code of the identity, then inserts the new hashes in one statement; an empty list only deletes.
2. `redeemRecoveryCode(id, raw)` resolves `false` for a `raw` that is not a non-empty string of at most 1024 characters. Otherwise one `UPDATE` sets `used_at` = now where the identity and hash match and `used_at IS NULL`; it resolves `true` for exactly one caller.
3. `countRecoveryCodes(id)` resolves with the number of unused codes.
4. `removeRecoveryCodes(id)` deletes every code of the identity.

### Recovery code store

`RecoveryCodeStore` of `@spinajs/authn/contracts` holds the recovery codes of an identity: one set that every MFA step shares, TOTP included. The contract makes the codes and reads what a user types, so a store sees only hashes. `DbRecoveryCodeStore` keeps them in `authn_recovery_code`.

1. `issue(id, count)` makes `count` distinct codes, each 80 random bits as 16 base32 characters, and returns them once as `XXXX-XXXX-XXXX-XXXX`. In one transaction the store deletes every code of the identity and inserts the SHA-256 of the new ones; 0 only deletes.
2. `redeem(id, code)` takes a code in any case, with or without dashes and spaces. Anything else resolves `false` before the store is asked. One `UPDATE` sets `used_at` = now where the identity and hash match and `used_at IS NULL`; it resolves `true` for exactly one caller.
3. `remove(id)` deletes every code of the identity.

### `DbMfaEnrolmentMarks`

Importing the package registers `DbMfaEnrolmentMarks` under `MfaEnrolmentMarks` (`@PerChildInstance()`, `@Injectable(MfaEnrolmentMarks)`). A mark is a confirmed `authn_mfa` row, so `DbMfaEnrolments` reports the step too: an identity marked in `email-code` while `authn.mfa.steps` does not list it is refused at login. `mark` resolves `false` when the identity is marked already.

### `DbMfaEnrolments`

1. Importing the package registers `DbMfaEnrolments` under `MfaEnrolments` (`@PerChildInstance()`, `@Injectable(MfaEnrolments)`). It gets `DbMfaStore` through `@Autoinject(DbMfaStore)`, or from its constructor argument.
2. `DefaultMfaPolicy` resolves every `MfaEnrolments` registration of the container lineage (`Array.chainOf(MfaEnrolments)`) and asks each one.
3. `stepsOf(id)` calls `DbMfaStore.confirmedSteps(id)`; `stepNames()` calls `DbMfaStore.confirmedStepNames()`.
4. A confirmed step that `authn.mfa.steps` does not list refuses the password login (`MfaStepNotListed`). A confirmed listed step that the step itself does not see refuses it too (`MfaEnrolmentMismatch`). A source that throws refuses the login.
5. `authn:check-config` calls `stepNames()` and reports each confirmed step the list leaves out.

## Configuration

`DbMfaStore` reads no key. The keys that shape what it stores belong to `@spinajs/authn` and `@spinajs/authn-totp`:

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `authn.mfa.steps` | `{ name, service }[]` | `[]` | names other than `recovery` | The step names the store keys rows by. |
| `authn.mfa.encryptionKey.secret` | `string \| null` | unset | 32 bytes as 64 hex characters, base64 or base64url | Key a step encrypts `secret_enc` with; its id goes to `key_id`. |
| `authn.mfa.encryptionKey.previous` | `string[]` | unset | as `secret` | Earlier keys, so rows written under them still decrypt. |
| `authn.mfa.totp.recoveryCodes` | `number` | `10` | 0 to 100 | Codes `authn-totp` asks `issue` for. |
| `authn.webauthn.recoveryCodes` | `number` | `10` | 0 to 100 | Codes `authn-webauthn` asks `issue` for. |

See [`@spinajs/authn` MFA](../authn/04-mfa-policy-and-steps.md).

## Schema

### `authn_mfa`

| Column | Type | Meaning |
| --- | --- | --- |
| `identity` | `varchar(100)`, primary key part | `<type>:<id>` of the owner. |
| `step` | `varchar(32)`, primary key part | The step name, for example `totp`. |
| `secret_enc` | `text` | Cipher text exactly as `put` got it. |
| `secret_hash` | `varchar(64)` | Hex SHA-256 of `secret_enc`; `confirm` matches on it. |
| `key_id` | `varchar(32)` | Id of the key that wrote `secret_enc`. |
| `confirmed_at` | `datetime`, nullable | Set by `confirm`; `NULL` while enrolment is pending. |
| `last_step` | `bigint`, nullable | The last accepted time step. PostgreSQL returns it as a string; `get` turns it into a number. |
| `created_at` | `datetime` | Time of the last `put` that wrote the row. |

### `authn_recovery_code`

| Column | Type | Meaning |
| --- | --- | --- |
| `id` | `varchar(36)`, primary key | Random UUID. |
| `identity` | `varchar(100)` | `<type>:<id>` of the owner. |
| `code_hash` | `varchar(64)` | Hex SHA-256 of the raw code. Unsalted. |
| `used_at` | `datetime`, nullable | Set by the one successful `redeem` or `redeemRecoveryCode`. |

Index `authn_recovery_code_owner` covers `identity`.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| MFA store | `MfaSecretStore` (`@spinajs/authn/contracts`), per child container; also resolved as `DbMfaStore` | `DbMfaStore` | `MemoryMfaSecretStore` of `@spinajs/authn-totp` | Subclass `DbMfaStore` and register the subclass as `DbMfaStore`; see below. A store of your own, registered as `MfaSecretStore` before or after the import of this package, takes the place of `DbMfaStore`. |
| Recovery code store | `RecoveryCodeStore` (`@spinajs/authn/contracts`), per child container; also resolved as `DbRecoveryCodeStore` | `DbRecoveryCodeStore` | `MemoryRecoveryCodeStore` of `@spinajs/authn-testing` | As for the MFA store: a subclass is registered as `DbRecoveryCodeStore`, a store of your own as `RecoveryCodeStore`. Yours implements `remove`, `replace` and `spend`. For a store of its own in a child container, register the MFA steps in that child too. |
| Enrolment source | `MfaEnrolments`, per child container, resolved as the list of every registration in the lineage; also registered as `DbMfaEnrolments` | `DbMfaEnrolments` | other `MfaEnrolments` sources | Register another class with `@Injectable(MfaEnrolments)`: it is asked next to `DbMfaEnrolments`, not instead of it. `DbMfaEnrolments` injects `DbMfaStore`, or takes one as its constructor argument. |

### MFA store: custom implementation

Subclass `DbMfaStore`, override the methods you need, call `super`, and register the subclass as `DbMfaStore`. Everyone who injects `DbMfaStore` or `MfaSecretStore` then gets it.

Register the store in the root container: `TotpMfaStep` is a singleton of the root and uses the store of the root. For a store of its own in a child container, register `TotpMfaStep` as `MfaStep` and the store in that child; a subclass of `DbMfaStore` goes there under `MfaSecretStore` and `DbMfaStore`.

```ts sample
import { DbMfaStore } from '@spinajs/authn-orm';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';

/** Refuses a recovery-code set too small to cover a lost device. */
export class MinimumCodesMfaStore extends DbMfaStore {
  public override async replaceRecoveryCodes(id: IdentityRef, rawCodes: readonly string[]): Promise<void> {
    if (rawCodes.length > 0 && rawCodes.length < 8) {
      throw new InvalidArgument('an MFA enrolment needs at least 8 recovery codes');
    }
    await super.replaceRecoveryCodes(id, rawCodes);
  }
}

DI.register(MinimumCodesMfaStore).as(DbMfaStore);
```

## The stored secret

The store keeps the cipher text and the key id it is given. A step makes both with the [`CipherKeyRing`](../util/14-crypto.md#encrypt-a-value) of `@spinajs/util/crypto`:

- `secret_enc` is `v1.<iv>.<tag>.<ct>`, AES-256-GCM, and `key_id` is the first 16 characters of base64url(SHA-256(key)).
- The context is `<identity>|<step>`, with the identity as `identityKey()` builds it. A cipher text copied to another identity or step does not decrypt.
- A step name must not contain `|`. An identity may, and the last `|` then still splits the context into exactly one identity and step.

[Store a pending authenticator secret, encrypted](#store-a-pending-authenticator-secret-encrypted) shows the call.

## Recovery code format

Three functions make, show and read codes of the [recovery code store](#recovery-code-store) format for the methods of `DbMfaStore`. They are exported from the package and from `@spinajs/authn-orm/recovery-codes`, which loads no store, model or migration.

| Export | Meaning |
| --- | --- |
| `newRecoveryCodeSet(count)` | `count` distinct codes, each 10 random bytes (80 bits) as 16 unpadded base32 characters (`A-Z`, `2-7`). This is the form stored and redeemed. |
| `showRecoveryCode(code)` | The form shown to the owner: `XXXX-XXXX-XXXX-XXXX`. |
| `normaliseRecoveryCode(input)` | The stored form of an entered code: upper case, dashes and ASCII whitespace removed. `null` for a non-string, for non-ASCII input (refused before upper-casing, so `ß` cannot become `SS`), and unless exactly 16 base32 characters remain. |

```ts sample
import { RecoveryCodeStore } from '@spinajs/authn/contracts';
import { Autoinject, Injectable } from '@spinajs/di';

@Injectable()
export class LostDevice {
  @Autoinject(RecoveryCodeStore)
  protected Codes: RecoveryCodeStore;

  /** Spends a code the user typed, of whichever step issued it. */
  public async spend(userUuid: string, entered: string): Promise<boolean> {
    return await this.Codes.redeem({ type: 'user', id: userUuid }, entered);
  }
}
```

## Important behaviour

- `acceptStep` stops code replay in SQL: of parallel calls with one time step, one resolves `true`.
- `put` never overwrites a confirmed enrolment; a confirmation that lands first always wins.
- `issue` and `replaceRecoveryCodes` delete and insert in one transaction, so a failure keeps the old set. Two parallel calls for one identity can leave both sets, because neither sees the rows the other has not committed; the next call removes both. On MySQL two calls at the same moment can also end in a deadlock: one throws `TransactionAborted` and stores nothing, so call it again.
- Recovery codes are unsalted SHA-256, so a step must generate codes of at least 80 bits. Callers normalise a code (case, dashes) before they pass it.
- On MySQL and MSSQL the default collations ignore case. `get`, `confirmedSteps` and `countRecoveryCodes` check identity and step exactly in Node, but the writes match by the collation; give the identity columns a binary collation there.
- `get` throws `UnexpectedServerError` when `last_step` does not read as a safe integer.
- `put` throws `UnexpectedServerError` when a parallel `remove` deletes the row 8 times in a row.

## Best practices

- Pass `confirm` the cipher text whose code the user just entered, not one read again: a parallel `put` that replaced it makes the confirmation fail instead of confirming a secret the user never proved.
- Build the identity from `users.Uuid` exactly as stored (`{ type: 'user', id: Uuid }`): the cipher binds the secret to that key, so another spelling does not decrypt.
- Reset a user's MFA through `TotpService.adminReset` of `@spinajs/authn-totp`: it removes the enrolment and the recovery codes together and returns no secret.

## Patterns and antipatterns

```ts
// Don't: a parallel enrolment may have replaced the secret; this confirms whatever is stored now
const now = await mfa.get(user, 'totp');
await mfa.confirm(user, 'totp', now.secretEnc);

// Do: confirm only the cipher text whose code the user just entered
const confirmed = await mfa.confirm(user, 'totp', pendingSecretEnc);
```

## Examples

### Warn a user who is running out of recovery codes

```ts sample
import { DbMfaStore } from '@spinajs/authn-orm';
import { DI } from '@spinajs/di';

export async function recoveryCodesRunningLow(userUuid: string): Promise<boolean> {
  const mfa = await DI.resolve(DbMfaStore);
  const user = { type: 'user', id: userUuid };

  const totp = await mfa.get(user, 'totp');
  if (!totp?.confirmedAt) return false;

  return (await mfa.countRecoveryCodes(user)) < 3;
}
```

### Store a pending authenticator secret, encrypted

```ts sample
import { DbMfaStore, identityKey } from '@spinajs/authn-orm';
import { DI } from '@spinajs/di';
import { cipherKeyRingFrom } from '@spinajs/util/crypto';

/** False when the user already has a confirmed authenticator; the plain secret never reaches the table. */
export async function startAuthenticatorEnrolment(userUuid: string, plainSecret: string, encryptionKey: string): Promise<boolean> {
  const user = { type: 'user', id: userUuid };
  const keys = cipherKeyRingFrom({ secret: encryptionKey }, 'authn.mfa.encryptionKey');
  const { enc, keyId } = keys.encrypt(`${identityKey(user)}|totp`, plainSecret);

  const mfa = await DI.resolve(DbMfaStore);
  return await mfa.put(user, 'totp', enc, keyId);
}
```

## Related

- [`@spinajs/authn` MFA](../authn/04-mfa-policy-and-steps.md): the policy, the TOTP step and its owner-side service.
- [`@spinajs/authn-totp`](../authn-totp/README.md): `TotpMfaStep` and the encryption keys.
- [Authentication internals: MFA step](../authn/04-mfa-policy-and-steps.md): where `acceptStep` and recovery codes run in a login.
- [Models and schema](07-models-and-schema.md#authn_mfa): the `AuthnMfa` and `AuthnRecoveryCode` models.
