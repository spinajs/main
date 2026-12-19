---
"@spinajs/configuration-http": patch
---

From the 3.x merge-up (#895). Breaking: a value is validated without type coercion and stored as sent, so `"50"` on a `number` entry answers 400; boolean entries keep accepting 'true', 'false', '1', '0'.
