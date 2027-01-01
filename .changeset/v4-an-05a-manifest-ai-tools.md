---
"@spinajs/manifest": minor
"@spinajs/compiler-api": minor
"@spinajs/compiler": minor
"@spinajs/cli": patch
---

The manifest has a list section `aiTools`: one `AiToolEntry` for each operation marked as a tool for AI agents (`AiToolTarget`, `AiToolAccessEntry` and `AiToolResource` are exported with it). A compiler plugin fills it with `writes: ['aiTools']`; no step of the compiler does, so a fragment without such a plugin is unchanged, hash included. `mergeFragments` lists the tools of the dependencies first.

`manifest:diff` has a section `aiTools`: an added tool, a removed tool (breaking), and a changed target, `effect`, `access`, `origin` or schema. A tool guarded less than before is a widening, so `--fail-on widening` fails on it.

The help of `spinajs manifest:diff --fail-on` names the AI tool widening.
