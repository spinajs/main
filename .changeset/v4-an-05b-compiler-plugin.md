---
"@spinajs/ai-tools": minor
---

`@spinajs/ai-tools` ships a compiler plugin (`@spinajs/ai-tools/compiler`). `spinajs build` records every `@AiTool`, `aiToolForRoute` and `defineAiTool` of a package in the manifest section `aiTools`: what the tool runs, its effect, origin, access and schemas. A mark the build cannot read or place is a build error (`AIT100` to `AIT102`). `@spinajs/compiler-api`, `@spinajs/manifest` and `@spinajs/util` are optional peer dependencies.
