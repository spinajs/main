# Confirm an action with a single-use link

Some actions should run only after the user proves they read a mail: deleting an account, changing the payout address, accepting an invitation. `SecretStore` issues a random secret for one identity and purpose and redeems it once; `DbSecretStore` keeps only its SHA-256 in `authn_secret`, so the link works on every instance and nobody with the table can rebuild it.

## When to use

- An action needs a confirmation link sent by mail, valid for a limited time and usable once.
- You invite someone who has no account yet and must recognise the invitation when it comes back.
- You want the same guarantees as password reset (hashed, expiring, single use) for an action of your own.

## What you need

- Packages: `@spinajs/authn-orm`, `@spinajs/authn`, and the database setup of [Keep authentication state in your SQL database](01-store-authentication-data-in-your-database.md).
- A mailer of your own to deliver the link. `DbSecretStore` reads no configuration.

## Steps

1. Name the purpose once and share the constant between the code that issues and the code that redeems. A purpose is at most 32 characters; `redeem` with another purpose resolves `false`.
2. Issue the secret and put it in the link. `issue` returns the raw secret (32 random bytes as base64url) exactly once; the store keeps only its hash.
3. When the link comes back, redeem the secret for the same identity and purpose, and run the action only on `true`.

```ts sample
import { SecretStore } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { DI } from '@spinajs/di';

const DELETE_ACCOUNT = 'delete-account';
const LINK_VALID_SECONDS = 30 * 60;

const userRef = (userUuid: string): IdentityRef => ({ type: 'user', id: userUuid });

/** The URL goes into the confirmation mail and nowhere else. */
export async function deletionLink(userUuid: string, baseUrl: string): Promise<string> {
  const secrets = await DI.resolve(SecretStore);
  const raw = await secrets.issue(userRef(userUuid), DELETE_ACCOUNT, LINK_VALID_SECONDS);

  const url = new URL('/account/delete/confirm', baseUrl);
  url.searchParams.set('user', userUuid);
  url.searchParams.set('secret', raw);
  return url.toString();
}

/** True for the one request that spends the link; the caller deletes the account only then. */
export async function confirmDeletion(userUuid: string, rawFromLink: string): Promise<boolean> {
  const secrets = await DI.resolve(SecretStore);
  return await secrets.redeem(userRef(userUuid), DELETE_ACCOUNT, rawFromLink);
}
```

4. Answer a `false` with one generic message ("the link is invalid or has expired"). `redeem` does not say why it refused, and the page should not either.

## How it works

1. `issue` deletes the identity's older secrets of that purpose, so the newest link replaces any earlier one, then inserts a row with the SHA-256 of the raw secret and `expires_at` = now + the lifetime.
2. `redeem` looks the row up by the hash of what came back, checks identity and purpose exactly, and spends it with one conditional update (`used_at IS NULL` and not expired). Of parallel clicks on one link, exactly one gets `true`.
3. A wrong, expired, spent, other-purpose or other-identity secret resolves `false`; an empty or oversized input resolves `false` without a query.
4. Spent and expired rows stay until a purge. The store purges by itself on every 64th call; a nightly job does the rest (step 5 of [recipe 01](01-store-authentication-data-in-your-database.md)).

Every step and limit is described in [Single-use secrets](../02-secret-store.md).

## Variations

- **Invite someone without an account.** The identity is any `{ type, id }` whose `<type>:<id>` fits in 100 characters, so an invitation can be keyed by the address it was sent to:

```ts sample
import { SecretStore } from '@spinajs/authn/contracts';
import { DI } from '@spinajs/di';

const TEAM_INVITE = 'team-invite';

export async function inviteToken(email: string): Promise<string> {
  const secrets = await DI.resolve(SecretStore);
  return await secrets.issue({ type: 'invitee', id: email.toLowerCase() }, TEAM_INVITE, 7 * 24 * 3600);
}

export async function acceptInvite(email: string, raw: string): Promise<boolean> {
  const secrets = await DI.resolve(SecretStore);
  return await secrets.redeem({ type: 'invitee', id: email.toLowerCase() }, TEAM_INVITE, raw);
}
```

- **Allow only known purposes.** Subclass `DbSecretStore`, check the purpose in `issue`, and register the subclass under `SecretStore`; see [Secret store: custom implementation](../02-secret-store.md#secret-store-custom-implementation).
- **A short code instead of a link.** `issue(identity, purpose, ttlSeconds, value)` stores a value you choose, which is how `@spinajs/authn-local` issues its 6-digit [email codes](../../authn-local/15-email-codes.md). A short value can be guessed, so the caller must limit attempts itself; read the pitfall on chosen values below first.

## Pitfalls

- **Logging the raw secret.** The table holds only the hash; a log line with the returned value is a usable copy of the link. Hand it to the mail and nowhere else.
- **Changing the secret on the way back.** `redeem` hashes the input exactly as given. Trimmed, re-cased or double-encoded input resolves `false`.
- **Chosen values must be unique in the table.** `secret_hash` has a unique index over all rows, spent and expired ones included until a purge. A `value` that another row already holds (the same short code drawn for another user, or one fixed marker issued under several purposes) makes the insert in `issue` fail. Random secrets from `issue` without `value` never collide.
- **Parallel `issue` calls** for one identity and purpose run without a transaction, so both secrets may stay live. Issue from one request at a time per user.
- **Values are never truncated.** A purpose over 32 characters or an identity key over 100 throws `InvalidArgument` instead of being cut.

## See also

- [Single-use secrets](../02-secret-store.md)
- [Reset and invite](../../authn-local/06-reset-and-invite.md)
- [Keep authentication state in your SQL database](01-store-authentication-data-in-your-database.md)
- [Reject a replayed webhook delivery](03-reject-a-replayed-webhook.md)
