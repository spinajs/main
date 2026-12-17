---
"@spinajs/cli": patch
---

From the 3.x merge-up (#936): bootstrappers registered by config files or `system.cli.imports` modules run once, tracked by class. The bin repeats its pass after the configuration boot until no new bootstrapper is found, so one that a late bootstrapper registers by importing its module runs too, and a list resolved again never runs a bootstrapper twice.
