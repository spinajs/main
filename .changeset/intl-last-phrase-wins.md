---
"@spinajs/intl": major
---

When a phrase is defined more than once, the last definition is used: a file of the same format in your own directory of `system.dirs.locales` replaces the text of a package, and a translation source registered after the file sources, such as `DbTranslationSource` of `@spinajs/intl-orm`, replaces the text of the files. Before, the first definition was used. An application that defines a phrase of a package with another text now shows its own.

Migration: JS files are read after all JSON files. If your application overrides a phrase that a package ships in a JS file, and does it in a JSON file, move the phrase to a JS file. Delete a row of `intl_translations` without a text: it now hides the text of the file.
