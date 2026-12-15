# authn-token recipes

Task-first guides to `@spinajs/authn-token`: scoped API tokens for integrations, short-lived agent tokens, rotation and revocation, and JWTs from issuers you trust.

| Recipe | Use it when |
| --- | --- |
| [Issue a token that can do only one job](01-issue-a-token-for-one-integration.md) | An integration needs an API token limited to some permissions and resources |
| [Give an AI agent a token that acts for a user](02-give-an-agent-a-token.md) | An assistant does one short task on a user's behalf and must never exceed that user |
| [Rotate a token without downtime and shut down a leaked one](03-rotate-and-revoke-tokens.md) | A secret must change while clients keep running, or a leaked secret must stop now |
| [Accept JWTs from a CI system or another issuer](04-accept-jwts-from-another-issuer.md) | A pipeline, a workload or a partner already holds a signed JWT from its own issuer |
