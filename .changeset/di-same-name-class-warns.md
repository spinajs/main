---
"@spinajs/di": patch
---

A second class with the name of a registered or cached class now emits a process warning, code `SPINAJS_DI_SAME_NAME`, once per name: when it is registered under a key that already holds the first class, and when it is resolved and served the first class's cached instance. Before, the second class was silently left out or served the first one's instance. Registering the same class again, `{ replace: true }` and a child container's replacement of an ancestor class by name do not warn.
