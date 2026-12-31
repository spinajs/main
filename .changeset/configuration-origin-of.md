---
"@spinajs/configuration": minor
"@spinajs/configuration-common": minor
---

`Configuration.originOf(path)` names the layer that set a value: `'default'`, `'file'` (a config file of the application), `'runtime'` (`set()`, `merge()`, `onLoad()`) or the class name of another source. It loads no lazy value. A configuration that keeps no origins, the browser one included, answers `undefined`.
