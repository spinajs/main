---
"@spinajs/authz-http": minor
---

Under `authz.principals.companions: 'refuse'` `LinkPrincipalSource` no longer passes the session principal to the `LinkResolver` (or to `deadLinkPrincipal`): a share link opened by a signed-in user gives the link's own access, instead of a principal the engine would deny `companions_refused`.
