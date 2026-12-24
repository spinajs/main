---
"@spinajs/cli": patch
---

`spinajs upgrade` no longer loads the app's configuration, so it starts while the compiled `lib/config` still holds 3.x code such as `DI.setESMModuleSupport()`. It reads no manifest and sends no usage data.
