---
"@spinajs/intl": patch
---

`__()` and `__n()` look a phrase that the chosen locale lacks up in the table of `intl.defaultLocale` before they return the phrase itself. Before, only a locale without any table fell back. An application whose keys are English text and whose default language is not English now shows the default language, not the key, for a phrase its English table lacks: add the phrase to that table.
