---
"@spinajs/templates": patch
---

`template-render`, `render-pdf` and `render-image` fail when the file given with `--model` does not exist. Before, they rendered the template with an empty model and exited with 0. `loadJsonModel()` throws in that case; without a path it still returns `{}`.
