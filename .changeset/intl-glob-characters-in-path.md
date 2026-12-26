---
"@spinajs/intl": patch
---

The translations of a folder in `system.dirs.locales` whose path holds glob syntax, such as `app[x]`, `app{a,b}` or `app+(a)`, are loaded now. They were left out without a message.
