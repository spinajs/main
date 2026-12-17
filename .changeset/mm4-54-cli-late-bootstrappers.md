---
"@spinajs/cli": patch
---

From the 3.x merge-up (#936): bootstrappers registered by config files or `system.cli.imports` modules run once, tracked by class, also one that such a bootstrapper registers by importing its module.
