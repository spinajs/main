---
"@spinajs/orm-history": patch
---

The refusal of `@History` on a key that `@Uuid()` stores as bytes now says that history does not track `@Uuid()` byte keys yet, instead of saying such a key has no text (the write capture names it by the dashed uuid). The refusal itself is unchanged.
