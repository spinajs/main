---
'@spinajs/authn': major
---

What follows a session that a login or a second factor has just issued, its principal, the `authn.session.start` hooks and the announcement, lives in an injected service of its own. A subclass of `DefaultAuthnService` no longer has the protected members `Principals` and `AuditLog`, and the start hooks no longer see what its own `principalOf` answers. Answers and audit events stay the same.
