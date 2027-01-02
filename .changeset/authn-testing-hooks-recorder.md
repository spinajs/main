---
"@spinajs/authn-testing": major
---

`ScriptedActionHook` extends `RecordingActionHook` of `@spinajs/hooks/testing`. `calls(action?)` is now the array `calls`: write `hook.callsOf(action)` for the calls of one action. The type `FlowHookCall` is removed. `KitActionHooks` runs every added `before` hook and rethrows the first error; `KIT_NOT_REFUSABLE` and the option `notRefusable` are removed.
