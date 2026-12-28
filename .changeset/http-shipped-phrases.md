---
"@spinajs/http": patch
---

The package now ships its English and Polish phrases for the HTML error pages (`Not found`, `Forbidden`, `Server error`, ...). They win over the same phrase in a file of your own; `docs/intl/03-translation-sources.md` shows how to override one. Every application with `@spinajs/http` and `@spinajs/intl` now has an `en` and a `pl` table: check a requested language against `intl.locales`, not against the keys of `Intl.Locales`.
