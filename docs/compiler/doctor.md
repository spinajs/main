# spinajs doctor

`spinajs doctor` reads `app.manifest.json`, which `spinajs build` writes, and reports mistakes that would otherwise show up as a 500 at run time or not at all.

```bash
spinajs build
spinajs doctor                       # text, fails on errors
spinajs doctor --config              # also checks the manifest against the loaded configuration
spinajs doctor --format github       # GitHub Actions annotations
spinajs doctor --fail-on warning     # also fails on warnings of the app
spinajs doctor --manifest dist/app.manifest.json
```

The command is part of `@spinajs/cli` and needs `@spinajs/compiler` as a dev dependency. Every flag is in the [command reference](../cli/08-command-reference.md#doctor).

## How it works

1. Doctor reads and validates the manifest. When it cannot, it reports [DOCTOR](diagnostics/DOCTOR.md) and runs no rule.
2. It takes the built-in rules and adds the rules of the app's [compiler plugins](06-compiler-plugins.md#doctor-rules). A plugin that cannot be loaded is reported as an error.
3. Each rule reads the manifest, not your sources. Run `spinajs build` after every change.
4. With `--config`, rules also read the configuration the command booted with. Pass the `--app` and `--env` of the deployment.
5. The findings are sorted by severity, file, line and code, and printed.

## Rules

Each code has a page with an example, the fix and the printed line. [Diagnostic codes](diagnostics/README.md) lists every code with its severity.

| Area | Codes |
| --- | --- |
| Dependency injection: missing registrations, cycles, asynchronous services | [DI001](diagnostics/DI001.md), [DI002](diagnostics/DI002.md), [DI003](diagnostics/DI003.md) |
| Routes: duplicates, missing guards, paths, shadowed routes, arguments, pages | [HTTP001](diagnostics/HTTP001.md), [HTTP002](diagnostics/HTTP002.md), [HTTP003](diagnostics/HTTP003.md), [HTTP004](diagnostics/HTTP004.md), [HTTP005](diagnostics/HTTP005.md), [HTTP006](diagnostics/HTTP006.md), [HTTP007](diagnostics/HTTP007.md) |
| Configuration: schemas, `system.dirs`, conditions, global middlewares | [CFG001](diagnostics/CFG001.md), [CFG002](diagnostics/CFG002.md), [CFG003](diagnostics/CFG003.md), [CFG004](diagnostics/CFG004.md) |
| Builds of dependencies | [BLD001](diagnostics/BLD001.md) |
| Models loaded by a route | [ORM001](diagnostics/ORM001.md) |
| Explicit schemas | [SCH003](diagnostics/SCH003.md) |
| Socket contracts | [SOCK001](diagnostics/SOCK001.md), [SOCK002](diagnostics/SOCK002.md), [SOCK003](diagnostics/SOCK003.md), [SOCK005](diagnostics/SOCK005.md), [SOCK006](diagnostics/SOCK006.md) |
| Authorization | [AUTHZ001](diagnostics/AUTHZ001.md), [AUTHZ002](diagnostics/AUTHZ002.md), [AUTHZ003](diagnostics/AUTHZ003.md), [AUTHZ004](diagnostics/AUTHZ004.md), [AUTHZ005](diagnostics/AUTHZ005.md), [AUTHZ006](diagnostics/AUTHZ006.md), [AUTHZ007](diagnostics/AUTHZ007.md), [AUTHZ008](diagnostics/AUTHZ008.md), [AUTHZ009](diagnostics/AUTHZ009.md) |
| Workflows | [WF001](diagnostics/WF001.md), [WF002](diagnostics/WF002.md), [WF003](diagnostics/WF003.md) |
| `sql` templates, see [SQL rules](10-sql-rules.md) | [SQL001](diagnostics/SQL001.md), [SQL002](diagnostics/SQL002.md), [SQL003](diagnostics/SQL003.md), [SQL004](diagnostics/SQL004.md), [SQL005](diagnostics/SQL005.md), [SQL006](diagnostics/SQL006.md), [SQL010](diagnostics/SQL010.md), [SQL011](diagnostics/SQL011.md) |
| Tenancy, see [Tenancy rules](11-tenancy-rules.md) | [TEN002](diagnostics/TEN002.md), [TEN003](diagnostics/TEN003.md), [TEN004](diagnostics/TEN004.md), [TEN005](diagnostics/TEN005.md), [TEN006](diagnostics/TEN006.md), [TEN007](diagnostics/TEN007.md), [TEN008](diagnostics/TEN008.md), [TEN009](diagnostics/TEN009.md), [TEN010](diagnostics/TEN010.md), [TEN011](diagnostics/TEN011.md), [TEN013](diagnostics/TEN013.md), [TEN014](diagnostics/TEN014.md) |
| Caching, see [Cache rules](12-cache-rules.md) | [CACHE001](diagnostics/CACHE001.md), [CACHE002](diagnostics/CACHE002.md), [CACHE003](diagnostics/CACHE003.md), [CACHE004](diagnostics/CACHE004.md), [CACHE005](diagnostics/CACHE005.md), [CACHE010](diagnostics/CACHE010.md) |
| Compiler plugins of the app | [PLG002](diagnostics/PLG002.md), [PLG003](diagnostics/PLG003.md), [PLG004](diagnostics/PLG004.md), [PLG006](diagnostics/PLG006.md) |
| AI tools, shipped by `@spinajs/ai-tools`, see [Doctor rules](../ai-tools/07-doctor-rules.md) | [AIT001](diagnostics/AIT001.md), [AIT002](diagnostics/AIT002.md), [AIT006](diagnostics/AIT006.md), [AIT007](diagnostics/AIT007.md) |

`HTTP007`, `CACHE005`, `CACHE010`, `AUTHZ001`, `AUTHZ002` and `AUTHZ006` rest on findings `spinajs build` recorded in the manifest. The other codes the build prints, such as [SOCK004](diagnostics/SOCK004.md), are not repeated here.

These rules do nothing without `--config`: `CFG002`, `AUTHZ005`, `AUTHZ008` and the "will not register" part of `CFG003`.

The `HTTP` rules also judge routes a controller inherits. The message names the base (`AppUploads.create (inherited from @spinajs/upload:UploadController)`) and points at the subclass, because that is the code the app can change.

### Own packages

Some rules report only code you can fix: the app itself, and the packages its `package.json` lists.

```json
{ "spinajs": { "doctor": { "ownPackages": ["@acme/*", "acme-tools"] } } }
```

An entry is a package name. `*` stands for any run of characters other than `/`, so `@acme/*` is every package of the scope, `*` every unscoped package and `@*/*` every scoped one, the framework's included. A value that is not a list is ignored. A library is judged only when it ships a [manifest fragment](01-build-api.md#the-fragment-contract).

The list decides two things:

| What | Effect |
| --- | --- |
| Rules that report only own packages | `AUTHZ001`, `AUTHZ002`, `AUTHZ004` to `AUTHZ009`, `TEN002` to `TEN005`, `TEN010`, `TEN011`, `CACHE005`, `CACHE010` and the undecidable part of `CFG003`. `TEN014` reports another package's model only when the model states `rls: true` itself. |
| Warnings that count | `--fail-on warning` and `spinajs build --fail-on-warning` count warnings of own packages only, see [Exit code](#exit-code). |

### Silencing a finding

A comment silences one code on its own line and on the line below it. The reason is required.

| Codes | Comment |
| --- | --- |
| `AUTHZ` | `// spinajs-authz-ignore <code>: <reason>` |
| `TEN`, except `TEN009`, which has no line, and `TEN016` | `// spinajs-tenancy-ignore <code>: <reason>` |
| `SQL001` to `SQL006`, `SQL010` | `-- spinajs-sql-ignore` inside the template; no reason |
| `CACHE003` | `-- spinajs-cache-invalidated` inside the template, once the code calls `CachedModelInvalidator.model()` |
| `ORM101`, `ORM102` | `// spinajs-orm-ignore <code>: <reason>`, see [N+1 diagnostics](n-plus-one.md) |

The other codes have no comment: fix the code.

> [!WARNING]
> An ignore comment hides the finding and changes nothing else. A query without a scope still returns every row.

### DI002 details

See [DI002](diagnostics/DI002.md): which edges make a cycle an error or a warning.

### CFG001 details

See [CFG001](diagnostics/CFG001.md): when a path is covered by a schema.

### CFG004 details

See [CFG004](diagnostics/CFG004.md): which names count as registered.

### SOCK001-SOCK006 details

A contract id is the literal argument of `defineContract('<id>')`, kept as written across packages. Without one it is `<package>:<VARIABLE>`.

The rules compare the derived schemas of the handler and the contract. A payload is compared as a request: the handler must accept what the contract allows. A result is compared as a response: the handler must not return more than the contract promises. A side whose schema is missing or marked `x-explicit: 'partial'` is skipped.

A contract imported from another package is resolved through that package's manifest fragment, by package and export name. When that fails, `spinajs build` reports [SOCK004](diagnostics/SOCK004.md), the controller stays unbound and none of these rules checks it.

### AUTHZ001-AUTHZ009 details

`AUTHZ003` covers every package, because the server denies an unguarded socket entry wherever it is declared. The other rules report [own packages](#own-packages) only.

`AUTHZ001`, `AUTHZ002` and `AUTHZ006` read the findings the flow pass of the build wrote to `authz.findings`; see [Authz flow findings](authz-flow.md). An ignored finding stays in the manifest and is left out of the report.

### SQL001-SQL011 details

See [SQL rules](10-sql-rules.md): the dialect of a connection, what is checked and the known limits.

### Tenancy rule details

See [Tenancy rules](11-tenancy-rules.md): where the rules read isolation, column and `rls`, and what each rule covers.

#### What the tenancy rules do not see

See [What the rules do not see](11-tenancy-rules.md#what-the-rules-do-not-see).

### CACHE001 and CACHE004 details

See [Cache rules](12-cache-rules.md#cache001-and-cache004).

### CACHE003 details

See [Cache rules](12-cache-rules.md#cache003).

### CACHE005 details

See [Cache rules](12-cache-rules.md#cache005).

### CACHE010 details

See [Cache rules](12-cache-rules.md#cache010).

## Output formats

| `--format` | Output |
| --- | --- |
| `text` (default) | One aligned line per finding (severity, code, `file:line:col`, message), then a summary: `2 error(s), 1 warning(s), 1 info`. The location is blank for a finding without a source. A finding of a package that is not the app's own ends with `(from package <name>)`, and the summary counts its warnings apart: `0 error(s), 1 warning(s), 0 info, 26 package warning(s)`. |
| `json` | One line: `{"diagnostics":[...],"summary":{"error":0,"warning":0,"info":0,"packageWarning":0}}`. A finding of another package carries `"fromPackage": true`, and `warning` counts the app's warnings only. |
| `github` | One annotation per finding: `::error file=<file>,line=<line>,col=<col>,title=<code>::<message>`. `warning` gives `::warning` and `info` gives `::notice`. A finding of another package has no `file=`, because its path is relative to that package; the message ends with `(from package <name> <file>:<line>)`. There is no summary line. |

## Exit code

`1` when a finding reaches the `--fail-on` severity (`error` by default), otherwise `0`.

- An error counts wherever its source is. A route clash or a missing registration stops the app, whichever package declares it.
- With `--fail-on warning`, a warning counts when it has no source or its source is an [own package](#own-packages). A warning of another package is printed and does not count, because only its maintainers can fix it.
- An `info` never counts.

To make every package's warnings count, list every package as the app's own:

```json
{ "spinajs": { "doctor": { "ownPackages": ["*", "*/*"] } } }
```

`*` never crosses a `/`, so scoped packages need the second pattern.

## Writing a rule

A rule is an object `{ code, describe, run(manifest, ctx) }` that returns diagnostics. Two ways to run your own:

- from a script, next to the built-in rules: [Add your own rule to the doctor](recipes/05-add-a-doctor-rule.md), with the functions in [Doctor API](09-doctor-api.md);
- from a package, in every app that allows it: `doctorRules` of a [compiler plugin](06-compiler-plugins.md#doctor-rules). The `AIT` rules of `@spinajs/ai-tools` are shipped this way: [Doctor rules](../ai-tools/07-doctor-rules.md).

## Related

- [Diagnostic codes](diagnostics/README.md)
- [Find and fix wiring mistakes with spinajs doctor](recipes/01-fix-doctor-findings.md)
- [Gate a CI pipeline on spinajs commands](../cli/recipes/08-gate-ci.md)
