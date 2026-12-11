#!/usr/bin/env node
// Test stand-in for docs-platform/docs-mcp/bin/spinajs-docs-mcp.mjs: same call, paths from the environment.
const { packageMain } = await import('../../src/packaged/main.ts');
process.exitCode = await packageMain(process.argv.slice(2), process.env, {
  indexDir: process.env.TEST_INDEX_DIR ?? '',
  packageRoot: process.env.TEST_PACKAGE_ROOT ?? process.cwd(),
  packageVersion: process.env.TEST_PACKAGE_VERSION ?? '0.0.0',
});
