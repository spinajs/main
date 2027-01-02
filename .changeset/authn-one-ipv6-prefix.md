---
"@spinajs/authn": major
"@spinajs/http": major
"@spinajs/authn-http": patch
"@spinajs/authn-keys": patch
"@spinajs/authn-local": patch
"@spinajs/authn-totp": patch
"@spinajs/authn-testing": patch
---

One IPv6 prefix: authn's ip keys use `http.throttle.ipv6Prefix`, as `@RateLimit` and `http.throttle` do, so all of them count the same network. Unset it is 64. Without `@spinajs/http` the key still works, but nothing checks its value. `authn.throttle.ipv6Prefix` is gone: the start refuses it and names the key. Set `http.throttle.ipv6Prefix` instead.

- `http.throttle` refuses a name it does not know, where it used to ignore a typo. An application with an extra key there removes it.
- `ipv6PrefixOf(prefix)` of `@spinajs/authn/contracts` takes one value.
- The authn boot warns once, and `authn:check-config` reports, when `authn.http.trustProxy` and `http.trustProxy` are both set and differ (`proxy`; `authn.http.trustProxy` wins). New export `clientAddressFindings(config)` from `@spinajs/authn/boot`.
