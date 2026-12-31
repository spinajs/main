---
"@spinajs/authz-fs": patch
---

`authz.fs.<name>` and `authz.fsAcl` are checked and defaulted by their schemas only: `domain` (`root`), `stampOwner` (`false`) and `list` (`dir`) are schema defaults, a repeated `authz.fsAcl.relations` name is accepted and served once, the package config ships the `authz.fsAcl` defaults, and `parseFsAccessConfig` is removed.
