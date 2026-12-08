---
'@spinajs/orm-http': major
---

`@AsModel()` and a `@Body()` typed as a model build the model with `fill()`: a body key that is not a column or relation of the model is dropped.
