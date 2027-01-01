# Secret store

`MfaSecretStore` is where `TotpMfaStep` keeps the encrypted TOTP secret, the confirmation and the last accepted time step of each identity. The recovery codes have a store of their own, see [Recovery codes](04-recovery-codes.md). Apps use `DbMfaStore` of `@spinajs/authn-orm`, tests `MemoryMfaSecretStore` of this package; any other storage plugs in by registering a subclass.

## How it works

1. `MfaSecretStore` is an abstract class of `@spinajs/authn/contracts`. This package registers no implementation.
2. `import '@spinajs/authn-orm'` registers `DbMfaStore` (`@PerChildInstance()`) as `MfaSecretStore`, unless your app has registered a store of its own before.
3. `TotpMfaStep` injects `MfaSecretStore` (optional). With none registered, each call throws `InvalidOperation` naming `MfaSecretStore` and `@spinajs/authn-orm`.
4. Every store keys rows by `identityKey(id)` of `@spinajs/authn-orm/identity` (`<type>:<id>`) and the step name (`totp`). Stores never encrypt or decrypt: they keep the cipher text `TotpMfaStep` hands them.

### The contract

| Method | Must do |
| --- | --- |
| `get(id, step)` | Return the `MfaRecord` (`secretEnc`, `keyId`, `confirmedAt`, `lastStep`, `createdAt`), or `null`. |
| `put(id, step, secretEnc, keyId)` | Insert an unconfirmed row, or replace an unconfirmed one (`lastStep` `null`, `createdAt` now), and return `true`. Never overwrite a confirmed row: return `false` and change nothing. |
| `confirm(id, step, expectedSecretEnc)` | Set `confirmedAt` to now on an unconfirmed row that holds `expectedSecretEnc`. Return `true` only for the call that made the change: one atomic conditional write. |
| `acceptStep(id, step, timeStep)` | Store `timeStep` when it is above `lastStep` and return `true`. Return `false` for a step at or below `lastStep`, and without a row. Atomic. |
| `remove(id, step)` | Delete the row. |
| `replaceRecoveryCodes(id, rawCodes)` | Void the old set and store the SHA-256 hex of each code. Throw for an empty or repeated code. |
| `redeemRecoveryCode(id, raw)` | Mark an unused code used. `true` for exactly one caller. |
| `countRecoveryCodes(id)` | Count the unused codes. |
| `removeRecoveryCodes(id)` | Delete every code of the identity. |

`TotpMfaStep` does not call the four recovery code methods; it uses the [`RecoveryCodeStore`](04-recovery-codes.md).

### Row key

`identityKey(ref, maxLength = 100)` of `@spinajs/authn-orm/identity`, a subpath that loads no migration or DB store, returns `` `${ref.type}:${ref.id}` ``, the row key `DbMfaStore` uses. It throws `InvalidArgument` when `type` is empty or contains `:`, and when the key is longer than `maxLength` (the `identity` column holds 100 characters). It never truncates.

## Schema

`DbMfaStore` writes `authn_mfa`, one row per identity and step. The table and its migration belong to `@spinajs/authn-orm`: [MFA store](../authn-orm/05-mfa-store.md).

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Secret store | `MfaSecretStore`; `DbMfaStore` is `@PerChildInstance()` | none; `DbMfaStore` after `import '@spinajs/authn-orm'` | `MemoryMfaSecretStore` (in process, not registered) | `DI.register(MyStore).as(MfaSecretStore)` before the first resolve, before or after the import of `@spinajs/authn-orm`; or subclass `DbMfaStore`. |

### `MemoryMfaSecretStore`

- Keeps rows and code hashes in `Map`s of the process. It loses every enrolment on restart and is not shared between processes.
- Returns frozen copies from `get`.
- Adds `recoveryCodeHashes(id)`, the stored SHA-256 hashes, for storage checks in tests.
- Not registered in DI: register it yourself with `DI.register(MemoryMfaSecretStore).as(MfaSecretStore)`.

### Secret store: custom implementation

Replace the store to keep secrets elsewhere, or subclass `DbMfaStore` to add behaviour around a call. Keep `put`, `confirm` and `acceptStep` atomic: replay protection and race-safe enrolment rely on them. Register the class before the first resolve.

```ts sample
import type { IdentityRef } from '@spinajs/authn/contracts';
import { DbMfaStore } from '@spinajs/authn-orm';
import { DI } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log';

/** Logs each removed enrolment, whichever way it goes. */
export class AlertingMfaSecretStore extends DbMfaStore {
  @Logger('authn-totp')
  protected Log: Log;

  public override async remove(id: IdentityRef, step: string): Promise<void> {
    await super.remove(id, step);
    this.Log.warn({ identity: `${id.type}:${id.id}`, step }, '${step} removed for ${identity}');
  }
}

DI.register(AlertingMfaSecretStore).as(DbMfaStore);
```

## Important behaviour

- Importing `@spinajs/authn-orm` also registers its migration, `DbAuthnThrottle` and other DB stores. Importing `@spinajs/authn-totp` does not.
- `MfaSecretStore` is injected when `TotpMfaStep` is built. Register a replacement before that, at the top of the app.
- Register the store in the root container: `TotpMfaStep` is a singleton of the root and uses the store of the root. For a store of its own in a child container, register `TotpMfaStep` as `MfaStep` and the store in that child; a subclass of `DbMfaStore` goes there under `MfaSecretStore` and `DbMfaStore`.
- The cipher text is bound to `<identity>|<step>`. Build the identity exactly as stored (`{ type: 'user', id: <users.Uuid> }`); another spelling does not decrypt.
- On MySQL and MSSQL the default collations ignore case in the identity column; see [MFA store](../authn-orm/05-mfa-store.md).

## Best practices

- Use `MemoryMfaSecretStore` in unit tests and `DbMfaStore` (with `@spinajs/orm-sqlite`) in integration tests.
- Reach the TOTP data through `TotpMfaStep` or `TotpService`, not through the store: the store holds cipher text and does not audit.

## Patterns and antipatterns

```ts
// Don't: read, then write; two parallel logins with the same code both get true
const row = await this.get(id, step);
if (row && (row.lastStep === null || row.lastStep < timeStep)) {
  await this.save({ ...row, lastStep: timeStep });
  return true;
}

// Do: one conditional write that only one caller can win, as DbMfaStore does:
// UPDATE authn_mfa SET last_step = ? WHERE identity = ? AND step = ? AND (last_step IS NULL OR last_step < ?)
```

## Examples

### Unit-test an enrolment against the memory store

```ts sample
import { MfaSecretStore, RecoveryCodeStore } from '@spinajs/authn/contracts';
import { MemoryRecoveryCodeStore } from '@spinajs/authn-testing';
import { MemoryMfaSecretStore, TotpMfaStep } from '@spinajs/authn-totp';
import { createTestApp } from '@spinajs/testing';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

export async function enrolmentStaysPendingUntilConfirmed(): Promise<void> {
  const app = await createTestApp({
    config: { authn: { mfa: { encryptionKey: { secret: randomBytes(32).toString('hex') } } } },
    register: (container) => {
      container.register(MemoryMfaSecretStore).as(MfaSecretStore);
      container.register(MemoryRecoveryCodeStore).as(RecoveryCodeStore);
    },
  });
  try {
    const jane = { type: 'user', id: '7f1c9a2e-0d4b-4c1e-9a55-2b8f3c6d1e40' };
    const step = await app.resolve(TotpMfaStep);
    await step.beginEnrolment(jane);
    assert.equal(await step.enrolment(jane), 'pending');
  } finally {
    await app.dispose();
  }
}
```

## Related

- [`@spinajs/authn-orm` MFA store](../authn-orm/05-mfa-store.md): `DbMfaStore`, the tables and the SQL behind each call.
- [Encryption keys](07-encryption-keys.md): what produces `secretEnc` and `keyId`.
- [Wiring and testing](09-wiring-and-testing.md): where `TotpMfaStep` gets its store.
