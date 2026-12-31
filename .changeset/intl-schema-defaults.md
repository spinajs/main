---
"@spinajs/intl": patch
---

The `intl` configuration schema now fills `defaultLocale` (`'en'`), `locales` (`['en']`) and `queryParameter` (`'lang'`) when they are missing; the code no longer has its own `'en'` fallback.
