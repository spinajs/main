---
"@spinajs/orm": patch
---

The eager many-to-many populate (`query.populate('Tags')`) sets a target's `@JunctionTable()` property to the junction row its list keeps, the one `post.Tags.junction(tag)` answers, as the lazy `post.Tags.populate()` does: a change made through `tag.Link` is saved with `post.save()`. Only a property typed as the relation's junction model is set; it used to fill every `@JunctionTable()` property with a separate copy built from this relation's junction columns, also one typed as another junction model. `JunctionModelPropertyHydrator` is deprecated, fills nothing and is no longer registered.
