# `@spinajs/ai-tools`

Declarations that say which operations of an app or package an AI agent may call as tools.

- `TOOL_NAME`, `TOOL_NAME_MAX`, `RESERVED_TOOL_GROUPS`, `toolGroupOf`: the rule for tool names.
- `AiToolOptions`, `AI_TOOL_DEFAULTS`: what a declaration says about a tool, and the defaults of what it leaves out.
- `@AiTool`, `aiToolForRoute`, `fromArg`: mark a route or a method of a service as a tool.
- `defineAiTool`: declare a plain function as a tool.
- `aiToolMarksOf`, `AI_TOOL_TARGETS`: read the marks of a class, or find every marked class and function tool.
- `@spinajs/ai-tools/compiler`: the compiler plugin that records the marks in the manifest during `spinajs build` and brings the `AIT` rules of `spinajs doctor`.

Full documentation: [`docs/ai-tools`](../../docs/ai-tools/README.md).
