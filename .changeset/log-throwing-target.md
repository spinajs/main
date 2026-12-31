---
"@spinajs/log": patch
---

A target, or a filter of one target, that throws synchronously no longer breaks the code that logs: the log call returns and the other targets get the entry. The same holds for the inner targets of `SplitGroupTarget`, and for a fallback of `FallbackGroupTarget` that throws on an entry the primary target gives up. Before, `log.info()` threw the error of the target and the targets after it got nothing; a throwing fallback could end the process with an unhandled rejection.
