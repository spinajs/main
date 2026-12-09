import { parseArgs } from 'node:util';

import { CliUsageError, DEFAULT_HTTP_PORT, parsePort } from '../args.ts';

export interface PackageOptions {
  http: boolean;
  port: number;
  project: string | undefined;
  /** undefined: neither flag given, DOCS_MCP_EXECUTE decides. */
  execute: boolean | undefined;
  printConfig: boolean;
  help: boolean;
  version: boolean;
}

export const CHECKOUT_ONLY_FLAGS = ['repo', 'index', 'cache-dir', 'no-watch', 'site-origin', 'repo-url'] as const;

export const PACKAGE_USAGE = [
  'usage: spinajs-docs-mcp [options]      (SpinaJS docs bundled with this package)',
  '  --project <dir>       project whose node_modules/@spinajs version the docs are checked against',
  '                        (default: the project this package is installed in, CLAUDE_PROJECT_DIR, the cwd)',
  '  --http                serve Streamable HTTP on 127.0.0.1 instead of stdio',
  `  --port <n>            HTTP port (default ${String(DEFAULT_HTTP_PORT)}; 0 picks a free port)`,
  '  --no-execute          do not offer the execute (Code Mode) tool; or DOCS_MCP_EXECUTE=off',
  '  --print-config        print client configuration snippets and exit',
  '  --version             print the docs version and exit',
  '  --help                print this text',
].join('\n');

const OPTIONS = {
  http: { type: 'boolean' },
  port: { type: 'string' },
  project: { type: 'string' },
  execute: { type: 'boolean' },
  'no-execute': { type: 'boolean' },
  'print-config': { type: 'boolean' },
  help: { type: 'boolean' },
  version: { type: 'boolean' },
} as const;

export function parsePackageArgs(argv: readonly string[]): PackageOptions {
  const checkoutFlag = CHECKOUT_ONLY_FLAGS.find((flag) => argv.some((arg) => arg === `--${flag}` || arg.startsWith(`--${flag}=`)));
  if (checkoutFlag !== undefined) {
    throw new CliUsageError(
      `--${checkoutFlag} works only in a spinajs/main checkout: node docs-platform/local/bin/spinajs-docs-mcp.mjs --${checkoutFlag} ...`,
    );
  }
  let values;
  try {
    values = parseArgs({ args: [...argv], options: OPTIONS, strict: true }).values;
  } catch (error) {
    throw new CliUsageError(error instanceof Error ? error.message : String(error));
  }
  return {
    http: values.http ?? false,
    port: parsePort(values.port),
    project: values.project,
    execute: values['no-execute'] === true ? false : values.execute,
    printConfig: values['print-config'] ?? false,
    help: values.help ?? false,
    version: values.version ?? false,
  };
}
