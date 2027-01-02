---
"@spinajs/authn-http": patch
---

Logout, `DELETE /user/sessions`, `DELETE /user/sessions/:handle`, the admin route that ends a user's sessions and the login routes end a session through one service, which runs the hooks, revokes and writes the audit entry. Hooks, audit entries and answers are unchanged.
