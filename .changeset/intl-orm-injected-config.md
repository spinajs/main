---
"@spinajs/intl-orm": patch
---

`IntlQueryMiddleware` and `TranslationHook` read `intl.defaultLocale` with `@Config()`. Which language a query or an update uses does not change.

Both have a protected member `defaultLocale` now. A subclass that declares a member of that name for something else has to rename it. Code that builds one of them by hand uses `DI.resolve()` instead of `new`.
