---
"@spinajs/compiler": patch
---

`@spinajs/compiler` builds again: the bounded unwrap of a nullable `Promise` (`Promise<P> | null`) takes its nesting depth and the plugins' schema hooks together, so a recursive type still stops after 16 nested unions and a wrapper a compiler plugin declares is recognised inside a nullable `Promise` too. A merge had kept only the hooks parameter.
