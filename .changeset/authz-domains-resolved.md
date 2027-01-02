---
"@spinajs/authz": major
"@spinajs/authz-orm": patch
"@spinajs/users": patch
---

`AuthzDomains.resolved(name)` returns the booted `AuthzService` of a domain, or `undefined` before the boot. It never boots one, so a class that injects `AuthzDomains` can ask whether authz is running.

**Breaking:** an own subclass of `AuthzDomains` must implement `resolved(name)`.

`authz()` works with every registered `AuthzDomains`, not only the default class. For the root domain its error before the boot now names `AuthzDomains.service("root")` instead of `DI.resolve(AuthzService)`; both boot it. `requestScope()` is typed as always having a `cache`.
