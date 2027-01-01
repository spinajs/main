---
"@spinajs/configuration": patch
---

`@AutoinjectNamedService` and `resolveNamedService` with a picker as `default` throw `InvalidOption` when the path is unset and a registration has no name: a value, or a factory written as `DI.register(() => new Store()).as(Type)`. The picker sees names only, so it used to choose another registration without a word. This concerns `throttle.service` and `authn.throttle.service`. Register a class or a named function, or set the path.
