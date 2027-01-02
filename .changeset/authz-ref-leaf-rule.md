---
"@spinajs/authz": patch
---

`bindRefs` counts a getter that throws in the principal or the env as a missing value, as the condition compiler and the `actor.*` and `scope.*` refs already do. Before, the error came out of `bindRefs`.
