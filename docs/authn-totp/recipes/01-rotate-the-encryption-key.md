# Rotate the TOTP encryption key

Every TOTP secret is stored AES-256-GCM encrypted under `authn.mfa.encryptionKey.secret`, with the id of that key next to it. Put a new key in `secret` and new enrolments use it at once.

What happens to existing enrolments: nothing re-encrypts them. Each row stays under the key it was written with until its user enrols again. Keep the old key in `authn.mfa.encryptionKey.previous` and those users go on signing in with the authenticator app they already have. Remove the old key only when no row uses it any more. Removing it earlier breaks the sign-in of every user whose row still uses it, and those users must be reset and enrol again.

## When to use

- A scheduled key rotation.
- The key may have leaked (a copied `.env`, a former team member) and new enrolments must stop using it.
- You run several instances and need a rotation that works while they restart one by one.

## What you need

- Packages: `@spinajs/authn-totp` with `@spinajs/authn-totp/db` imported, `@spinajs/authn-orm` for the `AuthnMfa` model.
- TOTP turned on as in [Turning TOTP on](../01-setup.md), with the current key in `authn.mfa.encryptionKey.secret`.

## Steps

1. Generate the new key: 32 random bytes as 64 hex characters (base64 and base64url work too).

```sh
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

2. Make the new key current and keep the old one in `previous`. Restart the app: `TotpMfaStep` builds its key ring once, on first use. Several instances that restart one by one need two deploys; see the rolling restart under [Variations](#variations).

```ts
const config = {
  authn: {
    mfa: {
      encryptionKey: {
        secret: process.env.MFA_KEY_2027,
        previous: [process.env.MFA_KEY_2026],
      },
    },
  },
};
export default config;
```

3. From now on every new enrolment is written under the new key. Existing rows keep the old key id and still decrypt. Count the enrolments that still need the old key before you remove it:

```ts sample
import { AuthnMfa } from '@spinajs/authn-orm';
import { cipherKeyRingFrom } from '@spinajs/util/crypto';

/** Enrolments still encrypted under `retiredKey`; remove it from `previous` only when this is 0. */
export async function enrolmentsUnderKey(retiredKey: string): Promise<number> {
  const { currentKeyId } = cipherKeyRingFrom({ secret: retiredKey }, 'retiredKey');
  return AuthnMfa.count((query) => {
    query.where('key_id', currentKeyId);
  });
}
```

4. When the count is 0, delete the old key from `previous` and restart.

## How it works

- `TotpMfaStep` builds a [`CipherKeyRing`](../../util/14-crypto.md#encrypt-a-value) from `secret` and every entry of `previous`. A key's id is the first 16 characters of base64url(SHA-256(key)), so the same key always has the same id.
- `CipherKeyRing.encrypt` always uses the current key and returns the cipher text with its key id; `TotpMfaStep.beginEnrolment` stores both in `authn_mfa`.
- At login, `CipherKeyRing.decrypt` picks the key by the row's `key_id`. A row moves to the new key only when its user enrols again.
- A row whose key is no longer on the ring fails every login of that user: `TotpMfaStep` throws `UnexpectedServerError`, and `completeMfa` answers a wrong code and audits `step_error`.

Full detail: [Encryption keys](../07-encryption-keys.md) and the stored columns in [`@spinajs/authn-orm`](../../authn-orm/05-mfa-store.md#the-stored-secret).

## Variations

- **Rolling restart of several instances.** An instance with the new key as `secret` writes rows that an instance still on the old config cannot read. Deploy twice: first `secret: OLD, previous: [NEW]` everywhere, so every instance can read the new key; then `secret: NEW, previous: [OLD]`.
- **Check the keys at startup.** `cipherKeyRingFrom` throws `InvalidOption` for an empty `secret` or a malformed `previous` entry, naming its index. Call it with your config in a boot check, as in [Encryption keys](../07-encryption-keys.md#check-the-mfa-keys-at-startup-before-the-first-login-needs-them), so a bad key fails the deploy rather than the first login.
- **Retire a leaked key now.** No API re-encrypts a row in place. To stop trusting a key before every user re-enrols, reset the enrolments still under it with `TotpService.adminReset`; those users then enrol again. With `authn.mfa.policy.force` the next login asks them to.

```ts sample
import { TotpService } from '@spinajs/authn-totp';
import { AuthnMfa } from '@spinajs/authn-orm';
import { DI } from '@spinajs/di';
import { cipherKeyRingFrom } from '@spinajs/util/crypto';

/** Removes every TOTP enrolment written under `leakedKey`; returns how many were removed. */
export async function resetEnrolmentsUnderKey(leakedKey: string): Promise<number> {
  const { currentKeyId } = cipherKeyRingFrom({ secret: leakedKey }, 'leakedKey');
  const totp = await DI.resolve(TotpService);
  const rows = await AuthnMfa.where('key_id', currentKeyId).where('step', 'totp');
  for (const row of rows) {
    // `identity` is `<type>:<id>`, and a type never contains ':'.
    const split = row.identity.indexOf(':');
    const target = { type: row.identity.slice(0, split), id: row.identity.slice(split + 1) };
    await totp.adminReset({ type: 'system', id: 'mfa-key-rotation' }, target, { now: new Date(), purpose: 'request' });
  }
  return rows.length;
}
```

## Pitfalls

- **Replacing the key outright.** `encryptionKey: { secret: NEW }` alone makes every existing enrolment undecryptable, and those users can no longer sign in with their app. Keep the old key in `previous`.
- **Expecting existing rows to move.** Rotation is lazy: a user who never enrols again keeps the old key id forever. Count before you drop a key.
- **Changing the key without a restart.** `TotpMfaStep` keeps the ring it built on first use; a new value takes effect after a restart.
- **The same key in `secret` and `previous`.** Harmless: it is the same key. It is not a rotation either.

## See also

- [Encryption keys](../07-encryption-keys.md)
- [Disable and admin reset](../05-disable-and-reset.md)
- [Get a user back in after a lost authenticator](02-recover-a-lost-authenticator.md)
- [Models and schema of `@spinajs/authn-orm`](../../authn-orm/07-models-and-schema.md#authn_mfa)
