#!/usr/bin/env node
// Runs the TypeScript source through Node's built-in type stripping (Node >= 22.18).
const { createLogger } = await import('../src/log.ts');
const { runBuildCacheCli } = await import('../src/build-cache-cli.ts');
process.exitCode = await runBuildCacheCli(process.argv.slice(2), {
  log: createLogger(),
  stdout: (line) => process.stdout.write(`${line}\n`),
});
