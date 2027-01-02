---
"@spinajs/orm-http": patch
---

The manifest records that `PaginationDTO.page` starts at 0, so a generated client reads the first page of a list first.
