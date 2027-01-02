# Let a service call your API with its own key

A deploy bot, a CI runner or a partner backend needs to call your API without a password or a long-lived token. Give it an Ed25519 key pair: the private key stays on its host, you register the public key, and the service signs a short JWS for every request. A stolen request cannot be replayed, and revoking the key stops the service on its next call.

## When to use

- Machine-to-machine calls where a shared API token would be a long-lived secret on both sides.
- You want to rotate or revoke a service's access without redeploying the server.
- A service should never get more than a fixed set of roles, whatever its owner record allows.

## What you need

- Packages: `@spinajs/authn-keys`, `@spinajs/authn`, `@spinajs/authn-http`, `@spinajs/authn-orm` (it stores each assertion's `jti` once, see [Replay protection](../07-replay-protection.md)) and an ORM driver.
- A `PrincipalFactory` that builds principals for `service` identities. `UserPrincipalFactory` of `@spinajs/users` builds user principals only and throws for anything else.

## Steps

1. Turn the strategy on. List `keys-jws` in `authn.strategies` and set the audience: the public URL clients call. `JwsAssertionStrategy` refuses to boot without it.

```ts
authn: {
  strategies: [
    { name: 'local', service: 'LocalPasswordStrategy' },
    { name: 'keys-jws', service: 'JwsAssertionStrategy' },
  ],
  keys: {
    assertion: { audience: 'https://api.example.com', maxLifetimeSeconds: 60 },
  },
}
```

2. Build principals for services. This factory hands users to `UserPrincipalFactory` and builds a plain principal for a `service` identity. It keeps the ceiling, so the key's `scope` limits what authorization grants. Import the file after `@spinajs/users`: the last registration of `PrincipalFactory` wins.

```ts sample
import { Autoinject, Injectable } from '@spinajs/di';
import { PrincipalFactory } from '@spinajs/authn';
import type { AuthnFacts, Ceiling, IdentityRef, Principal } from '@spinajs/authn';
import { UserPrincipalFactory } from '@spinajs/users';

type Extra = { ceiling?: Ceiling; onBehalfOf?: Principal; delegation?: 'inherit' | 'intersect'; attributes?: Readonly<Record<string, unknown>> };

@Injectable(PrincipalFactory)
export class AppPrincipalFactory extends PrincipalFactory {
  @Autoinject(UserPrincipalFactory)
  protected Users!: UserPrincipalFactory;

  async principalOf(id: IdentityRef, facts: AuthnFacts, extra: Extra): Promise<Principal> {
    if (id.type !== 'service') {
      return this.Users.principalOf(id, facts, extra);
    }
    return {
      type: 'service',
      id: id.id,
      authenticated: true,
      source: 'token',
      attributes: { ...(extra.attributes ?? {}) },
      authn: facts,
      ...(extra.ceiling ? { ceiling: extra.ceiling } : {}),
    };
  }
}
```

3. Make the key pair on the service's host. The `kid` is the RFC 7638 thumbprint of the public key, which is also what the registry uses when you give none. Only the public PEM leaves the host.

```ts sample
import { generateKeyPairSync } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { thumbprint } from '@spinajs/authn-keys/signer';
import type { PrivateJwk } from '@spinajs/authn-keys/signer';

/** Writes the private JWK (with its kid) for the bot and returns the public PEM to register. */
export function createDeployBotKey(privateJwkPath: string): { kid: string; publicPem: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const { x, d } = privateKey.export({ format: 'jwk' });
  if (!x || !d) {
    throw new Error('Ed25519 export without x or d');
  }
  const kid = thumbprint({ kty: 'OKP', crv: 'Ed25519', x });
  const jwk: PrivateJwk = { kty: 'OKP', crv: 'Ed25519', kid, x, d };
  writeFileSync(privateJwkPath, JSON.stringify(jwk), { mode: 0o600 });
  return { kid, publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString() };
}
```

4. Register the public key on the server, with a name and an expiry:

```sh
npx spinajs authn:key-add service deploy-bot --file deploy-bot.pub.pem --name "deploy-bot eu-1" --expires 2027-06-01T00:00:00Z
```

5. Sign every request on the client. `LocalJwsSigner` writes exactly the header the server accepts; `assertionIssuer` builds `iss` as `service:deploy-bot`. Both come from `@spinajs/authn-keys/signer`, which loads no ORM. A new `jti` per request is required: the server accepts each one once.

```ts sample
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { LocalJwsSigner, assertionIssuer } from '@spinajs/authn-keys/signer';
import type { PrivateJwk } from '@spinajs/authn-keys/signer';

const API = 'https://api.example.com';

export class DeployBotClient {
  private readonly signer: LocalJwsSigner;

  constructor(privateJwkPath: string) {
    this.signer = new LocalJwsSigner([JSON.parse(readFileSync(privateJwkPath, 'utf8')) as PrivateJwk]);
  }

  async post(path: string, body: unknown): Promise<Response> {
    const now = Math.floor(Date.now() / 1000);
    const jws = await this.signer.sign(
      { iss: assertionIssuer({ type: 'service', id: 'deploy-bot' }), aud: API, iat: now, exp: now + 60, jti: randomUUID() },
      { typ: 'spinajs-client+jwt' },
    );
    return fetch(`${API}${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${jws}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }
}
```

6. Read the caller in the route. `@Identity()` gives the key's owner and how it signed in.

```ts sample
import '@spinajs/authn-http';
import { Authenticated, Identity } from '@spinajs/authn-http';
import type { AuthnIdentity } from '@spinajs/authn-http';
import { Forbidden } from '@spinajs/exceptions';
import { BaseController, BasePath, Body, Ok, Policy, Post } from '@spinajs/http';

@BasePath('deployments')
@Policy(Authenticated)
export class DeploymentController extends BaseController {
  @Post('/')
  public async start(@Identity() who: AuthnIdentity, @Body() release: { version: string }) {
    if (who.identity.type !== 'service' || who.facts.method !== 'jws') {
      throw new Forbidden('deployments are started by services only');
    }
    return new Ok({ startedBy: who.identity.id, version: release.version });
  }
}
```

## How it works

```mermaid
sequenceDiagram
  participant B as Deploy bot
  participant X as AuthorizationBearerExtractor
  participant A as AuthnService
  participant J as JwsAssertionStrategy
  participant R as KeyRegistry
  participant N as NonceStore
  B->>X: Authorization: Bearer <jws> (typ spinajs-client+jwt)
  X->>A: { kind: 'jws-assertion', jws }
  A->>J: verify(credentials, ctx)
  J->>R: byId(kid), usable keys only
  J->>J: signature with the key's algorithm, iss, aud, iat, exp
  J->>N: claim the jti once
  J-->>A: identity service:deploy-bot, method jws, ceiling = key scope
  A->>A: principalOf(result) through PrincipalFactory
```

`authn-http` tells an assertion from an API token or a JWT by the header `typ`, so all of them share `Authorization: Bearer`. The strategy reads the key through the registry, verifies with the key's own algorithm, checks that `iss` names the key's owner, then claims the `jti`. No session is created: every request carries its own proof. See [JWS client assertions](../05-jws-assertions.md).

## Variations

- **Cap what the key may do.** Register from code to give the key a `scope`, which becomes the principal's ceiling: `registry.register({ owner: { type: 'service', id: 'deploy-bot' }, actor: admin, jwk, scope: { roles: ['deployer'] } }, ctx)`. The CLI takes no scope. See [Register an agent key from an admin service](../02-key-registry.md#register-an-agent-key-from-an-admin-service).
- **Bind the body too.** An assertion proves who calls, not what the body says. With [HTTP message signatures](../06-http-signatures.md) (`keys-httpsig`) the signature covers the method, the URL and a `Content-Digest` of the body. It needs `authn.http.publicOrigin`.
- **Authenticate a message that is not an HTTP request.** Pass the assertion to `AuthnService.authenticate({ kind: 'jws-assertion', jws }, { now: new Date(), purpose: 'request' })` and read `identity` from a `success` result, for example for a socket handshake.
- **Rotate without downtime.** Register the new key next to the old one, switch the client, watch `authn:key-list` until the old key's "last used" stops moving, then `authn:key-revoke`. See [Rotate a service key](../02-key-registry.md#rotate-a-service-key).

## Pitfalls

- **Signing once and reusing the token.** The second request with the same `jti` fails as a replay. Sign per request.
- **An audience that differs by a character.** `aud` must equal `authn.keys.assertion.audience` exactly; a trailing `/` fails with `wrong_audience`.
- **A fast client clock.** An `iat` more than `authn.keys.assertion.skewSeconds` (30) ahead of the server fails as `not_yet_valid`.
- **Keeping only `UserPrincipalFactory`.** The key verifies, then building the principal throws, because that factory builds user principals only. Register a factory that knows `service`, as in step 2.
- **Registering the same public key for two services.** The `kid` and the thumbprint are unique across all owners: the second registration is a `duplicate`. Make one key pair per host.

## See also

- [Key registry](../02-key-registry.md)
- [Setup and configuration](../01-setup-and-configuration.md)
- [Principal and authorization](../../authn/07-principal-and-authz.md)
- [Add a login method of your own](../../authn/recipes/02-add-a-login-method.md)
- [API tokens in `@spinajs/authn-token`](../../authn-token/README.md), the simpler choice when a shared secret is acceptable
