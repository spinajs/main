---
"@spinajs/compiler": minor
"@spinajs/cli": patch
---

Compiler plugins take part in schema derivation and in `spinajs doctor`. A plugin's `schema` hooks leave members of its base classes out of object schemas, give its own types their schema, and name the types that only wrap a payload. `spinajs doctor` runs the `doctorRules` of the plugins in the app's dependency closure after the built-in rules, and reports a plugin it could not load as an error; without a `package.json` at the app root it runs the built-in rules and says why no plugin was listed. A schema hook that throws is reported against its plugin (`PLG011`).
