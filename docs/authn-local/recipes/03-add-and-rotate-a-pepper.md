# Add a pepper to password hashes and rotate it

A pepper is a secret key mixed into every password before argon2 hashes it, kept outside the database. A dump of the password table alone is then useless for guessing. Turn one on from config, rotate it without locking anyone out, and track how many hashes still carry an old version.

## When to use

- Your threat model includes a leaked database backup or a read-only SQL injection.
- A security review asks for a pepper, or for a way to rotate it.
- You suspect the current pepper leaked and want every hash moved to a new one.

## What you need

- Packages: `@spinajs/authn-local`, `@spinajs/authn`, and a config protocol that reads secrets, such as `aws-parameters://` from [`@spinajs/configuration-aws-secretmanager-protocol`](../../configuration-aws-secretmanager-protocol/02-parameter-store-protocol.md).
- A secret store holding a long random value per pepper version.
- Read access to the stored hashes for the progress check (`PasswordCredentialStore`, which `@spinajs/users` implements).

## Steps

1. Store the pepper in your secret store and reference it. `authn.local.pepper.secret` is a reference the configuration resolves, never an inline value. Every new hash is written as `$sp1$` followed by the argon2 string.

```ts
// config/authn.ts in your app
export default {
  authn: {
    local: {
      pepper: { secret: 'aws-parameters://prod/authn/pepper-1', version: 1 },
    },
  },
};
```

2. Deploy. Existing unpeppered hashes still verify, and each one is rehashed with the pepper on its owner's next successful login.
3. To rotate, store a new secret, move the current entry into `previous` and raise `version`. Never change the secret of an existing version.

```ts
// config/authn.ts: rotation from version 1 to 2
export default {
  authn: {
    local: {
      pepper: {
        secret: 'aws-parameters://prod/authn/pepper-2',
        version: 2,
        previous: [{ secret: 'aws-parameters://prod/authn/pepper-1', version: 1 }],
      },
    },
  },
};
```

4. Watch the progress. `parseStored()` reads the version tag of a stored value, and `legacyKind()` spots imported bcrypt or PBKDF2 values. The ids come from your user table.

```ts sample
import { DI } from '@spinajs/di';
import { PasswordCredentialStore } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { EXPIRED_PASSWORD_MARKER, legacyKind, parseStored } from '@spinajs/authn-local';

/** Counts stored passwords per pepper version: `v2`, `unpeppered`, `legacy`, `expired`, `none`, `unknown`. */
export async function pepperInventory(ids: readonly IdentityRef[]): Promise<Record<string, number>> {
  const store = await DI.resolve(PasswordCredentialStore);
  const counts: Record<string, number> = {};

  for (const id of ids) {
    const stored = await store.get(id);
    let bucket: string;
    if (stored === null) {
      bucket = 'none';
    } else if (stored === EXPIRED_PASSWORD_MARKER) {
      bucket = 'expired';
    } else if (legacyKind(stored) !== null) {
      bucket = 'legacy';
    } else {
      const parsed = parseStored(stored);
      bucket = parsed === null ? 'unknown' : parsed.version === null ? 'unpeppered' : `v${parsed.version}`;
    }
    counts[bucket] = (counts[bucket] ?? 0) + 1;
  }
  return counts;
}
```

5. Drop an entry from `previous` only when no stored hash carries its version. The users who never logged in since the rotation can be moved with an expiry and a reset link; see [Move users from another system](02-migrate-users-with-their-hashes.md) for the loop.

## How it works

- With a pepper, the argon2 input is `HMAC-SHA256(pepper.secret, password)`, and the stored value is prefixed with `$sp<version>$`.
- `verify()` reads the tag and picks the pepper of that version: the current one or an entry of `previous`. An unknown version costs a dummy verify and answers `false`, so it takes as long as a wrong password.
- `needsRehash()` is `true` when the tag differs from the current version, also for an unpeppered hash under a pepper. The login strategy then writes a fresh hash after a correct password.

See [Password hashing](../02-password-hashing.md) and [Rotate the pepper](../02-password-hashing.md#rotate-the-pepper).

## Variations

- **Stop peppering.** Set `pepper.secret` to `null` and keep the last pepper in `previous`; hashes are rehashed without one on the next login.
- **Size the hasher while you are there.** Each argon2 operation takes 64 MiB; `authn.local.hasher.maxConcurrent` caps how many run at once and `maxQueue` how many wait. Read `Argon2PasswordHasher.limiter` (`active`, `queued`, `peak`) for a health endpoint, as in [Report argon2 pressure](../02-password-hashing.md#report-argon2-pressure-on-a-health-endpoint).
- **Hash under a given pepper in a migration script.** `Argon2PasswordHasher.hashWith(password, { pepper })` takes another pepper, or `null` for none.

## Pitfalls

- **A pepper inline in a config file** ends up in the repository and in every config dump. Always use a reference.
- **Removing a version too early** makes every hash under it fail to verify. Those users can only reset their password.
- **Reusing a version number with a new secret** breaks every hash made under the old secret, for the same reason.
- **No argon2 cost key exists.** The cost is the library default; a small host lowers `maxConcurrent`, never the cost.

## See also

- [Password hashing](../02-password-hashing.md)
- [Keep secrets out of config files](../../configuration/recipes/03-keep-secrets-out-of-files.md)
- [Password login](../01-password-login.md)
