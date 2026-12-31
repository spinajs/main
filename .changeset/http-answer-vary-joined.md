---
"@spinajs/http": patch
---

A `Vary` that an answer sets in its `Headers` is joined to the one on the reply; neither replaces the other. With `http.cors.origins` or `@Cors`, `new Ok(data, { Headers: [{ Name: 'Vary', Value: 'Accept' }] })` now answers `Vary: Origin, Accept`, so a shared cache keeps the answers for different origins apart. The same holds for the fields an `onAfter` hook adds with `res.vary()`. `*` is still sent alone.

A `'tenant'` or `'shared'` `@ResponseCache` route that sets its own `Vary` is no longer stored when a middleware put `Cookie` or `Authorization` into `Vary`: the reply now says that it depends on them.
