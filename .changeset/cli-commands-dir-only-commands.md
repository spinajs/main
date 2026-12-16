---
"@spinajs/cli": patch
---

A directory scan of the built-in commands lists only command classes again. `failsRun()` and `loadVerifyModule()` were exported from modules in the commands directory, so a scan listed them as commands while the compiler's manifest did not, and a booted app's command list differed from the manifest's. Both helpers now live in `verify-module.js` next to the commands directory, which is not scanned.
