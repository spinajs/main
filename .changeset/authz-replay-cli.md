---
"@spinajs/authz-replay": minor
"@spinajs/authz-orm": minor
---

`spinajs authz:replay <decisionId>` is a command of `@spinajs/authz-replay` and no longer of `@spinajs/authz-orm`. It replays through the `DecisionReplay` that `@spinajs/authz-replay` registers, the same replay as `spinajs replay authz <decisionId>`, with the same flags (`-f, --format text|json`, `--max-changes <n>`, `--fail-on divergent|unreplayable|never`), output and exit codes as before, and prints the authz report, the body of `GET /authz/decisions/:id/explain`. `@spinajs/authz-replay` adds its `lib/cli/commands` to `system.dirs.cli`; the command imports the package when it runs, not when a `spinajs` run lists the commands, so listing them registers no model. `@spinajs/authz-replay` declares its manifest fragment, so the command is listed under a manifest too.
