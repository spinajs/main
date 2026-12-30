---
'@spinajs/util': minor
---

`holdsLossyNumber(text)` tells whether JSON text holds a number that `JSON.parse` may merge with another one: more than 15 significant digits, or outside the normal range of a double. Use it before you compare two JSON texts by their parsed values. It reads the text once, whatever its length.
