---
'@spinajs/authn': major
---

`DefaultAuthnService` is split by job. The look-up of an external subject, the linking switches and the link of a login live in an injected service of their own, so a subclass of `DefaultAuthnService` no longer has the protected members `Container`, `Identities`, `Links` and `Linking`. Answers and audit events stay the same.
