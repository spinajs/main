---
"@spinajs/compliance": patch
---

The `integrity` section verifies a sealed trail on every connection that holds its table, with one verdict per trail and connection; a verdict of another connection than the trail's own carries `connection`, and the README names it (`<trail> on <connection> tampered`). Before, a row tampered with on another connection was reported intact. A trail whose reader verifies no connection is now a `verified: false` row instead of no row.
