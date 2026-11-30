---
"@spinajs/compiler": patch
---

`// spinajs-tenancy-ignore TENnnn: reason` is read by the reader of `// spinajs-authz-ignore`: from real `//` comments only, at the start of the comment. A marker inside a string, a template literal or a block comment, or after other words of a comment, no longer counts.
