---
'@spinajs/replay': minor
---

The manifest of `@spinajs/replay` lists every `replay.*` key with its type, bounds and default, so `generate:config-types` offers them.

`REPLAY_DEFAULTS` is gone: the defaults are those of the configuration schema. `replayLimits()`, and with it `ReplayService.replay()`, throws `InvalidOperation` before a `Configuration` is resolved; it used to answer the defaults. A test that runs a replay boots with `useTestApp()` or resolves its `Configuration` first.
