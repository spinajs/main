---
"@spinajs/cli": patch
---

`Cli.Commands` lists only `@Command` classes, each once. A directory scan of `system.dirs.cli` also lists exported helper functions, undecorated base classes and every re-export of a class by a barrel, so `Commands` held them too and differed from the manifest's command list. A command a barrel (`index.ts`) re-exported was added to the program twice and shown twice in `--help`; it is now added once. The raw listing moves to the new protected property `Listed`; `Commands` is a getter over it, and the `not marked as command` warning is logged once per class, also for a base class a barrel re-exports. Of a class listed under two names, `Commands` keeps the entry under the class's own name. The `has no exported class` warning, which no listing could reach, is removed.
