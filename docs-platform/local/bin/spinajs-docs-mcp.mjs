#!/usr/bin/env node
// Runs the TypeScript source through Node's built-in type stripping (Node >= 22.18).
const { main } = await import('../src/main.ts');
process.exitCode = await main(process.argv.slice(2), process.env);
