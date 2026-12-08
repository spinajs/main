---
"@spinajs/orm-http": minor
---

A relation filter column (`Author.Name`) ORed with other entries compiles to an `EXISTS` over the relation inside the filter group instead of throwing `InvalidArgument`. At a level ANDed with everything it still populates the relation on the root query.
