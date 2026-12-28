---
"@spinajs/email": patch
"@spinajs/templates": patch
---

The CLI commands import `Log` and `Logger` from `@spinajs/log`, which both packages list as a dependency, not from `@spinajs/log-common`, which they do not list. An installation that hides unlisted packages (pnpm, Yarn PnP) can load the commands.
