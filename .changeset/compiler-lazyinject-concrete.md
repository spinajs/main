---
'@spinajs/compiler': patch
---

`@LazyInject` of a non-abstract class is recorded as `concrete`, as `@Autoinject` already was, so `spinajs doctor` no longer reports DI001 for it: the container constructs such a class without a registration. Found on `MjmlRenderer` of `@spinajs/templates-mjml`, which lazily injects `Templates`.
