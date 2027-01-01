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
| [AIT007](../compiler/diagnostics/AIT007.md) | error | A service or function tool without an output schema | Add `output` to the mark |

## Important behaviour

- The rules judge the tools of every package in the manifest. `spinajs doctor` marks a finding of a package that is not the app's own. Its errors fail the run, its warnings do not count for `--fail-on warning`, see [Exit code](../compiler/doctor.md#exit-code).
- `AIT001` reads the guards of a route from `authz.entryPoints` of the manifest. A route with `@Policy` or `@Public` and no `@Access` needs `access` on the mark.
- `AIT002` compares the names of the whole app. Each package is built alone, so the app's manifest is the first place where the names of two packages meet. The first tool is the first one in `aiTools`, where the tools of the dependencies come before the app's.
- `AIT006` and `AIT007` do **not** judge a route tool: the manifest describes the route itself (`doc` and `returnType` of the route).
- An option that a spread or a shorthand member adds is not in the manifest, so the rules report it as missing. Write `name: value`.
- A build with `--no-schemas` derives no schema of a class. `AIT007` then reports a tool whose `output` is a class.
- `@AiTool` on a route of an abstract base controller is judged as a service tool, and `@Access` on that route does not count: see [what the build records for it](06-compiler-plugin.md#important-behaviour).
- The rules do **not** check that a permission exists, that a tool has an input schema, or what the code of a tool does.
- A name that breaks the [name rule](01-tool-names.md) is not a doctor finding: the mark throws `InvalidArgument` when its file is imported.
- No comment silences these rules: fix the mark or the route.

## Patterns and antipatterns

```ts
// Don't: nothing says who may call the tool, what it is for or what it returns (AIT001, AIT006, AIT007)
@AiTool({ name: 'billing.invoice.archive' })
public async archive(input: ArchiveInvoice): Promise<InvoiceView> {
  return this.Invoices.archive(input.id);
}

// Do
@AiTool({
  name: 'billing.invoice.archive',
  description: 'Archives one closed invoice.',
  access: { permission: 'invoice:update' },
  input: ArchiveInvoice,
  output: InvoiceView,
})
public async archive(input: ArchiveInvoice): Promise<InvoiceView> {
  return this.Invoices.archive(input.id);
}
```

## Related

- [The compiler plugin](06-compiler-plugin.md): what `spinajs build` records for a mark.
- [spinajs doctor](../compiler/doctor.md): flags, output formats and the exit code.
- [Compiler plugins](../compiler/06-compiler-plugins.md#doctor-rules): how a package ships doctor rules.
