---
"@spinajs/configuration": patch
---

`get(path, default)` of the browser configuration answers the default for a lazy value (`ConfigVar`) that is not ready, as the Node configuration does. It answered `null`.
