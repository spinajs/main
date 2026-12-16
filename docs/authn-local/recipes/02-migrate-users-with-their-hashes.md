# Move users from another system without a password reset

Import the bcrypt or PBKDF2 hashes of your old system as they are. Users log in with their old passwords, and each first login replaces the old hash with argon2id. Accounts that never come back can be retired with a reset link later.

## When to use

- You replace a PHP, Django, Rails or other app whose user table holds bcrypt or `pbkdf2-sha256` hashes.
- Asking every user to reset their password on launch day is not an option.

## What you need

- Packages: `@spinajs/authn-local`, `@spinajs/authn`, `@spinajs/users`, `@spinajs/di`.
- The old hashes in one of the accepted forms: bcrypt `$2a$`, `$2b$` or `$2y$`, or `$pbkdf2-sha256$<iterations>$<salt>$<hash>`. See [Accepted formats](../15-migrating-password-hashes.md#accepted-formats).
- For another format, a hasher of your own; see [Hasher: custom implementation](../02-password-hashing.md#hasher-custom-implementation).

## Steps

1. List the formats you import. Both are off by default, so a stray bcrypt string in the store is not a way in.

```ts
// config/authn.ts in your app
export default {
  authn: {
    local: {
      legacyHashes: ['bcrypt'],
    },
  },
};
```

2. Create each account, then store its old hash. `create()` without a password would mail an invite, so give it a generated password and overwrite the hash right after. Check each hash with `legacyKind()` first: a value no listed format reads would never verify.

```ts sample
import { DI } from '@spinajs/di';
import { PasswordCredentialStore } from '@spinajs/authn/contracts';
import { LocalPasswordPolicy, legacyKind } from '@spinajs/authn-local';
import { activate, create } from '@spinajs/users';

export interface LegacyUser {
  readonly email: string;
  readonly login: string;
  readonly passwordHash: string;
}

/** Imports one account from the old system; the user keeps their password. */
export async function importUser(row: LegacyUser): Promise<string> {
  if (legacyKind(row.passwordHash) === null) {
    throw new Error(`The hash of ${row.login} is neither bcrypt nor pbkdf2-sha256`);
  }

  // The generated password only satisfies create(); nobody ever sees it.
  const placeholder = (await DI.resolve(LocalPasswordPolicy)).generate();
  const { User: user } = await create({ Email: row.email, Login: row.login, Password: placeholder }, ['user']);

  const store = await DI.resolve(PasswordCredentialStore);
  await store.set({ type: 'user', id: user.Uuid }, row.passwordHash);

  await activate(user);
  return user.Uuid;
}
```

3. Let users log in. `LocalPasswordStrategy` verifies the old hash through the same concurrency cap as argon2, then stores `hash(password)` as a compare-and-set over the old value. From then on the account holds an argon2id hash, peppered when you set a pepper.
4. After a few months, retire the hashes that are still there. Expire them with a reset link, so the last users set a new password and no legacy hash stays in the store.

```ts sample
import { DI } from '@spinajs/di';
import { PasswordCredentialStore, PasswordService } from '@spinajs/authn/contracts';
import type { IdentityRef, PrincipalRef } from '@spinajs/authn/contracts';
import { legacyKind } from '@spinajs/authn-local';

/** Expires every imported hash that no login has replaced yet and mails its owner a reset link. */
export async function retireLegacyHashes(imported: readonly IdentityRef[], admin: PrincipalRef): Promise<number> {
  const store = await DI.resolve(PasswordCredentialStore);
  const passwords = await DI.resolve(PasswordService);
  let retired = 0;

  for (const id of imported) {
    const stored = await store.get(id);
    if (stored !== null && legacyKind(stored) !== null) {
      await passwords.expire(id, { cause: 'admin', actor: admin, sendReset: true }, { now: new Date(), purpose: 'request' });
      retired++;
    }
  }
  return retired;
}
```

5. Set `legacyHashes: []` once no stored value is legacy. The legacy verify paths then cost nothing.

## How it works

`Argon2PasswordHasher.verify()` recognises a legacy value by its shape. When its format is listed, the check runs in the hasher's `ConcurrencyLimiter`; otherwise the hasher spends a dummy argon2 verify and answers `false`. `needsRehash()` is `true` for every value that is not argon2id, so the login strategy rewrites it after a correct password. A reset, change or expiry that stored something newer in the meantime wins the compare-and-set.

See [Migrating password hashes](../15-migrating-password-hashes.md) and [Password login](../01-password-login.md).

## Variations

- **Plain passwords in a vendor export.** Hash them yourself with `new Argon2PasswordHasher({ maxConcurrent: 2 }).hashWith(password, { pepper: null })` and store the result; the first login applies the current pepper. See [Password hashing](../02-password-hashing.md#hash-imported-passwords-without-a-pepper-in-a-migration-script).
- **Keep the old ids.** `create()` takes `Id` for migrations; see [User actions](../../users/03-user-actions.md).
- **Retire one account from an admin screen.** The [credential admin routes](../../authn-http/16-credential-admin-routes.md) of `@spinajs/authn-http` expire a user's password and mail a reset link.

## Pitfalls

- **Do not re-encode the hashes.** Store the string exactly as the old system wrote it; legacy values carry no pepper tag.
- **Legacy logins cost what the old parameters say.** A bcrypt cost of 12 holds a hasher slot longer than argon2 on some hosts. Size `authn.local.hasher.maxConcurrent` for it, or logins queue and answer `throttled` when `maxQueue` is full.
- **`create()` with a password sends the `created` lifecycle mail.** Turn that mail off for the import if users must not get it; see [Customize the account mails](../../users/recipes/07-customize-account-mails.md).
- **Each `create()` runs one argon2 hash and the password policy,** including the breach check outside development and test. Import in batches, not with one `Promise.all` over the whole file.
- **Only SHA-256 PBKDF2 is read,** and bcrypt `$2x$` is not. Rows in another variant need a hasher of your own.

## See also

- [Migrating password hashes](../15-migrating-password-hashes.md)
- [Password expiry](../08-password-expiry.md)
- [Create user accounts and invite people](../../users/recipes/01-create-and-invite-users.md)
- [Add a pepper to password hashes and rotate it](03-add-and-rotate-a-pepper.md)
