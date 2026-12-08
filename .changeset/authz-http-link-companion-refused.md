---
"@spinajs/authz-http": minor
---

Under `authz.principals.companions: 'refuse'` `LinkPrincipalSource` no longer passes the session principal to the `LinkResolver` (or to `deadLinkPrincipal`): a share link opened by a signed-in user gives the link's own access, instead of a principal the engine would deny `companions_refused`. A `LinkResolver` of your own then receives `undefined` as the companion. The source reads the root's setting only, so a domain set to `'allow'` under a refusing root also sees link principals without a companion.
