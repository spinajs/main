# Versioning

An instance stays on the version it started with. `@Workflow('order', { version: 2 })` registers a second version;
`start()` uses the highest one unless `{ version }` is given. Keep the old class registered until its instances have
ended, and give every version a class name of its own (`OrderV1`, `OrderV2`): the container knows a class by its name,
so a second workflow class with the same name is refused when its file is loaded. `WorkflowService.health()` lists
instances whose version is no longer registered; the engine skips them and warns once per `leaseTtl`.

Change code under running instances only in a new version. Within one version, a change that adds, removes, renames
or reorders durable calls fails running instances with `NonDeterminismError`. Code outside durable calls may change
freely.

The manifest records every `@Workflow` with the signals it waits for. A workflow is loaded by a scan of the folders
`system.dirs.workflows` lists; a `@Workflow` class outside them stays in the manifest with `mountedBy: 'di'` and the
warning `CMP006`, because it runs only if something else imports it. `manifest:diff` reports as breaking a removed
version (its unfinished instances are stranded), a removed signal, and a signal that newly needs a permission under the
same version; a new signal breaks no one. Doctor:

| Rule | Severity | What |
| --- | --- | --- |
| `WF001` | error | two classes declare one name and version |
| `WF002` | warning | a permissioned wait, while only `DenyAllSignalAuthorizer` is registered |
| `WF003` | info | more than three versions of one workflow registered |
| `WF004` | warning (compiler) | `Date.now()`, `new Date()` or `Math.random()` in `run()` outside a step |
| `WF005` | warning (compiler) | `waitForEvent` with a literal name that contains `#` or `*`, which the runtime refuses |
| `WF006` | warning (compiler) | the `@Workflow` name or version cannot be read at build time; the class is left out of the manifest |
| `WF007` | error (compiler) | a name or version the registry refuses at start (a version that is not an integer of at least 1; a name that is empty, longer than 128 characters, padded with whitespace or holding control characters); the class is left out of the manifest |
