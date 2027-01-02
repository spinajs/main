---
"@spinajs/authz-testing": major
---

`testHost.uninstallHost()` puts the root container back as it was before `testHost.installHost()`. Until now it removed a fixed list of host types, so everything else that a test registered or resolved in root stayed for the next suite. Now all of it goes, and its services and child containers are disposed.

**Migrate:** import a module that registers itself (`@Injectable`, `DI.register`) at the top of the test file. When it is loaded with `import()` after `installHost()`, its registrations go with `uninstallHost()`, and a module runs only once per process.

New: `testHost.setConfig(path, value)` sets a config key and returns its undo. `StepContext.vars` is a map in which a behaviour step keeps a value for a later step of its case; a hand-written `StepContext` must have it.
