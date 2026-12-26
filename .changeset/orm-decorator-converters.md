---
"@spinajs/orm": patch
---

The date markers (`@CreatedAt`, `@UpdatedAt`, `@SoftDelete`, `@Archived`) share one type check, and `@DateTime`, `@Bool`, `@Int64` and `@Set` share one check for a converter that is already there. The messages say "Property" instead of "Proprety".
