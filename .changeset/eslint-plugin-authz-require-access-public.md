---
"@spinajs/eslint-plugin-authz": patch
---

`require-access` counts `@Public(reason)` of `@spinajs/http` as a guard, on the method or on its class, as the boot report of `@spinajs/authz-http` does. An app no longer lists `Public` in `guardDecorators`.
