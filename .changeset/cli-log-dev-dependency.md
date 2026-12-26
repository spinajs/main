---
"@spinajs/cli": major
---

The package no longer installs `@spinajs/log`, and with it `@spinajs/fs`. An application that imports one of them, or runs the `fs-*` commands, lists it in its own `package.json`.
