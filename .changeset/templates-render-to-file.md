---
"@spinajs/templates": patch
"@spinajs/templates-csv": patch
"@spinajs/templates-mjml": patch
"@spinajs/templates-pug": patch
"@spinajs/templates-xlsx": patch
---

`TemplateRenderer.renderToFile()` is no longer abstract: it calls `render()`, creates the output folder and writes the text, so an engine of your own needs only `render()`. The engines no longer log a trace line with their render time; the `template.render` and `template.compile` metrics have it. The `csv-templates` logger is gone: a failed CSV render is logged once, on the `perf` logger. Pug, Handlebars and MJML now write the file asynchronously, so do not render to one path twice at the same time.

An engine that has its own `renderToFile()` keeps working; with `noImplicitOverride` in your tsconfig, add `override` to it.
