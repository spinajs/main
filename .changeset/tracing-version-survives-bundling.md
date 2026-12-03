---
"@spinajs/tracing": patch
---

`@spinajs/tracing` no longer fails to load inside a bundle. `VERSION`, the version it gives its tracer, was read with `createRequire(import.meta.url)('../package.json')` at module load; a bundler that inlines the module (esbuild) ships no `package.json` beside it, so every bundled app that reached `@spinajs/tracing` (through `@spinajs/http`, `@spinajs/authn`, `@spinajs/authz` or `@spinajs/http-socket`) exited at start with "Cannot find module '../package.json'". The read is now best effort, as `@spinajs/http` and `@spinajs/cli` read theirs: when the file is missing, or is not `@spinajs/tracing`'s own (one level up from a bundle is usually the application's `package.json`, whose version is never reported as the tracer's), `VERSION` is `'unknown'`, and every span of a bundled application carries `'unknown'` as its instrumentation scope version (`docs/tracing/README.md`, "Bundled applications").
