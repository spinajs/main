---
'@spinajs/compliance': patch
---

The `integrity` section verifies every connection that holds a sealed trail's table again, one verdict per connection, as #2630 made it; the merge of #2604 had put back the single `verify()` of the trail's own connection.
