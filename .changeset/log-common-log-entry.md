---
"@spinajs/log-common": minor
"@spinajs/log": patch
"@spinajs/internal-logger": patch
---

`createLogEntry()` builds the entry of a level method from its arguments, in every call form. `FrameworkLogger` and `InternalLogger` use it instead of a copy each; a `Log` of your own can too. An `undefined` first message argument keeps its place when others follow: `log.info('user %s did %s', undefined, 'login')` writes `user undefined did login`, before `user login did %s`; `log.info('saved', undefined, err)` writes `saved undefined` with the error still attached, before `saved`. An empty message stays an empty string in the entry, before `null`: `log.error(undefined, 'Save failed')` writes ` Save failed`, before `null Save failed`.
