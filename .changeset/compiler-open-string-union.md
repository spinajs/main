---
"@spinajs/compiler": patch
---

The schema of `string & {}` and of a branded string is a plain string. A union such as `'user' | (string & {})` refused every value outside its literals, so an app that boots from a manifest answered 400.
