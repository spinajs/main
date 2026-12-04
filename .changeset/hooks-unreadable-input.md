---
"@spinajs/hooks": patch
---

A `before` hook that replaces `ctx.input` with an object the runner cannot read (a getter that throws, a `Proxy` whose traps throw) now fails the run with `ActionHookFailed` (reason `'error'`) instead of a plain error, and with `refusable: false` is logged and dropped, so later hooks and the action see the previous input. `authz.check` therefore denies with `hook_error` instead of throwing.
