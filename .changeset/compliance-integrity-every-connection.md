---
"@spinajs/compliance": patch
---

The `integrity` section verifies a sealed trail on every connection that holds its table, with one verdict per trail and connection; a verdict of another connection than the trail's own carries `connection`, and the README names it (`<trail> on <connection> tampered`). Before, a row tampered with on another connection was reported intact.
