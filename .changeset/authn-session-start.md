---
'@spinajs/authn': major
---

The principal of an authentication, the `authn.session.start` hooks and the announcement of a session live in an injected service of their own. A subclass of `DefaultAuthnService` no longer has the protected members `Principals` and `AuditLog`, and the start hooks no longer see what its own `principalOf` answers. Answers and audit events stay the same.
