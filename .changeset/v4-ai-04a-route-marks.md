---
"@spinajs/ai-tools": minor
---

`@spinajs/ai-tools`: `@AiTool` marks an instance method (a controller route or a service method) as a tool for AI agents, `aiToolForRoute` declares a tool for a route of a controller the caller does not own, and `fromArg` names a resource whose id is an argument of the tool. `aiToolMarksOf(Class)` reads the marks of a class and of the classes it extends; the DI value map `AI_TOOL_TARGETS` lists every marked class by tool name. A bad tool name, a name another class has, or a mark on a static method throws `InvalidArgument` when the module loads.
