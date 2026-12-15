---
"@spinajs/compiler": patch
---

`@SocketAccess(...ARGS)` is read through a spread of an array constant. A spread the compiler cannot read no longer records `access: ['undefined']` and no `fields`: it keeps the rule with `access: []`, records `fields: 'filter'` and gets a `CMP001` note. A literal permission written before such a spread (`@SocketAccess('doc:read', ...OPTIONS)`) is kept.
