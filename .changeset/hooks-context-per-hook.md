---
"@spinajs/hooks": patch
---

Each `before` hook now gets a context of its own. A hook could replace `ctx.refuse` on the context all hooks shared and so turn a later guard's refusal into a no-op, or keep the context and replace `ctx.input` while a later hook awaited, so the action ran on an input no guard had seen. The runner now takes a hook's `ctx.input` when the hook returns and builds the action's input from the last input it settled. A hook that keeps its context past the call reaches nothing with it.
