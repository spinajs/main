# `@spinajs/authn-token`

API tokens and JWT bearer authentication behind the contracts of `@spinajs/authn`.

- `DbTokenService`: creates, lists, rotates, narrows and revokes tokens in the `rbac_access_tokens` table. Only the
  SHA-256 of a token is stored; the plaintext is returned once.
- `TokenStrategy`: verifies an API token on every request: revocation, expiry, the owner's status, the profile.
- `JwtBearerStrategy`: verifies JWTs of the issuers in `authn.jwt.issuers`.
- `authn:token-create`, `authn:token-delete` and `authn:token-delete-expired` for the `spinajs` command line.

Import the package once at startup (`import '@spinajs/authn-token';`): the services, the strategies, the model and its
migrations register themselves. A strategy runs only when `authn.strategies` lists it.

Guides: [`docs/authn-token`](../../docs/authn-token/README.md).
