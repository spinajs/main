---
"@spinajs/http": patch
---

The package now ships its English and Polish phrases for the HTML error pages (`Not found`, `Forbidden`, `Server error`, ...). A JSON file of the same language in your own directory of `system.dirs.locales` replaces a phrase. Every application with `@spinajs/http` and `@spinajs/intl` now has an `en` and a `pl` table: check a requested language against `intl.locales`, not against the keys of `Intl.Locales`.
