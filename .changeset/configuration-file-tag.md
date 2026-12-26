---
"@spinajs/hooks": major
"@spinajs/configuration": major
"@spinajs/compiler": patch
"@spinajs/replay": patch
---

The key `__file__` has no special meaning in the configuration any more; no source has written it since the file sources stopped doing so. Migration: only a configuration tree built by hand with `__file__` in a section or beside the configuration branches has to leave it out. The `hooks` and `replay` sections refuse it as an unknown key, beside the branches it fails the boot, and a section with a closed schema drops it with a warning.
