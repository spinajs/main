---
"@spinajs/authn-http": patch
---

The steps of a self-service registration (password policy, `authn.registration` hooks, registrar, audit entry) moved from the controller of `POST /auth/register` to a service. Answers, hooks and audit entries are unchanged.
