# Rotate a token without downtime and shut down a leaked one

A token's secret should change from time to time, and a secret that leaked must stop at once. `DbTokenService` replaces a secret in place with a grace period, so running clients keep working while the new one rolls out. Anyone who finds a leaked secret can end its token with the secret alone.

## When to use

- A compliance rule or your own policy asks for regular secret rotation.
- A deployment reads its token from a secret store and cannot swap it everywhere at the same instant.
- A secret scanner, a support ticket or a log review turns up a token in a public place.
- A user leaves, or an account is compromised, and all of its tokens must end.

## What you need

- Packages: `@spinajs/authn-token` with its migration, `@spinajs/users`.
- A token created as in [Issue a token that can do only one job](01-issue-a-token-for-one-integration.md), and its id.
- `authn.token.cache.ttlSeconds` (default `10`): how long another process may still accept a revoked token; see [How it works](#how-it-works).

## Steps

1. Rotate the secret with `rotate(owner, id, ctx, { graceSeconds })`, then write the new plaintext where the client reads it. The old secret keeps working until the grace ends; the token's id, name, scope and expiry stay.

```ts sample
import { TokenService } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { DI } from '@spinajs/di';

/** Where the integration reads its token from: a vault or a cloud secret manager. */
export abstract class IntegrationSecrets {
  abstract put(name: string, secret: string): Promise<void>;
}

const ROLLOUT_SECONDS = 3600;

/** Gives the token a new secret; the old one works for another hour, while the deployment picks up the new one. */
export async function rotateIntegrationToken(owner: IdentityRef, tokenId: string, secretName: string): Promise<boolean> {
  const tokens = await DI.resolve(TokenService);
  const secrets = await DI.resolve(IntegrationSecrets);
  const result = await tokens.rotate(owner, tokenId, { now: new Date(), purpose: 'request' }, { graceSeconds: ROLLOUT_SECONDS });
  if (!result.ok) {
    // not_found: unknown, revoked, expired, or another owner's token.
    return false;
  }
  await secrets.put(secretName, result.plaintext);
  return true;
}
```

2. End a leaked secret with `revokeByPlaintext`. It needs no owner and no session: the secret is the proof. Call it from the endpoint your secret scanner reports to, or from an operator tool.

```ts sample
import { TokenService } from '@spinajs/authn/contracts';
import { DI } from '@spinajs/di';

// The default authn.token.prefix, then at least 32 random bytes in base64url.
const TOKEN_PATTERN = /spt_[A-Za-z0-9_-]{43,}/g;

/** Revokes every API token found in a leaked text, such as a pasted log or a public commit; answers how many it ended. */
export async function revokeLeakedTokens(text: string): Promise<number> {
  const tokens = await DI.resolve(TokenService);
  const ctx = { now: new Date(), purpose: 'request' as const };
  let revoked = 0;
  for (const [secret] of text.matchAll(TOKEN_PATTERN)) {
    if (await tokens.revokeByPlaintext(secret, ctx)) revoked++;
  }
  return revoked;
}
```

3. End everything an owner holds with `revokeAllFor`. Pass the job or the administrator as `actor`, so audit tells them apart from the owner.

```ts sample
import { TokenService } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { DI } from '@spinajs/di';

/** Incident response: every API and agent token of the account stops. */
export async function revokeAllTokensOf(user: IdentityRef, adminUuid: string): Promise<number> {
  const tokens = await DI.resolve(TokenService);
  return await tokens.revokeAllFor(user, { now: new Date(), purpose: 'request' }, { actor: { type: 'user', id: adminUuid } });
}
```

4. Schedule `npx spinajs authn:token-delete-expired`. Revoked and expired rows are refused on use but stay in `rbac_access_tokens` until the sweep deletes them.

## How it works

```mermaid
sequenceDiagram
  participant Job as Rotation job
  participant S as DbTokenService
  participant V as Secret store
  participant C as Client
  Job->>S: rotate(owner, id, graceSeconds 3600)
  S-->>Job: new plaintext (old hash kept as previous)
  Job->>V: put(new secret)
  C->>S: old secret (validate)
  Note over S: accepted until previous secret grace ends
  C->>V: reads the new secret
  C->>S: new secret (validate)
```

- `rotate` writes the new hash and keeps the old one as the previous secret until `now + graceSeconds`, conditional on the hash it read: of two racing rotations one wins, the other answers `not_found`. `graceSeconds` is a whole number from `0` (the default: the old secret stops at once) to `604800` (seven days).
- `revokeByPlaintext` hashes the secret and finds its token. A previous secret still in grace counts as proof too, and revokes the whole token, new secret included. An unknown, revoked or out-of-grace secret answers `false`, never throws, and publishes nothing.
- Every revoke, rotate and update evicts the token from this process's validation cache at once. Other processes cache a successful validation for up to `authn.token.cache.ttlSeconds`, so they may accept a revoked token for that long; [a transport of the message bus](../../authn/16-credential-changes.md) tells them sooner, and `0` turns the cache off.
- `token.rotate` and `token.revoke` (with `reason: 'self'` for a revoke by plaintext) go to every `AuthnEventListener`.

Details: [Issuing and revoking tokens](../01-token-service.md#rotate-rotateowner-id-ctx--graceseconds-).

## Variations

- **Rotate over HTTP.** The owner can call `POST /user/tokens/:uuid/rotate` with `{ "graceSeconds": 86400 }` from a fresh browser session, and anyone holding a secret can call `POST /auth/tokens/revoke`. See [`@spinajs/authn-http`](../../authn-http/README.md).
- **An operator revoke by id.** `DbTokenService.revokeById(id, ctx, { actor })` revokes a token whoever owns it; `npx spinajs authn:token-delete <uuid>` runs it. It is not part of the `TokenService` contract.
- **Alert on a self-revocation.** An `AuthnEventListener` that sees `token.revoke` with `reason: 'self'` knows a secret leaked; tell the owner. See [React to authentication events](../../authn/recipes/06-react-to-authentication-events.md).
- **No rotation during a freeze.** A before hook on `authn.token.rotate` can refuse it; see the [action hooks example](../10-action-hooks.md#example-no-token-rotation-during-a-deploy-freeze). A revoke by plaintext cannot be refused.

## Pitfalls

- **Expecting rotation to extend the token.** `rotate` keeps the expiry. A token near `maxTtlDays` needs a new token, not a new secret.
- **Losing the new plaintext.** When the write to the secret store fails, a second `rotate` drops the first rotation's previous secret: the client's old secret stops at once. Store the plaintext before anything else can fail, and keep a manual way to hand it over.
- **A long grace after a leak.** The old secret works for the whole grace. After a leak, rotate with `graceSeconds: 0`, or revoke.
- **Revoking for someone else with `revoke`.** `revoke(owner, id, ctx)` is owner-bound: an administrator passes the token's owner, and themselves as `actor`.
- **Several instances.** Without [a transport of the message bus](../../authn/16-credential-changes.md) a revocation reaches other processes only through their cache expiry, and a lost message does so with one too. Keep `authn.token.cache.ttlSeconds` short when that window matters.

## See also

- [Issuing and revoking tokens](../01-token-service.md)
- [CLI commands](../06-cli-commands.md)
- [Action hooks](../10-action-hooks.md)
- [Issue a token that can do only one job](01-issue-a-token-for-one-integration.md)
