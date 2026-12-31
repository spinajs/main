---
"@spinajs/validation": patch
---

A schema folder with brackets in its path, such as `app [v2]/schemas`, loads its files; before, it loaded nothing and logged nothing. The files are listed with Node's own `readdir`, so `glob` is no longer a dependency of `@spinajs/validation`, and a single-file bundle reads schema folders without it. A linked folder is now read with its subfolders.
