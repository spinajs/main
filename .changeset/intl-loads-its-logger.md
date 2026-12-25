---
"@spinajs/intl": patch
---

`@spinajs/intl` works in an application that does not import `@spinajs/log`: it now loads the logger itself. Before, the first locale file stopped the start with `this.Log.trace is not a function`. It also no longer imports two packages that its `package.json` does not list, `@spinajs/log-common` and `@spinajs/configuration-common`, so an installation that hides unlisted packages (pnpm, Yarn PnP) can load it.

An own `Log` that is registered before `@spinajs/intl` loads is now replaced by the one of `@spinajs/log`. Register it after the imports, with `DI.register(MyLog).as(Log)`.
