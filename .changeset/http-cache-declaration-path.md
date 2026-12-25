---
"@spinajs/http": patch
---

Without a manifest, route arguments and API documentation work for an application in a folder whose name contains `.js`, such as `/srv/shop.js/`. Before, the declaration files of its controllers were looked up under a wrong path.
