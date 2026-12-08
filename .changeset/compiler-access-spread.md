---
"@spinajs/compiler": patch
---

`@Access(...ARGS)` on an HTTP route is read through a spread of an array constant: its permission, `fields` and `also` are recorded as if written inline. A spread the compiler cannot read no longer records `access: ['undefined']` and an unfiltered reply: it keeps the rule with `access: []` (or the literal permission written before the spread), records the `AuthzFieldsMiddleware` so the reply is documented and cached as redactable, and gets one `CMP001` note.
