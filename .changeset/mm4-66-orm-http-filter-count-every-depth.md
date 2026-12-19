---
"@spinajs/orm-http": patch
---

From the 3.x merge-up (#792): Breaking: the 100-filter limit (`MAX_FILTERS`) of `.filter()` counts conditions and groups at every depth, so a request whose conditions and groups add up to more than 100 is refused with `InvalidArgument` (`400`).
