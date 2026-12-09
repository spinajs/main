---
'@spinajs/http-swagger': patch
---

The request body of a route whose only `@Body()` argument is a `DateTime`, or a type whose hydrator declares `ReadsValue`, is documented as an object with one field of the argument's name, as `@spinajs/http` reads it (`{"at": "..."}`), not as the bare value. The field is required only with `@Body({ required: true })`.
