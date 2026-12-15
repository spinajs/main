---
"@spinajs/orm": major
---

The eager many-to-many populate (`query.populate('Tags')`) sets a target's `@JunctionTable()` property to the junction row its list keeps, the one `post.Tags.junction(tag)` answers, as the lazy `post.Tags.populate()` does: a change made through `tag.Link` is saved with `post.save()`. Only a property typed as the relation's junction model is set; it used to fill every `@JunctionTable()` property with a separate copy built from this relation's junction columns, also one typed as another junction model. `JunctionModelPropertyHydrator` is deprecated, fills nothing and is no longer registered; it is removed in 5.0.

Major, by the practice of #1417: a `save()` after an eager populate now writes an edit made through a `@JunctionTable()` property, a property typed as another junction model now reads `undefined`, and a default `ModelHydrator` registration is removed. See `docs/upgrading/4.0.md`, "`@JunctionTable()` properties hold the list's junction row".
