---
"@spinajs/http": patch
---

A `http.cookie.secret` that cannot be loaded is refused. When the value is still a reference such as `aws-secrets://prod/cookie-secret`, because no imported package registers its protocol, the boot stops with an `InvalidConfiguration` that names the key: import the package that registers the protocol in a config file, so that the `spinajs` commands see it too. A secret that itself begins like `name://` is refused too: generate another one.

When `http.cookie.secret` changes, cookies signed with an earlier secret do not verify any more: users sign in again.
