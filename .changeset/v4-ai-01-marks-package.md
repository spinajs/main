---
"@spinajs/ai-tools": minor
---

New package `@spinajs/ai-tools`: declarations that say which operations of an app or package an AI agent may call as tools. This first part has the rule for tool names (`TOOL_NAME`, `TOOL_NAME_MAX`, `RESERVED_TOOL_GROUPS`, `toolGroupOf`), the option types of a declaration (`AiToolOptions` with its access, schema, effect and origin types) and `AI_TOOL_DEFAULTS`, the defaults of the options a declaration leaves out. It also exports the types `AiFunctionToolOptions` and `AiFunctionTool`, declared here because `AI_TOOL_TARGETS` of the next pull request names them; their docs page comes with `defineAiTool`.
