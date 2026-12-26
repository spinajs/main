---
"@spinajs/orm": major
---

`@HasManyToMany` no longer accepts the option `orphan`. Nothing read it: a member removed from the relation always lost its junction row only, and the target row stayed. That does not change.

Migration: delete the option; TypeScript reports it. To delete the target too, call `destroy()` on it.

- Before: `@HasManyToMany(PostTag, Tag, { orphan: OrphanPolicy.Delete })`
- After: `@HasManyToMany(PostTag, Tag)`
