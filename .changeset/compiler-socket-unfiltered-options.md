---
"@spinajs/compiler": patch
---

The `unfilteredInput` option of `@SocketAccess` is read as the `fields` option is: through options in a `const`, a spread and a quoted key, which the manifest recorded as filtering before although the payload skips the input field filter. Options that may set it but that the build cannot read, such as a call, are recorded with their source text as the reason and get a `CMP001` note. The value of `authz.entryPoints[].access` changes for such entry points; no build that passed now fails.
