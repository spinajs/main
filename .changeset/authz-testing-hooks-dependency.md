---
"@spinajs/authz-testing": patch
---

`@spinajs/hooks` is listed as a dependency. The kit imports it at run time, so an install that does not hoist packages (pnpm, Yarn PnP) could not load it.
