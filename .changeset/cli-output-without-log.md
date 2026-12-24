---
"@spinajs/cli": patch
---

`spinajs upgrade`, `configuration:dump`, the `generate:*` commands, `authz:export` and `authz:import` print their result to the terminal (warnings on stderr) instead of the `cli` logger, so they no longer fail with `this.Log.info is not a function` in an app that does not load `@spinajs/log`.
