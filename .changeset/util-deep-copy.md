---
"@spinajs/util": minor
---

`deepCopy(value, { freeze })` copies plain objects, arrays, `Date`s, `Map`s and `Set`s all the way down and shares class instances and functions with the source, where `structuredClone` loses a prototype and refuses a function. With `freeze: true` the copied objects and arrays are frozen, and data that is already frozen all the way down is returned as it is.
