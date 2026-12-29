---
"@spinajs/codemods": patch
---

`spinajs upgrade --to 4` writes every note of a line. When one line held two paths it could not rewrite, such as two `import('@spinajs/.../lib/mjs/...')` calls in one list, only the last one got its `// TODO(spinajs-4)` comment.
