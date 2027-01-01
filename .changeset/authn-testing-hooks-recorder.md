---
"@spinajs/authn-testing": major
---

`ScriptedActionHook` extends `RecordingActionHook` of `@spinajs/hooks/testing`. `calls(action?)` is now the array `calls`: write `hook.calls.filter((c) => c.action === action)`. The type `FlowHookCall` is removed.
