---
"@spinajs/intl": patch
---

The browser entry can be bundled again. It exported the configuration schema of `intl`, which needs functions that the browser entry of `@spinajs/configuration` does not have, so a bundler stopped with `No matching export`. The schema is now exported by the Node entry only, as in `@spinajs/log`.
