---
"@spinajs/manifest": patch
---

The authz diff reads an entry's access groups as alternatives, as the policy gate does: an entry with a group of open declarations alone (`Public`, `AllowAnonymous`) is not guarded. Removing such a group is reported as breaking. No manifest the compiler writes today has that shape, so existing diffs do not change.
