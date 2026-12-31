---
"@spinajs/authn": major
---

`isLenientAuthnEnv` is no longer exported: import `isDevOrTestEnv` from `@spinajs/configuration`. The package uses the shared helpers `KeyedMutex`, `isStrictPlainObject`, `isDefined` and `isDevOrTestEnv` instead of local copies; no other behaviour change.
