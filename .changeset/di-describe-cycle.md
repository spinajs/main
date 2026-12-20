---
"@spinajs/di": patch
---

Internal: `DI_DESCRIPTION_SYMBOL` is defined in its own module, descriptor-key.ts, and still exported from the package. container.ts and describe.ts import it from there, so describe.ts no longer reaches the container through decorators.ts and root.ts. No behaviour change.
