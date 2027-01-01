# Encryption keys

TOTP secrets are stored AES-256-GCM encrypted under `authn.mfa.encryptionKey`. A [`CipherKeyRing`](../util/14-crypto.md#encrypt-a-value) of `@spinajs/util/crypto` holds the current key and earlier ones: it encrypts with the current key, stores that key's id next to the cipher text, and decrypts each row with the key whose id the row names. Rotation needs no data migration.

## How it works

1. On first use, `TotpMfaStep` calls `cipherKeyRingFrom` with the value of `authn.mfa.encryptionKey` and that path.
2. `cipherKeyRingFrom` throws `InvalidOption` (`authn.mfa.encryptionKey.secret is not set`) when `secret` is missing or empty. A malformed key throws `InvalidOption` naming its place, for example `authn.mfa.encryptionKey.previous[1]`.
3. `TotpMfaStep.beginEnrolment` calls `encrypt` with the context `<identity>|totp` and stores the cipher text and the key id. The ring always encrypts under the current key.
4. At login, `decrypt` picks the key by the row's `key_id`. An unknown id throws `InvalidArgument` that says to add the key to `authn.mfa.encryptionKey.previous`.
5. `TotpMfaStep` turns any decrypt failure into `UnexpectedServerError` with that failure as its `cause`: a missing key or a damaged row is a server fault, never a wrong code.

The context binds a row to its owner: a cipher text copied to another identity does not decrypt. The columns and the format are in [The stored secret](../authn-orm/05-mfa-store.md#the-stored-secret).

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `authn.mfa.encryptionKey.secret` | `string \| null` | unset | 32 bytes as 64 hex characters, or as base64 or base64url | The current key. Every new enrolment is encrypted with it. |
| `authn.mfa.encryptionKey.previous` | `string[]` | unset | keys in the same formats | Retired keys. Rows written under them still decrypt. |

```ts
const config = {
  authn: {
    mfa: {
      encryptionKey: {
        secret: process.env.MFA_KEY_2026,
        previous: [process.env.MFA_KEY_2025],
      },
    },
  },
};
export default config;
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Key ring | not in DI; one per `TotpMfaStep`, built on first use | `cipherKeyRingFrom` over `authn.mfa.encryptionKey` | none | Set `authn.mfa.encryptionKey`, in a test too; see [Wiring and testing](09-wiring-and-testing.md). |

## Important behaviour

- Rotation is lazy. Rows keep the key they were written with until the user enrols again; `previous` must keep a key as long as any row uses it.
- A row whose key is gone from the ring fails every login of that user with a server error. `completeMfa` answers it as a wrong code and audits `step_error`.
- `TotpMfaStep` builds the ring once and keeps it. A new key takes effect after a restart.
- Outside development and test, `@spinajs/authn` fails boot when a listed step stores secrets and `authn.mfa.encryptionKey` is missing.

## Best practices

- To rotate, set the new key as `secret` and move the old one into `previous`; drop the old key only after no `authn_mfa` row has its `key_id`. Instances that restart one by one need two deploys, so that each can read the new key before one writes with it: see the rolling restart in [Rotate the TOTP encryption key](recipes/01-rotate-the-encryption-key.md#variations).
- Generate a key with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.

## Patterns and antipatterns

```ts
// Don't: replacing the key outright makes every existing enrolment undecryptable
encryptionKey: { secret: process.env.MFA_KEY_2026 }

// Do: keep the retired key in previous
encryptionKey: { secret: process.env.MFA_KEY_2026, previous: [process.env.MFA_KEY_2025] }
```

## Examples

### Check the MFA keys at startup, before the first login needs them

```ts sample
import { cipherKeyRingFrom } from '@spinajs/util/crypto';

export function checkMfaKeys(secret: string, previous: string[]): void {
  // throws InvalidOption that names the bad key by its path
  cipherKeyRingFrom({ secret, previous }, 'authn.mfa.encryptionKey');
}
```

## Related

- [Turning TOTP on](01-setup.md): where the key fits in the setup.
- [`@spinajs/authn-orm` MFA store](../authn-orm/05-mfa-store.md): the `secret_enc` and `key_id` columns.
- [`@spinajs/authn`](../authn/04-mfa-policy-and-steps.md): the boot check on `authn.mfa.encryptionKey`.
