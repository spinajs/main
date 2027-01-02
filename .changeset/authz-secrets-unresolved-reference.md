---
"@spinajs/authz-http": patch
"@spinajs/authz-rbac": patch
---

A secret that cannot be loaded is refused in `authz.http.services[].token`, `authz.http.webhooks[].secret.secret` and `authz.rbac.links.secret`. When the value is still a reference such as `aws-secrets://prod/share-links`, because no imported package registers its protocol, the boot stops with an `InvalidConfiguration` that names the key. A secret that itself begins like `name://` is refused too.

When one of these keys changes, give the services and the receivers of the webhooks the new value, and send open share links again: links made with an earlier `authz.rbac.links.secret` are not found any more.
