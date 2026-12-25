---
"@spinajs/configuration": patch
---

`BrowserFrameworkConfiguration` drops the `$branches` key of its sources, as documented. Before, `get('$branches')` answered the raw values of every branch.
