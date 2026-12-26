---
"@spinajs/compiler": patch
---

`spinajs doctor` reports a rule that throws `null` or `undefined` as `Rule <code> failed: null` and runs the other rules. Before, the doctor itself stopped and all findings were lost. A thrown string is shown instead of `undefined`.
