# Accept JWTs from a CI system or another issuer

A CI pipeline, a cloud workload or a partner already holds a signed JWT from its own issuer. Accept that JWT as the bearer credential instead of handing out a stored API token: nothing secret is kept on your side, the JWT lives for minutes, and the issuer rotates its own keys. `JwtBearerStrategy` verifies the token against the issuer's JWKS and maps its subject to one of your identities.

## When to use

- GitHub Actions, GitLab CI or another platform can mint an OIDC token for a job, and the job deploys to or calls your API.
- Another company service signs its own JWTs with an asymmetric key and publishes a JWKS.
- A partner hands you one public key and signs short-lived tokens with it.

It does **not** issue JWTs, and it does not take HMAC-signed tokens. Your own users keep sessions or [API tokens](01-issue-a-token-for-one-integration.md).

## What you need

- Packages: `@spinajs/authn-token`, [`@spinajs/authn-orm`](../../authn-orm/README.md) (the `IdentityLinkStore` that maps a JWT subject to an identity) and `@spinajs/users`.
- An identity for the caller, for example a dedicated user per pipeline with only the roles the pipeline needs.
- The issuer's `iss` value, its JWKS URL (or public keys), and the audience you ask the issuer to put into `aud`.

## Steps

1. List the `jwt` strategy and the issuer. Pin `audience` to a value only your API accepts.

```ts sample
import '@spinajs/authn-token';
import type { JwtIssuerConfig } from '@spinajs/authn-token';
import { FrameworkConfiguration } from '@spinajs/configuration';
import _ from 'lodash';

const githubActions: JwtIssuerConfig = {
  issuer: 'https://token.actions.githubusercontent.com',
  audience: 'api://orders',
  jwksUri: 'https://token.actions.githubusercontent.com/.well-known/jwks',
  algorithms: ['RS256'],
};

export class AppConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();

    this.Config = _.merge(this.Config, {
      authn: {
        strategies: [
          { name: 'token', service: 'TokenStrategy' },
          { name: 'jwt', service: 'JwtBearerStrategy' },
        ],
        jwt: { issuers: [githubActions] },
      },
    });
  }
}
```

2. Link the subject the issuer will send to the caller's identity, once, from a setup script or an admin screen. The provider is `jwt:<issuer>` unless the issuer sets its own `provider`. Link the most specific subject the issuer offers: GitHub's `repo:<owner>/<repo>:environment:<name>` lets only jobs of that environment in.

```ts sample
import { IdentityLinkStore } from '@spinajs/authn/contracts';
import { DI } from '@spinajs/di';
import { ResourceDuplicated } from '@spinajs/exceptions';

const GITHUB_ISSUER = 'https://token.actions.githubusercontent.com';

/** Production deploy jobs of one repository sign in as the given deploy user; a second run changes nothing. */
export async function linkDeployJobs(deployUserUuid: string, repository: string): Promise<boolean> {
  const links = await DI.resolve(IdentityLinkStore);
  try {
    await links.link({ type: 'user', id: deployUserUuid }, { provider: `jwt:${GITHUB_ISSUER}`, subject: `repo:${repository}:environment:production` });
    return true;
  } catch (err) {
    if (err instanceof ResourceDuplicated) return false;
    throw err;
  }
}
```

3. In the job, ask the platform for a token with your audience and send it as a bearer. In GitHub Actions the job needs `permissions: id-token: write`:

```yaml
jobs:
  deploy:
    environment: production
    permissions:
      id-token: write
    runs-on: ubuntu-latest
    steps:
      - run: |
          JWT=$(curl -sS -H "Authorization: bearer $ACTIONS_ID_TOKEN_REQUEST_TOKEN" \
            "$ACTIONS_ID_TOKEN_REQUEST_URL&audience=api://orders" | jq -r .value)
          curl -sS -X POST -H "Authorization: Bearer $JWT" https://api.example.com/deployments
```

4. Optional: require a claim on top of the standard checks. Subclass `JwtBearerStrategy`, call `super.verify`, and read the verified claims from `external.claims`. Name your class in the `jwt` entry of `authn.strategies`.

```ts sample
import { JwtBearerStrategy } from '@spinajs/authn-token';
import { AuthenticationStrategy } from '@spinajs/authn/contracts';
import type { AuthnContext, Credentials, StrategyOutcome } from '@spinajs/authn/contracts';
import { Injectable } from '@spinajs/di';

/** Only jobs that run on the main branch get in; config: { name: 'jwt', service: 'MainBranchJwtStrategy' }. */
@Injectable(AuthenticationStrategy)
export class MainBranchJwtStrategy extends JwtBearerStrategy {
  public async verify(c: Credentials, ctx: AuthnContext): Promise<StrategyOutcome> {
    const outcome = await super.verify(c, ctx);
    if (outcome.ok && outcome.external?.claims?.ref !== 'refs/heads/main') {
      return { ok: false, reason: 'invalid_credentials' };
    }
    return outcome;
  }
}
```

## How it works

```mermaid
sequenceDiagram
  participant Job as CI job
  participant A as AuthnService
  participant J as JwtBearerStrategy
  participant K as Issuer JWKS
  participant L as IdentityLinkStore
  Job->>A: Authorization: Bearer eyJ...
  A->>J: verify
  J->>J: pick the issuer by iss
  J->>K: fetch keys (cached)
  J->>J: signature, iss, aud, algorithm, exp, nbf
  J-->>A: external subject, provider jwt:<issuer>
  A->>L: find(provider, subject)
  L-->>A: the deploy user
  A-->>Job: Principal, authn.method jwt
```

- An `spt_…` value goes to `TokenStrategy`; a compact JWT goes to `JwtBearerStrategy`. Both read the same `Authorization: Bearer` header.
- The strategy checks the token only against the issuer its `iss` names, with that issuer's `algorithms`. `exp` is required; `exp` and `nbf` get `clockSkewSeconds` (default `30`) of tolerance.
- The JWKS is cached. A token with an unknown `kid` refetches it, at most once a minute, so the issuer's key rotation needs no change on your side.
- The core finds the link for `(provider, subject)`. No link: the request fails as `not_linked`, and the client gets the same 401 as for a bad token.
- The principal is the linked identity with `authn.method = 'jwt'` and no session.

Details: [JWT bearer](../04-jwt-bearer.md) and [Identity links](../../authn-orm/03-identity-links.md).

## Variations

- **A partner with one fixed key.** Set `keys` with the partner's public JWK instead of `jwksUri`; nothing is fetched. See [Trust a partner's tokens signed with a fixed key](../04-jwt-bearer.md#trust-a-partners-tokens-signed-with-a-fixed-key).
- **The subject in another claim.** `subjectClaim: 'client_id'` reads the subject from that claim instead of `sub`.
- **Create identities on first use.** With `linking: { jit: true }` on the issuer **and** `authn.linking.jit` on, an unlinked subject is provisioned through `IdentityStore.provision`. Keep it off for machine callers: every subject the issuer signs for would get an account.
- **Several issuers.** Add more entries to `authn.jwt.issuers`; each `issuer` and each `provider` must be unique, or the boot fails.

## Pitfalls

- **An audience shared with other services.** With `audience` set to the issuer's own URL, a token minted for any other API of that issuer is accepted. Ask for an audience that names your API.
- **Expecting a token ceiling.** A JWT principal has the full rights of the linked identity; token scopes and authz-rbac's token role rules do not apply. Link it to an identity with only the roles the caller needs.
- **Renaming the issuer or its `provider`.** Links are stored under the provider name; a new name unlinks every subject.
- **Linking a broad subject.** A subject such as GitHub's `repo:<owner>/<repo>:ref:refs/heads/main` lets any workflow on that branch in. Prefer an environment, and protect the environment in the CI platform.
- **A JWKS outage.** Cached keys keep working until the set is 10 minutes old; after that every token of that issuer fails until a fetch succeeds.

## See also

- [JWT bearer](../04-jwt-bearer.md)
- [Identity links](../../authn-orm/03-identity-links.md)
- [Account linking](../../authn/10-account-linking.md) in authn
- [`@spinajs/authn-keys`](../../authn-keys/README.md): machine clients that sign with their own registered keys
