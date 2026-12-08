---
"@spinajs/hooks": patch
---

A `before` hook that makes `ctx.input` unreadable in place (a throwing getter defined on the object it was given), or leaves a throwing getter on a mutable key that a spread does not see, now fails a refusable action with `ActionHookFailed` (reason `'error'`) instead of a plain error; with `refusable: false` the failure is logged and later hooks and the action see a copy of the input as it was before that hook. An input that turns unreadable only after every `before` hook ran fails a refusable action the same way and leaves any other action to run on its original input.
