---
"@spinajs/cache-http": minor
---

A request with a body runs uncached on every route with `@ResponseCache`: the body is not in the key, so no stored reply and no early 304 answers it, and its reply is not kept. The route logs a warning the first time. A per-principal route that declares a body argument (`@Body`, a form, a file, the raw body, `@ContentDigest`, `@RequestStream`) no longer fails its registration; its requests without a body are cached. A `'tenant'` or `'shared'` route with such an argument still fails it.
