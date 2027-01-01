---
"@spinajs/authn-testing": major
---

`ScriptedActionHook` extends `RecordingActionHook` of `@spinajs/hooks/testing`. `calls(action?)` is now the array `calls`: write `hook.calls.filter((c) => c.action === action)`. The type `FlowHookCall` is removed. `KitActionHooks` asks `ctx.refusable` which actions cannot be refused; `KIT_NOT_REFUSABLE` and the option `notRefusable` are removed.
