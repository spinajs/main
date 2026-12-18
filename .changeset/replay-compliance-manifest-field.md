---
"@spinajs/replay-orm": patch
"@spinajs/compliance": patch
---

`@spinajs/replay-orm` and `@spinajs/compliance` declare their manifest fragment (`"spinajs": { "manifest": "lib/manifest.fragment.json" }`), so `spinajs build` takes it and `spinajs replay` and `spinajs compliance:evidence` are listed when the app runs under a manifest.
