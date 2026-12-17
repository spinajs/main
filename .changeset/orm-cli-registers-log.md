---
"@spinajs/orm-cli": patch
---

`spinajs migrate-up` and the other migration commands no longer crash with `this.Log.trace is not a function` in an app whose `spinajs` run imports no `@spinajs/log`. The commands and the ORM log through `@Logger`, and nothing registered a `Log` implementation: the command files imported only `@spinajs/log-common`. They now import `@spinajs/log`, as the command files of the other packages do, so the run reports its real outcome (for example `ORM connection driver orm-driver-sqlite not registered`). `@spinajs/log` is a new dependency of `@spinajs/orm-cli`.
