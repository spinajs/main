---
"@spinajs/authn-session": major
"@spinajs/authn-http": patch
---

Names that only repeated another one are gone from `@spinajs/authn-session`.

**Breaking:**

- `SESSION_IP_KEY`, `SESSION_USER_AGENT_KEY` and `SESSION_PENDING_STEPS_KEY`: use `SessionKeys.Ip.name`, `SessionKeys.UserAgent.name` and `SessionKeys.PendingSteps.name` of `@spinajs/authn/contracts`, or read with `session.ip`, `session.userAgent` and `session.pendingSteps`.
- `refMatches` and `refFromKey`: use `sameRef` and `parsePrincipalKey` of `@spinajs/authn/contracts`. Both take present values only: check for a missing ref, and that a stored key is text, before you call them. `belongsTo` stays.

Loading `@spinajs/authn-http` still registers `DefaultSessionIssuer`, now with an import of its own.
