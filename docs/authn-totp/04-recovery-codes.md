# Recovery codes

Recovery codes let a user who lost the authenticator device finish a login. `TotpMfaStep` issues them at confirmation and on regeneration from the `RecoveryCodeStore` of `@spinajs/authn/contracts`, which keeps only their SHA-256 hashes and accepts each one once. An identity has one set: every step that issues codes, such as the [WebAuthn step](../authn-webauthn/04-second-factor.md), replaces and reads the same one.

## How it works

### Issue

1. `TotpMfaStep.confirmEnrolment` (see [Enrolment](02-enrolment.md)) or `regenerateRecoveryCodes` calls `RecoveryCodeStore.issue(identity, count)` with `authn.mfa.totp.recoveryCodes`.
2. `issue` makes distinct codes, each 10 random bytes (80 bits) as 16 base32 characters, voids the identity's earlier codes and stores the SHA-256 hex of each new one.
3. It returns the codes once, as `XXXX-XXXX-XXXX-XXXX`.

### Log in with a recovery code

1. The client posts the code to `POST auth/mfa/recovery` with the pending session (`@spinajs/authn-http`).
2. `AuthnService.completeMfa(pending, 'recovery', code, ctx)` counts the attempt into the `mfa` throttle. `recovery` is a reserved step name, not a step.
3. `completeMfa` picks the first listed step that has `verifyRecovery` and in which the identity is enrolled, and calls `TotpMfaStep.verifyRecovery(identity, code)`.
4. `verifyRecovery` returns `false` unless the enrolment is confirmed, then calls `RecoveryCodeStore.redeem(identity, code)`.
5. `redeem` normalises the input: ASCII only, upper case, dashes and whitespace removed, then exactly 16 base32 characters. Anything else is `false`. It marks the code used; of parallel calls with one code, exactly one gets `true`.
6. On `true`, `completeMfa` elevates the session to `aal2` with `mfa: ['recovery']`.

### Regenerate, `TotpService.regenerateRecoveryCodes(session, ctx, reauth?)`

1. `TotpService` restores the session; it must be active and not impersonated. Otherwise `no_session`.
2. It checks fresh auth as `begin` does: a recent login, or a valid `reauth`. Otherwise `not_fresh`.
3. The `authn.mfa.recovery.regenerate` [action hooks](10-action-hooks.md) run; a refusal throws and the old codes stay valid.
4. `TotpMfaStep.regenerateRecoveryCodes(identity)` throws `TotpNotEnrolled` without a confirmed enrolment; the service answers `not_enrolled`.
5. Otherwise it issues a new set, voids the old one and returns `{ ok: true, recoveryCodes }`.
6. Every outcome except `no_session` is audited as `mfa.enrol` with `data.recoveryCodes = 'regenerated'`; a success adds `data.count`. The contract has no event type of its own for regeneration.

Over HTTP, `POST user/mfa/recovery-codes` with `{ reauthPassword? }` calls it, for a session with a [recent second factor](../authn/09-fresh-authentication.md#another-second-factor-for-an-enrolled-identity). The service does not check that: code of your own asks `FreshAuthCheck.lacksRecentMfa` first.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `authn.mfa.totp.recoveryCodes` | `number` | `10` | integer 0 to 100 | Codes per set. `0` issues none and makes regeneration only void the old set. |

## Schema

`DbRecoveryCodeStore` of `@spinajs/authn-orm` keeps the hashes in `authn_recovery_code`: one row per code with `code_hash` (hex SHA-256, unsalted) and `used_at`. Columns: [MFA store](../authn-orm/05-mfa-store.md).

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Code storage | `RecoveryCodeStore`; `DbRecoveryCodeStore` is `@PerChildInstance()` | none; `DbRecoveryCodeStore` after `import '@spinajs/authn-orm'` | `MemoryRecoveryCodeStore` of `@spinajs/authn-testing` | Extend `RecoveryCodeStore`, implement `remove`, `replace` and `spend`, and register the class as `RecoveryCodeStore`; or subclass `DbRecoveryCodeStore`, see below. |

### Recovery code store: custom implementation

Subclass `DbRecoveryCodeStore` to add behaviour around a call, and register it as `DbRecoveryCodeStore` in the root container before the first resolve.

```ts sample
import type { IdentityRef } from '@spinajs/authn/contracts';
import { DbRecoveryCodeStore } from '@spinajs/authn-orm';
import { DI } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log';

/** Logs each used recovery code, so support can reach a user who may have lost the device. */
export class AlertingRecoveryCodeStore extends DbRecoveryCodeStore {
  @Logger('authn-totp')
  protected Log: Log;

  public override async redeem(id: IdentityRef, code: string): Promise<boolean> {
    const used = await super.redeem(id, code);
    if (used) {
      this.Log.warn({ identity: `${id.type}:${id.id}` }, 'recovery code used by ${identity}');
    }
    return used;
  }
}

DI.register(AlertingRecoveryCodeStore).as(DbRecoveryCodeStore);
```

## Important behaviour

- The codes are shown once, at confirmation or regeneration. The store keeps only their hashes; nothing can show them again.
- Codes are unsalted SHA-256, so they need high entropy: each has 80 bits.
- Entry ignores case, dashes and ASCII whitespace: `abcd efgh-ijkl mnop` and `ABCD-EFGH-IJKL-MNOP` are the same code.
- Non-ASCII input is refused before upper-casing, so `ß` cannot turn into `SS`.
- A new confirmation voids codes left from an earlier enrolment.
- `TotpMfaStep.disable` removes every recovery code of the identity together with the enrolment.
- `verify` refuses a recovery code, and `verifyRecovery` refuses a TOTP code.
- `TotpService.disable` accepts a recovery code in place of a TOTP code; that use spends it.

## Best practices

- Show the codes in the `XXXX-XXXX-XXXX-XXXX` form `TotpMfaStep` returns, and offer a download or print step before the user leaves the page.
- Warn users who are running low; the example counts the unused codes in the table.

## Examples

### Warn a user with fewer than three recovery codes left

```ts sample
import { AuthnRecoveryCode, identityKey } from '@spinajs/authn-orm';
import { TotpMfaStep } from '@spinajs/authn-totp';
import { Autoinject, Injectable } from '@spinajs/di';

@Injectable()
export class RecoveryCodeReminder {
  @Autoinject(TotpMfaStep)
  protected Totp: TotpMfaStep;

  public async runningLow(userUuid: string): Promise<boolean> {
    const user = { type: 'user', id: userUuid };
    if (!(await this.Totp.enrolled(user))) {
      return false;
    }
    const unused = await AuthnRecoveryCode.where('identity', identityKey(user)).whereNull('used_at');
    return unused.length < 3;
  }
}
```

## Related

- [Enrolment](02-enrolment.md): the first set comes with confirmation.
- [The TOTP step at login](03-login-verification.md): the normal second factor.
- [`@spinajs/authn`](../authn/README.md): `completeMfa` and the reserved `recovery` step name.
- [`@spinajs/authn-orm` MFA store](../authn-orm/05-mfa-store.md): `authn_recovery_code` and single use in SQL.
- [`@spinajs/authn-http` login and MFA routes](../authn-http/08-login-logout-and-mfa-routes.md): `POST auth/mfa/recovery`.
