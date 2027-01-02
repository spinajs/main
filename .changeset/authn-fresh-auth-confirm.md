---
'@spinajs/authn': minor
'@spinajs/authn-http': patch
---

`FreshAuthCheck.confirm(session, password, ctx, maxAgeSeconds?)` checks for a recent login, or verifies the password the user sent, and answers what is missing: `session_required`, `fresh_mfa_required`, `fresh_auth_required` or `reauth_failed`. `passwordCredentials(session, password, ctx)` builds the password credentials of the session's identity.

- `FreshAuthCheck` now needs a registered `IdentityStore`, as `AuthnService` already does.
- The routes of `@spinajs/authn-http` use it; their answers and audit events are the same.
