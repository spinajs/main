# Sign tokens that other services verify

Your API hands out short tickets that another service must trust: a download link, a report job, a room on a media server. Sign them with a private key from your secret store, publish the public keys at `GET /.well-known/jwks.json`, and let the other service verify the tickets offline. Rotating the key needs no change on the verifier.

## When to use

- One service vouches for a user to another, and the second service must not call back to check.
- You need tickets with a fixed purpose and a short life, not a session or an API token.
- Several verifiers must follow a key rotation without a redeploy.

## What you need

- Packages: `@spinajs/authn-keys` and `@spinajs/authn-http` on the issuing API; `@spinajs/authn-keys` (or any strict JWS library) on the verifier.
- A configuration protocol for your secret store, such as `aws-parameters://` from `@spinajs/configuration-aws-secretmanager-protocol`. See [Keep secrets out of config files](../../configuration/recipes/03-keep-secrets-out-of-files.md).

## Steps

1. Make a private signing JWK and store its JSON in the secret store. Put a date in the `kid`, so a token header tells which key signed it.

```ts sample
import { generateKeyPairSync } from 'node:crypto';
import type { PrivateJwk } from '@spinajs/authn-keys';

/** Returns the JSON text to store as a secret; it holds the private key. */
export function newSigningJwk(kid: string): string {
  const { x, d } = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });
  if (!x || !d) {
    throw new Error('Ed25519 export without x or d');
  }
  const jwk: PrivateJwk = { kty: 'OKP', crv: 'Ed25519', kid, x, d };
  return JSON.stringify(jwk);
}
```

2. Point `authn.keys.signer` at the secret. At boot `AuthnKeysSignerBootstrapper` builds a `LocalJwsSigner` from it and registers it as `JwsSigner`. A key that does not load fails the boot, naming `authn.keys.signer.keys.<index>`, never the value.

```ts
authn: {
  keys: {
    signer: {
      current: 'tickets-2026-12',
      keys: ['aws-parameters://prod/api/tickets-2026-12'],
    },
  },
}
```

3. Sign the tickets. Give each kind of ticket its own `typ`, so a ticket of one kind never passes as another.

```ts sample
import { randomUUID } from 'node:crypto';
import { Autoinject, Injectable } from '@spinajs/di';
import { JwsSigner } from '@spinajs/authn/contracts';

@Injectable()
export class ReportTicketIssuer {
  @Autoinject(JwsSigner)
  protected Signer: JwsSigner;

  /** A two-minute ticket that lets the report service build one report for one user. */
  public issue(userId: string, reportId: string): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    return this.Signer.sign(
      { iss: 'https://api.example.com', aud: 'report-service', iat: now, exp: now + 120, jti: randomUUID(), sub: userId, report: reportId },
      { typ: 'report-ticket+jwt' },
    );
  }
}
```

4. Publish the public keys. With `@spinajs/authn-http` loaded and a `JwsSigner` registered, `GET /.well-known/jwks.json` lists every configured key, without a private member, cacheable for five minutes. See [JWKS route](../../authn-http/20-jwks-route.md).

5. Verify on the other service. `checkPublicJwk` keeps only the key's own members and takes the algorithm from the key type; `StrictJwsVerifier` checks the header, the signature with that algorithm, then the claims in a fixed order. The service keeps the public keys for five minutes. When they are older than that and the API does not answer, it refuses every ticket, so a key that you remove stops working within five minutes.

```ts sample
import { Autoinject, Injectable } from '@spinajs/di';
import { JwsVerifier } from '@spinajs/authn/contracts';
import type { JwsClaims, JwsKey } from '@spinajs/authn/contracts';
import { checkPublicJwk, isValidKid } from '@spinajs/authn-keys';
import { UnexpectedServerError } from '@spinajs/exceptions';
import { RefreshingCache } from '@spinajs/util';

const ISSUER = 'https://api.example.com';
const KEYS_MAX_AGE_MS = 5 * 60 * 1000;

interface ReportTicket extends JwsClaims {
  readonly sub: string;
  readonly report: string;
}

/** Reads the tickets of the API with the public keys it publishes. */
@Injectable()
export class ReportTickets {
  @Autoinject(JwsVerifier)
  protected Verifier: JwsVerifier;

  private readonly keys = new RefreshingCache({ load: () => this.issuerKeys(), maxAgeMs: KEYS_MAX_AGE_MS });

  /** The ticket's claims, or null when it does not verify. Throws when the API's keys cannot be loaded. */
  public async read(token: string): Promise<ReportTicket | null> {
    const keys = await this.keys.get();
    // After a failed reload the cache still returns the last keys.
    if (Date.now() - this.keys.fetchedAt! >= KEYS_MAX_AGE_MS) {
      throw new UnexpectedServerError('the public keys of the API are too old');
    }
    const result = await this.Verifier.verify<ReportTicket>(token, {
      typ: 'report-ticket+jwt',
      algorithms: ['EdDSA', 'ES256'],
      keys: async (kid) => keys.find((key) => key.kid === kid) ?? null,
      claims: (payload) => (typeof payload.sub === 'string' && typeof payload.report === 'string' ? (payload as unknown as ReportTicket) : null),
      issuer: ISSUER,
      audience: 'report-service',
      now: new Date(),
      skewSeconds: 30,
      maxLifetimeSeconds: 300,
    });
    return result.ok ? result.claims : null;
  }

  private async issuerKeys(): Promise<readonly JwsKey[]> {
    const body = (await (await fetch(`${ISSUER}/.well-known/jwks.json`)).json()) as { keys?: Array<Record<string, unknown>> };
    const keys: JwsKey[] = [];
    for (const entry of body.keys ?? []) {
      const material = checkPublicJwk(entry);
      if (material && isValidKid(entry.kid)) {
        keys.push({ ...material, kid: entry.kid });
      }
    }
    return keys;
  }
}
```

## How it works

- `LocalJwsSigner.sign` writes the header `{ alg, kid, typ }` with `alg` from the `current` key, and the claims as `JSON.stringify` writes them. It refuses claims without string `iss` and `aud` and integer `iat < exp`.
- `publicKeys()` returns the public half of every configured key, the signing one and the ones kept for rotation. The JWKS route copies only `kty`, `crv`, `x`, `y`, `kid`, `alg` and `use`.
- The verifier never takes the algorithm from the token: a header `alg` that differs from the key's is `unknown_key`. The first failing check gives the code: `malformed`, `bad_header`, `unknown_key`, `bad_signature`, `invalid_claims`, `wrong_issuer`, `wrong_audience`, `expired`, `not_yet_valid`. See [JWS and key material](../08-jws-and-key-material.md#strictjwsverifier).

## Variations

- **Rotate the key.** Append the new key's reference to `keys` and deploy; wait five minutes for verifier caches; switch `current`; remove the old key once the longest ticket has expired. For a leaked key, switch and remove in one deploy. See [Rotation runbook](../10-signing-keys.md#rotation-runbook).
- **Keys in code instead of config.** Subclass `LocalJwsSigner` with a no-argument constructor and `@Injectable(JwsSigner)`. Use either this or `authn.keys.signer`, not both: the later registration wins. See [JWS signer: custom implementation](../08-jws-and-key-material.md#jws-signer-custom-implementation).
- **Make a ticket single use.** The verifier checks signature and time only. Claim the `jti` in a `NonceStore` after a successful verification, as the [key strategies do](../07-replay-protection.md).

## Pitfalls

- **Writing the private JWK into a config file.** `keys` is meant for secret references; a key in a committed file is leaked for good. Generate it as in step 1 and store only the reference.
- **Removing the old key with the switch.** Tickets signed just before the deploy then fail with `unknown_key`. Keep the old key in `keys` for at least the longest ticket lifetime.
- **One `typ` for every ticket.** A download ticket could then open a report. Check a distinct `typ` and `aud` per kind.
- **Trusting `alg`, `use` or other members from the JWKS.** `checkPublicJwk` drops them; build verifier keys through it, not from the raw JSON.

## See also

- [Signing keys and rotation](../10-signing-keys.md)
- [JWS and key material](../08-jws-and-key-material.md)
- [JWKS route](../../authn-http/20-jwks-route.md)
- [Let a service call your API with its own key](01-let-a-service-call-your-api-with-its-key.md)
