#!/usr/bin/env node
// Runs the TypeScript source through Node's built-in type stripping (Node >= 22.18).
const { runBuildIndexCli } = await import('../src/build-index-cli.ts');
process.exitCode = await runBuildIndexCli(process.argv.slice(2), {
  env: process.env,
  log: (line) => console.log(line),
});
