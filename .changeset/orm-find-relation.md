---
"@spinajs/orm": patch
---

A relation name is matched the same way everywhere: without regard to letter case and to spaces around it. `orWhere('Rel .Column', ...)` finds the relation now, `order('Rel .Column')` refuses a to-many relation in this spelling too, and `populate()` no longer adds it twice when two calls spell it differently. The errors for an unknown relation name the model; they said `Function`.
