---
"@spinajs/cli": patch
---

`system.cli.imports` takes its default (`[]`) from the cli schema, and the package config file ships it; the bin no longer has its own fallback.
