---
"@spinajs/compiler": patch
---

`// spinajs-tenancy-ignore TENnnn: reason` is read by the reader of `// spinajs-authz-ignore`: from real `//` comments only, at the start of the comment. A marker inside a string, a template literal, a block or JSDoc comment or JSX text, after other words of a comment, or in a `///` comment no longer counts; `tenancy.ignores` then lists fewer entries. No doctor rule reads them yet.
