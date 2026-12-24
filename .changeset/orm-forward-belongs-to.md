---
"@spinajs/orm": patch
---

A model with `@ForwardBelongsTo(forwardRef(() => Target))` no longer fails the boot with `type () => Target not found for relation ...`.
