---
"@spinajs/orm": patch
---

The lazy `ManyToManyRelationList.populate()` (`await post.Tags.populate()`) sets a member's `@JunctionTable()` property typed as the relation's junction model to the junction row it came through, the one `post.Tags.junction(tag)` answers, as the eager `query.populate('Tags')` sets it. It used to leave the property unset.
