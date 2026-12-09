---
'@spinajs/fs': minor
---

`FsMiddleware` registrations can carry a condition on the action: `@Injectable(FsMiddleware, { when: (t: FsActionTarget) => ... })`. Every file action resolves `Array.ofType(FsMiddleware).for({ filesystems, action })`, so a middleware whose condition rejects the action is neither built nor run. `isEnabled(fs)` keeps working and is asked after `when`. A `@NewInstance()` middleware, until now built and silently left out, runs with one instance per action.
