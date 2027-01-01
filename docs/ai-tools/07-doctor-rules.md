# Doctor rules

`spinajs doctor` checks the AI tools of an app with four rules. They find a tool that does not state who may call it, two tools with one name, and a service or function tool without a description or an output schema.

## How it works

1. `spinajs build` writes one entry per marked tool to the manifest section `aiTools`, see [The compiler plugin](06-compiler-plugin.md).
2. `spinajs doctor` loads the compiler plugin of `@spinajs/ai-tools` and adds its `doctorRules` to the built-in rules.
3. Each rule reads `aiTools` of the merged manifest and reports at the mark of the tool. Every message starts with `AI tool <name>`.

## Rules

| Code | Severity | What it finds | Fix |
| --- | --- | --- | --- |
| [AIT001](../compiler/diagnostics/AIT001.md) | error | A service or function tool without `access`. A route tool without `access` whose route has no `@Access`, on the route or on its controller | Add `access: { permission }` or `access: { public: reason }` to the mark, or `@Access` to the route |
| [AIT002](../compiler/diagnostics/AIT002.md) | error | A tool with the name of another tool. The message names the place of the first one | Rename one of the two |
| [AIT006](../compiler/diagnostics/AIT006.md) | warning | A service or function tool without `description`, or with an empty one | Add `description` to the mark |
| [AIT007](../compiler/diagnostics/AIT007.md) | warning | A service or function tool without an output schema | Add `output` to the mark |

## Important behaviour

- The rules judge the tools of every package in the manifest, see [Exit code](../compiler/doctor.md#exit-code).
- `AIT001` reads `@Access` from the route and its controller in the manifest. A route with only `@Policy`, `@Public` or `@AllowAnonymous` needs `access` on the mark.
- For `AIT002` the first tool is the first one in `aiTools`: the tools of the dependencies come before the app's.
- `AIT006` and `AIT007` do **not** judge a route tool: the manifest describes the route itself (`doc` and `returnType` of the route).
- A mark the build cannot read is [AIT100](../compiler/diagnostics/AIT100.md) and has no entry, so no rule judges it.
- `@AiTool` on a route is judged as a service tool when its controller is an abstract base, or a SpinaJS package's own controller outside its `controllers` dirs: see [what the build records](06-compiler-plugin.md#important-behaviour). `@Access` on the route does not count then. Without `access` and `output` on the mark, such a tool of a package gives `AIT001` and `AIT007` in every app that installs it.
- The rules do **not** check that a permission exists, that a tool has an input schema, or what the code of a tool does.

## Related

- [The compiler plugin](06-compiler-plugin.md): what `spinajs build` records for a mark.
- [spinajs doctor](../compiler/doctor.md): flags, output formats and the exit code.
- [Compiler plugins](../compiler/06-compiler-plugins.md#doctor-rules): how a package ships doctor rules.
