---
"@spinajs/compiler": patch
---

`@spinajs/compiler` builds again: `unwrapTransparent()` takes the plugin schema hooks and the nested-unwrap depth (`hooks = [], depth = 0`), so a `Promise<P> | null` reads as `P | null` with a plugin's wrapper unwrapped inside it. The merge of #2187 kept only the hooks parameter and left #2014's depth bound without a declaration.
